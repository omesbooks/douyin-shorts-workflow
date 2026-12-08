"""Cut one local video and render timed Thai subtitles from an edit manifest."""

import argparse
import json
import math
from pathlib import Path
import subprocess
import tempfile


ASS = """[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Subtitle,Tahoma,52,&H00FFFFFF,&H00FFFFFF,&H30101010,&H30101010,-1,0,0,0,100,100,0,0,3,11,0,2,65,115,340,1
Style: Hook,Tahoma,73,&H00DBFF8E,&H00DBFF8E,&H00121514,&H00121514,-1,0,0,0,100,100,0,0,1,5,2,8,65,115,145,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""


def timestamp(seconds, scale):
    hours, remainder = divmod(round(seconds * scale), 3600 * scale)
    minutes, remainder = divmod(remainder, 60 * scale)
    whole, fraction = divmod(remainder, scale)
    if scale == 100:
        return f"{hours}:{minutes:02}:{whole:02}.{fraction:02}"
    return f"{hours:02}:{minutes:02}:{whole:02},{fraction:03}"


def dialogue(style, start, end, text, margin=0):
    safe = text.replace("\\", "＼").replace("{", "｛").replace("}", "｝").replace("\n", r"\N")
    return f"Dialogue: 0,{timestamp(start, 100)},{timestamp(end, 100)},{style},,0,0,{margin},,{safe}"


def duration(path):
    value = subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", str(path),
    ], text=True)
    return float(value.strip())


def validate_ranges(rows, limit, label):
    for row in rows:
        start, end = row[:2]
        if not (math.isfinite(start) and math.isfinite(end) and 0 <= start < end <= limit):
            raise ValueError(f"Invalid {label} time range: {start}–{end}; maximum {limit:.3f}s")


def render(manifest, overwrite):
    edit = json.loads(manifest.read_text(encoding="utf-8-sig"))
    source = (manifest.parent / edit["source"]).resolve(strict=True)
    destination = (manifest.parent / edit["output"]).resolve()
    subtitle_file = destination.with_suffix(".srt")
    if destination == source or destination.suffix.lower() != ".mp4":
        raise ValueError("Choose a new MP4 output path")
    if not overwrite and (destination.exists() or subtitle_file.exists()):
        raise FileExistsError("Output exists. Use --overwrite to replace the render.")
    segments = edit["segments"]
    cues = edit["cues"]
    if not segments:
        raise ValueError("At least one segment is required")
    validate_ranges(segments, duration(source) + 0.001, "source")
    total = sum(end - start for start, end in segments)
    validate_ranges(cues, total + 0.001, "subtitle")
    if any(before[1] > after[0] for before, after in zip(cues, cues[1:])):
        raise ValueError("Sort subtitles by time and remove overlaps")

    margin = int(edit.get("subtitle_bottom_margin", 0))
    events = [
        dialogue("Hook", 0, min(2.65, total), edit["hook"]),
        *(dialogue("Subtitle", start, end, text, margin) for start, end, text in cues),
    ]
    srt = [
        f"{i}\n{timestamp(start, 1000)} --> {timestamp(end, 1000)}\n{text}\n"
        for i, (start, end, text) in enumerate(cues, 1)
    ]

    command = ["ffmpeg", "-v", "warning", "-stats", "-nostdin", "-y"]
    filters = []
    for index, (start, end) in enumerate(segments):
        command += ["-ss", str(start), "-t", str(end - start), "-i", str(source)]
        filters.extend([
            f"[{index}:v:0]setpts=PTS-STARTPTS,fps=30[v{index}]",
            f"[{index}:a:0]asetpts=PTS-STARTPTS[a{index}]",
        ])
    joined = "".join(f"[v{i}][a{i}]" for i in range(len(segments)))
    filters.extend([
        f"{joined}concat=n={len(segments)}:v=1:a=1[v][a]",
        "[v]scale=1080:1920:force_original_aspect_ratio=decrease,"
        "pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,ass=captions.ass[video]",
        "[a]loudnorm=I=-14:TP=-1.6:LRA=11[audio]",
    ])

    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="short-render-", dir=destination.parent) as temp:
        work = Path(temp)
        (work / "captions.ass").write_text(ASS + "\n".join(events) + "\n", encoding="utf-8-sig")
        movie = work / "render.mp4"
        subprocess.run(command + [
            "-filter_complex", ";".join(filters), "-map", "[video]", "-map", "[audio]",
            "-c:v", "libx264", "-preset", "fast", "-crf", "20", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-ar", "48000", "-b:a", "192k", "-movflags", "+faststart", str(movie),
        ], cwd=work, check=True)
        movie.replace(destination)
    subtitle_file.write_text("\n".join(srt), encoding="utf-8-sig")
    print(f"{destination} ({duration(destination):.2f}s)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--overwrite", action="store_true")
    args = parser.parse_args()
    render(args.manifest.resolve(strict=True), args.overwrite)
