# Douyin Shorts Workflow

ชุดทดลองสำหรับ Windows แบ่งเป็นสี่ขั้นที่รันและตรวจผลแยกกันได้ คัดคลิปมาแรงจาก Douyin ดาวน์โหลดผ่าน Edge และ Mister Download Manager ตัดต่อพร้อมซับไทย แล้วอัปโหลดเข้า YouTube ของผู้ทดลอง

## เตรียมเครื่อง

- ใช้ PowerShell 7, Node.js 22 ขึ้นไป, Python 3.10 ขึ้นไป และ FFmpeg ที่มี `ffprobe`, `libx264` และตัวกรอง `ass` ให้เรียกจาก PATH ได้
- ติดตั้ง Mister Download Manager และส่วนขยายของโปรแกรมใน Edge โปรไฟล์ที่จะใช้ เปิดโปรแกรมและเปิดหน้าต่างยืนยันการดาวน์โหลดที่แก้ช่อง Save As ได้
- ใช้ Windows ที่ปลดล็อกและมีเดสก์ท็อปพร้อมใช้งาน ขั้นดาวน์โหลดควบคุมหน้าต่าง Edge และ MDM

## 1. เลือกคลิป

รันจากโฟลเดอร์นี้เพื่อดูอันดับและลิงก์โดยยังไม่เริ่มดาวน์โหลด

```powershell
pwsh -File .\Run-DouyinTrending.ps1 -Count 5 -ListOnly
```

อันดับมาจากหน้ารวม TopHub ที่แสดงอันดับ Douyin รูปแบบหน้าอาจเปลี่ยนได้ หากอ่านอันดับไม่ได้ ให้ใส่ URL แบบ `https://www.douyin.com/video/เลขคลิป` ทีละบรรทัดใน `links.txt` แล้วใช้คำสั่งดาวน์โหลดจากรายการ

## 2. ดาวน์โหลดผ่าน MDM

```powershell
# คัดจากอันดับและดาวน์โหลดทีละคลิป
pwsh -File .\Run-DouyinTrending.ps1 -Count 5

# หรือดาวน์โหลดจากรายการที่เลือกเอง
pwsh -File .\Download-DouyinBatch.ps1 -UrlList .\links.txt
```

ระบุ `-EdgeProfile 'Profile 1'` ได้เมื่อส่วนขยายอยู่ในโปรไฟล์นั้น สคริปต์รอให้แต่ละคลิปเสร็จก่อนไปต่อและเก็บผลใน `downloads\` หากขาดช่วง ให้ส่งเฉพาะลิงก์ที่ยังขาดเข้า `Download-DouyinBatch.ps1` เพื่อทำต่อ ตรวจว่าได้ภาพและเสียงครบก่อนตัด

## 3. ตัดและใส่ซับไทย

ถ้าต้องการถอดเสียงจีนจากไฟล์ ใช้ขั้นตอนนี้ การเรียกครั้งแรกอาจดาวน์โหลดโมเดล Whisper

```powershell
python -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r requirements.txt
& .\.venv\Scripts\python.exe .\transcribe.py .\downloads\douyin-1234567890123456789.mp4
```

อ่านบทถอดเสียงและข้อความบนภาพ แล้วเขียนคำแปลไทย ประโยคเปิด และจุดตัดลงในไฟล์แก้ไข ขั้นตอนนี้ต้องใช้คนหรือเอเจนต์ช่วยตัดสินใจ

```powershell
New-Item -ItemType Directory -Force .\output | Out-Null
Copy-Item .\edit.example.json .\output\edit.json
# แก้ source, output, hook, segments และ cues ตามคลิปจริงก่อนรัน
python .\render.py .\output\edit.json
```

`segments` ใช้เวลาในต้นฉบับ ส่วน `cues` ใช้เวลาหลังรวมช็อตแล้ว พาธทั้งหมดสัมพันธ์กับโฟลเดอร์ของไฟล์ JSON ตรวจ MP4 แนวตั้งและไฟล์ SRT ที่ออกมาชื่อเดียวกัน แล้วทำซ้ำต่อคลิป

## 4. อัปโหลดเข้า YouTube

เปิด YouTube Data API v3 ใน Google Cloud ของผู้ทดลอง สร้าง OAuth client ประเภท Desktop app แล้วเก็บไฟล์ JSON ในเครื่อง เช่น `client_secret.json` เลือกบัญชีหรือ Brand Account ของช่องตัวเองตอนหน้าต่าง Google เปิดขึ้น [คู่มือ YouTube Data API](https://developers.google.com/youtube/data/guides/uploading_a_video)

```powershell
node .\youtube_connect.cjs .\client_secret.json
Copy-Item .\upload.example.json .\output\upload.json
# แก้ชื่อไฟล์ ชื่อคลิป คำอธิบาย และรหัส Douyin ให้ตรงกับไฟล์จริง
$channelId = 'ใส่ Channel ID ที่คำสั่งเชื่อมบัญชีแสดง'
node .\youtube_connect.cjs --upload-batch .\client_secret.json $channelId .\output\upload.json
node .\youtube_connect.cjs --check-batch .\client_secret.json $channelId .\output\upload.json
```

ทดสอบครั้งแรกแบบส่วนตัวตามค่าเริ่มต้น ระบุ `--public` ท้ายคำสั่งอัปโหลดและตรวจสถานะเมื่อเป็นคลิปใหม่ที่พร้อมเผยแพร่ ถ้าคลิปเคยอัปโหลดเป็นส่วนตัวแล้ว ให้เปลี่ยนสถานะจาก YouTube Studio สคริปต์จดสถานะตามช่องและรหัส Douyin ใน `%LOCALAPPDATA%\Douyin Shorts Workflow` เพื่อทำต่อหรือเช็กผลโดยไม่สร้างรายการซ้ำ

## ส่งต่อให้ผู้ทดสอบ

แชร์เฉพาะชุดนี้ผ่าน GitHub แล้วให้แต่ละคนติดตั้ง MDM/ส่วนขยายและเชื่อม OAuth ของตัวเอง ใช้คลิปที่มีสิทธิ์เผยแพร่ตามเงื่อนไขของต้นฉบับ ไฟล์สื่อ คิวงาน และไฟล์สิทธิ์ถูกกำหนดไว้ใน `.gitignore` ผู้ทดสอบตั้งเวลาของตัวเองได้ตาม [คู่มืองานประจำ](ROUTINE.md) [วิธีนำโค้ดในเครื่องขึ้น GitHub](https://docs.github.com/en/migrations/importing-source-code/using-the-command-line-to-import-source-code/adding-locally-hosted-code-to-github)
