# Architecture — ระบบรายงานคุณภาพน้ำและแผนที่แสดงผลเชิงพื้นที่

อ้างอิงจาก [TOR v2](tor.md) (งบ 50,000 บาท / กำหนดส่ง 8 มกราคม 2570) เลือก stack ที่ง่าย ต้นทุนต่ำ ติดตั้ง/ดูแลง่าย เพื่อให้ทำ MVP ทันกำหนดและงบ

## 1. Tech Stack

| Layer | เลือกใช้ | เหตุผล |
|---|---|---|
| Frontend | React (Vite) + TailwindCSS | เร็ว ทำ UI/Map/Dashboard ได้ในเวลาจำกัด |
| Map | Leaflet.js + OpenStreetMap tiles | ไม่มีค่าใช้จ่าย/ไม่ต้องขอ API Key เหมือน Google Maps, รองรับ custom image marker ได้ดี |
| Backend | Node.js + Express (REST API) | นิยม หา dev ง่าย, ไลบรารีเชื่อม LINE SDK พร้อมใช้ (`@line/bot-sdk`) |
| Database | PostgreSQL | รองรับ JSONB (เก็บผลตอบ AI แบบดิบ), ความสัมพันธ์ข้อมูลชัดเจน, ขยายเป็น PostGIS ได้ในอนาคตหากต้องคำนวณเชิงพื้นที่เพิ่ม |
| Auth | JWT + bcrypt | Stateless, ไม่ต้องมี session store เพิ่ม |
| File storage | Local disk (`/uploads/{locationId}/{yyyy-mm-dd}/`) | พอสำหรับ prototype งบจำกัด, โครงสร้าง path ออกแบบให้ย้ายขึ้น S3-compatible ได้ในอนาคตโดยไม่กระทบ schema |
| AI แปลผลภาพ | เรียกผ่าน external API ด้วยโมดูล `backend/src/lib/ai/` (เลือก provider ด้วย `AI_PROVIDER`, ตอนนี้มี Gemini ก่อน) และ worker คิวทีละรูปใน `backend/src/lib/interpretation.js` | ไม่ล็อกกับ provider เดียว สวอปได้ถ้า provider เปลี่ยนราคา/เงื่อนไข |
| Job scheduler | `setInterval` ใน backend process เดียวกัน | ไม่ต้องมี infra แยก ไม่ต้องลง dependency เพิ่ม, พอสำหรับ job ลบไฟล์ทุก 1 ชม. |
| Deploy | Docker Compose (app + postgres) บน VPS เดียว | ต้นทุนต่ำ เหมาะกับงบ 50,000 บาท |

## 2. Component Diagram

```mermaid
flowchart TB
    subgraph Client
        WebApp[React SPA\n(Member Portal / Admin / Public Map)]
    end

    subgraph LINE
        LineOA[LINE Official Account]
    end

    subgraph Server["Backend (Node.js/Express)"]
        API[REST API]
        WebhookCtrl[LINE Webhook Controller]
        AuthSvc[Auth Service]
        AISvc[AI Interpreter Service]
        CronJob[Cron: Image Expiry Cleanup]
    end

    DB[(PostgreSQL)]
    Storage[(Local Disk /uploads)]
    AIProvider[[External AI Vision API]]

    WebApp -- HTTPS/JSON --> API
    API --> AuthSvc
    API --> DB
    LineOA -- Webhook (image event) --> WebhookCtrl
    WebhookCtrl --> Storage
    WebhookCtrl --> DB
    WebhookCtrl --> AISvc
    AISvc --> AIProvider
    AISvc --> DB
    CronJob --> Storage
    CronJob --> DB
    WebApp -- Leaflet tiles --> OSM[(OpenStreetMap)]
```

## 3. LINE Image Flow (Sequence)

```mermaid
sequenceDiagram
    participant U as ผู้ใช้ (LINE)
    participant L as LINE Platform
    participant W as Webhook Controller
    participant S as Disk Storage
    participant D as PostgreSQL
    participant A as AI Interpreter

    U->>L: ส่งรูปภาพ
    L->>W: POST /webhook/line (event: message/image)
    W->>L: GET content (image binary) ด้วย messageId
    W->>D: หา user จาก users.line_user_id แล้วใช้ users.line_location_id เป็นจุดปลายทาง (ถ้าไม่พบ/ยังไม่เลือกจุด -> reply ลิงก์ LIFF ให้ผูกบัญชีและเลือกจุด)
    W->>S: บันทึกไฟล์ /uploads/{locationId}/{yyyy-mm-dd}/{imageId}.jpg
    W->>D: insert images(location_id, line_user_id, user_id, line_message_id, file_path, received_at, expires_at=+24h)
    W->>A: เข้าคิวแปลผล (worker ทีละรูป, AI_PROVIDER=none = ปิด)
    A->>D: insert ai_image_results (เฟส 1; indicator_readings source='ai' ยังไม่ implement)
    Note over D,S: ทุกชั่วโมง: หา images ที่ status='processed' และ expires_at < now() (expires_at เริ่มนับตอนแปลผลสำเร็จ) -> ลบไฟล์จริง, อัปเดต status='deleted', เก็บ row/ผลไว้ใน DB ต่อ
```

