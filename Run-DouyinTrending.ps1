[CmdletBinding()]
param(
    [ValidateRange(1, 10)]
    [int]$Count = 5,

    [string]$Destination,

    [string]$EdgeProfile,

    [switch]$ListOnly
)

$ErrorActionPreference = 'Stop'
$board = 'https://data.eartip.cn/static/tophub/index.html'
$linksFile = Join-Path $PSScriptRoot 'links.txt'
$utf8 = [Text.UTF8Encoding]::new($false)
$mutex = [Threading.Mutex]::new($false, 'Local\MdmDouyinTrendingQueue')
$ownsMutex = $false

function Get-QueuedDouyinIds {
    if (Test-Path -LiteralPath $linksFile -PathType Leaf) {
        foreach ($line in [IO.File]::ReadLines($linksFile)) {
            if ($line -match '^\s*https?://(?:www\.)?douyin\.com/video/([0-9]{16,24})(?:[/?#]|\s*$)') {
                $Matches[1]
            }
        }
    }
}

function Get-RankedVideos {
    $page = Invoke-WebRequest -Uri $board -UseBasicParsing -TimeoutSec 25
    # TopHub's Douyin overall video ranking card, which includes individual video links.
    $card = [regex]::Match($page.Content,
        '(?s)<div class="cc-cd" id="node-221">(?<body>.*?)(?=<div class="cc-cd" id="node-\d+"|\z)')
    if (-not $card.Success -or $card.Groups['body'].Value -notmatch '/n/DpQvNABoNE') {
        throw 'The public Douyin video ranking card was not found.'
    }

    $rowPattern = @'
(?sx)
<a\s+href="https://(?:www\.)?douyin\.com/video/(?<id>\d{16,24})" [^>]*>
\s*<div\s+class="cc-cd-cb-ll">\s*
<span\s+class="s[^"]*">\s*(?<rank>\d+)\s*</span>\s*
<span\s+class="t">(?<title>.*?)</span>\s*
<span\s+class="e">\s*(?<views>[\d,]+)\s*次播放\s*</span>
'@
    foreach ($row in [regex]::Matches($card.Groups['body'].Value, $rowPattern)) {
        $id = $row.Groups['id'].Value
        $title = [Net.WebUtility]::HtmlDecode($row.Groups['title'].Value) -replace '\s+', ' '
        [pscustomobject]@{
            Id = $id
            Rank = [int]$row.Groups['rank'].Value
            Title = $title.Trim()
            Views = [long]($row.Groups['views'].Value -replace ',', '')
            Url = "https://www.douyin.com/video/$id"
        }
    }
}

function Test-PublicDouyinVideo([string]$Id) {
    try {
        $result = Invoke-RestMethod -Uri "https://open.douyin.com/api/douyin/v1/video/get_iframe_by_video?video_id=$Id" -TimeoutSec 12
        return (($result.err_no -eq 0) -and
            ($result.data.iframe_code -match "https://open\.douyin\.com/player/video\?vid=$Id(?:&|[""'])"))
    } catch {
        return $false
    }
}

try {
    try { $ownsMutex = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (-not $ownsMutex) { throw 'Another trending download queue is already running.' }

    $queued = @(Get-QueuedDouyinIds)
    $originalCount = $queued.Count
    $ranked = @(Get-RankedVideos | Sort-Object Rank)
    if (-not $ranked.Count) { throw 'The public ranking did not contain any readable Douyin video links.' }
    $selected = @(
        foreach ($video in $ranked) {
            if ($video.Id -in $queued -or -not (Test-PublicDouyinVideo $video.Id)) { continue }
            $video
            $queued += $video.Id
            if ($queued.Count - $originalCount -ge $Count) { break }
        }
    )
    if ($selected.Count -ne $Count) {
        throw "Only $($selected.Count) new publicly playable video(s) were available. links.txt was not changed."
    }
    if ($ListOnly) {
        $selected | Select-Object Rank, Views, Title, Url
        return
    }

    $latestIds = @(Get-QueuedDouyinIds)
    if ($selected | Where-Object Id -in $latestIds) {
        throw 'links.txt changed while collecting the ranking. Run again to select new videos.'
    }
    $prefix = ''
    if (Test-Path -LiteralPath $linksFile -PathType Leaf) {
        $existing = [IO.File]::ReadAllText($linksFile)
        if ($existing.Length -and -not $existing.EndsWith("`n")) { $prefix = [Environment]::NewLine }
    }
    $urlLines = @($selected | ForEach-Object { $_.Url })
    [IO.File]::AppendAllText($linksFile, $prefix + ($urlLines -join [Environment]::NewLine) + [Environment]::NewLine, $utf8)

    Write-Host "Appended $($urlLines.Count) new links to links.txt from $board"
    foreach ($video in $selected) {
        Write-Host ("Rank {0} | {1:N0} views | {2} | {3}" -f $video.Rank, $video.Views, $video.Url, $video.Title)
    }
    $downloadArgs = @{ Url = $urlLines }
    if ($Destination) { $downloadArgs.Destination = $Destination }
    if ($EdgeProfile) { $downloadArgs.EdgeProfile = $EdgeProfile }
    & (Join-Path $PSScriptRoot 'Download-DouyinBatch.ps1') @downloadArgs
} finally {
    if ($ownsMutex) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