## 4. Users vs. Locations vs. Teams — ทำไมต้องแยกเส้นทางกัน

ข้อมูลจุดตรวจวัด (`locations`) กับผู้ใช้เว็บ (`users`) ออกแบบให้เป็นตารางอิสระจากกัน (ตั้งแต่ 2026-11-25 รูปจาก LINE ต้องส่งโดยผู้ใช้ที่ผูก LINE กับบัญชีเว็บแล้ว ดูด้านล่าง):

- `users` และ `locations` เป็นตารางอิสระจากกัน ไม่มี 1:1 บังคับ
- **`teams` ผูกกับทั้ง `users` และ `locations` แยกเส้นทางกัน ไม่ไหลผ่านกัน:**
  - `locations.team_id` (nullable) — บอก "ทีม" ของหมุดนั้นสำหรับแสดงผลบนแผนที่/popup โดยตรง เพราะ TOR v2 ข้อ 1.2.4.1 กำหนดให้ popup ต้องโชว์ชื่อทีมของ**ทุกหมุด** แม้หมุดนั้นไม่มี user ผูกอยู่เลยก็ต้องรู้ทีมได้ — ถ้าให้ team ไหลผ่าน `users` (`users→teams`, `locations→users`) หมุดที่ไม่มี user จะไม่มีทางรู้ทีม เพราะ FK chain ขาดตอน
  - `users.team_id` (nullable — สมัครก่อน แอดมินกำหนดทีมทีหลัง) — ใช้กำหนด**สิทธิ์แก้ไข**: member คนไหนก็ได้ในทีมเดียวกันแก้ไข location ที่ `team_id` ตรงกันได้ทั้งหมด ไม่ผูกกับ "เจ้าของคนเดียว"
- `locations.created_by_user_id` (nullable, ไม่ unique) — เก็บไว้เป็น **audit** เฉยๆ ว่า user คนไหน (ถ้ามี) เป็นผู้ลงทะเบียน/แก้ไขจุดนี้ล่าสุดทางเว็บ ไม่ใช่ตัวตัดสินสิทธิ์
- การจับคู่รูปจาก LINE เข้ากับ location (ข้อตัดสินช่วงทดลอง 2026-11-25): LINE ผูกกับ **user** ผ่าน `users.line_user_id` และ user เลือกจุดปลายทางผ่านหน้า LIFF เก็บที่ `users.line_location_id` — `locations` ไม่มีคอลัมน์ LINE แล้ว · ผู้สมัครผ่าน LIFF ไม่มีทีมจนกว่าแอดมินกำหนด จึงยังส่งรูปไม่ได้ · รูปที่ส่งต้องผ่าน `canEditLocation` ของจุดที่เลือก

```
teams ──o{ users           (สิทธิ์แก้ไข: users.team_id = locations.team_id)
teams ──o{ locations       (แสดงผล: team_name บน popup/map)
users ──o{ locations       (audit เท่านั้น: created_by_user_id)
```

## 5. Data Retention

- ไฟล์รูปจาก LINE เก็บที่ `line-images/<users.id>/<YYYY-MM-DD>/<uuid>.<ext>` (TOR 1.3.2 แยกรายผู้ใช้และรายวัน วันที่ตามเวลาไทย) ชื่อไฟล์เป็น UUID เสมอ

- ไฟล์รูปต้นฉบับ (`images.file_path`) ถูกลบ **24 ชั่วโมงหลังแปลผลสำเร็จ** (ตั้ง `expires_at = now() + 24h` ตอนเปลี่ยนเป็น `processed`) โดย job ใน `backend/src/lib/retention.js` ที่รันตอน API เริ่มและทุก 1 ชั่วโมง (`setInterval`) ลบเฉพาะ `status='processed'` รูปที่ยังรอคิวหรือ `failed` ไม่ถูกลบเพื่อให้แปลผลใหม่ได้ ลบไฟล์แล้วตั้ง `status='deleted'`, `file_path=NULL`, `deleted_at=now()`
- ผลการแปลผล **ไม่ถูกลบ** เฟส 1 เก็บผลใน `ai_image_results` เท่านั้น และ **ยังไม่เขียน `indicator_readings`** (ยังไม่ขึ้นแผนที่/กราฟ) เมื่อเขียนแล้วค่าใน `indicator_readings` จะไม่ถูกลบเช่นกัน

## 6. Role & Access

- `admin`: เข้าถึง/แก้ไขข้อมูล location ทั้งหมด (ทุกทีม), จัดการ indicator master data, กำหนด `team_id` ให้ user ที่สมัครเข้ามา, ดูภาพ/ผลทุกจุด
- `member`: แก้ไขได้เฉพาะ location ที่ `team_id` ตรงกับทีมของตนเอง (ตรวจสอบที่ application layer ตอน request ไม่ใช่ DB constraint) — ถ้า `users.team_id` ยัง null (รอแอดมินกำหนดทีม) จะยังไม่มีสิทธิ์แก้ไข location ใดได้

ดู ER diagram และ DDL เต็มใน [db/schema.sql](../db/schema.sql) · รายละเอียด endpoint ทั้งหมดใน [docs/api-spec.md](api-spec.md)
