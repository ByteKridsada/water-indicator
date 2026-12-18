# REST API Spec — ระบบรายงานคุณภาพน้ำและแผนที่แสดงผลเชิงพื้นที่

อ้างอิง [TOR v2](tor.md), [db/schema.sql](../db/schema.sql) และ [docs/architecture.md](architecture.md)
Base path: `/api/v1` · Content-Type: `application/json` · เวลาเป็น ISO 8601 (timestamptz)

---

## 1. ข้อตกลงร่วม (Conventions)

### Authentication
JWT ส่งผ่าน header `Authorization: Bearer <token>` ทุก endpoint ยกเว้น `/auth/register`, `/auth/login`, `/webhook/line` (ยืนยันตัวตนด้วย LINE signature แทน) และ `/line/*` (หน้า LIFF ยืนยันตัวตนด้วย LINE ID token ใน header `X-Line-Id-Token` แทน JWT ของเว็บ)

### Authorization — กฎเดียวที่ใช้ทั้งระบบ

```
canEditLocation(user, location):
    if user.role == 'admin'      -> true
    if user.team_id == null      -> false        # รอแอดมินกำหนดทีม
    return user.team_id == location.team_id
```

บังคับที่ **application layer** ไม่ใช่ DB constraint (ตามที่ระบุใน architecture.md ข้อ 4) — สมาชิกทุกคนในทีมเดียวกันแก้ไข location ของทีมได้ร่วมกัน ไม่ผูกกับเจ้าของคนเดียว

### Pagination
Query `?page=1&limit=20` (limit สูงสุด 100) ตอบกลับ:

```json
{ "data": [ ... ], "meta": { "page": 1, "limit": 20, "total": 134 } }
```

### Error shape

```json
{ "error": { "code": "LOCATION_FORBIDDEN", "message": "ไม่มีสิทธิ์แก้ไขจุดตรวจวัดนี้" } }
```

| Status | ใช้เมื่อ |
|---|---|
| 400 | payload ผิดรูปแบบ / validation ไม่ผ่าน |
| 401 | ไม่มี token หรือ token หมดอายุ |
| 403 | login แล้วแต่ไม่มีสิทธิ์ (รวมกรณี `team_id` เป็น null) |
| 404 | ไม่พบ resource |
| 409 | ขัดแย้งกับข้อมูลเดิม (เช่น email ซ้ำ, ลบ indicator_type ที่มีการใช้งาน) |
| 410 | ไฟล์ภาพถูกลบตาม retention 24 ชม. แล้ว |
| 413 | ไฟล์อัปโหลดใหญ่เกินกำหนด |
| 422 | พิกัดนอกช่วง / ค่า indicator ไม่ใช่ตัวเลข |

---

## 2. Auth & Profile

| Method | Path | สิทธิ์ | หน้าที่ |
|---|---|---|---|
| POST | `/auth/register` | public | สมัครสมาชิก — สร้าง user ด้วย `role='member'`, `team_id=null` |
| POST | `/auth/login` | public | คืน JWT |
| GET | `/auth/admin-contacts` | public | อีเมลของแอดมินที่ใช้งานได้ 1–3 คน (สมัครเก่าสุดก่อน) สำหรับหน้า "ลืมรหัสผ่าน?" คืน `{ "data": { "emails": [...] } }` เท่านั้น ไม่มีข้อมูลอื่น `emails` ว่างถ้าไม่มีแอดมินที่ใช้งานได้ จำกัด 30 ครั้ง/15 นาทีต่อ IP |
| GET | `/auth/me` | authenticated | ข้อมูลบัญชีตนเอง + ทีมที่สังกัด |
| PATCH | `/auth/me` | authenticated | แก้ไข `email` / `first_name` / `last_name` ของตนเอง (ส่งเฉพาะฟิลด์ที่เปลี่ยน) — ส่ง `team_id` หรือ `role` มา -> 400 |
| POST | `/auth/me/password` | authenticated | เปลี่ยนรหัสผ่าน (ต้องส่ง `current_password`) |
| POST | `/auth/me/avatar` | authenticated | อัปโหลดรูปโปรไฟล์ (multipart ฟิลด์ `image`, JPG/PNG/WebP ตรวจจาก magic bytes) คืน user ที่อัปเดตแล้ว |
| GET | `/auth/me/avatar` | authenticated | ไฟล์รูปโปรไฟล์ของตนเอง — 404 ถ้ายังไม่มี |
| DELETE | `/auth/me/avatar` | authenticated | ลบรูปโปรไฟล์ คืน user ที่อัปเดตแล้ว |

`POST /auth/register`

```json
// request — first_name และ last_name บังคับ (1–100 ตัวอักษร)
{ "email": "suchada@example.org", "password": "••••••••", "first_name": "สุชาดา", "last_name": "อินทร" }

// 201 response
{
  "data": {
    "token": "eyJhbGci...",
    "user": {
      "id": "uuid", "email": "suchada@example.org",
      "first_name": "สุชาดา", "last_name": "อินทร",
      "role": "member", "team": null, "avatar_url": null
    }
  }
}
```

`avatar_url` เป็น `/api/v1/auth/me/avatar?v=<เวลาแก้ไขล่าสุด>` เมื่อมีรูป — `?v=` เปลี่ยนทุกครั้งที่อัปโหลดใหม่ เพื่อไม่ให้ browser ใช้รูปเก่าที่ cache ไว้ บัญชีที่สร้างก่อนมีฟิลด์ชื่อ (รวมถึงแอดมินที่ `migrate` สร้าง) จะมี `first_name`/`last_name` เป็น null จนกว่าจะกรอกในหน้าโปรไฟล์

**หมายเหตุสำคัญ:** `role` และ `team_id` **ไม่รับจาก client** ตอน register เสมอ — กำหนดโดย server เท่านั้น ไม่งั้นผู้สมัครจะตั้งตัวเองเป็น admin ได้ · ทีมเปลี่ยนได้โดยแอดมินเท่านั้น (`PATCH /users/:id`) เพราะทีมเป็นตัวกำหนดว่าสมาชิกแก้ไข location ใดได้

ผู้ใช้ที่ `team_id` เป็น null จะ login ได้ แต่ `canEditLocation` คืน false ทุกกรณี (ดูได้แต่แก้ไม่ได้) จนกว่าแอดมินจะกำหนดทีม

---

## 3. Teams

| Method | Path | สิทธิ์ | หมายเหตุ |
|---|---|---|---|
| GET | `/teams` | authenticated | ใช้เติม dropdown ในฟอร์มและ filter บนแผนที่ |
| POST | `/teams` | admin | `{ "team_name": "ทีมลุ่มน้ำปิง" }` — ซ้ำ -> 409 |
| PATCH | `/teams/:id` | admin | เปลี่ยนชื่อทีมจุดเดียว มีผลทุก location/user ที่อ้างถึง |
| DELETE | `/teams/:id` | admin | **ไม่ลบ location** — FK เป็น `ON DELETE SET NULL` จุดที่สังกัดจะกลายเป็นไม่มีทีม ต้องเตือนผู้ใช้ก่อนยืนยัน |

---

## 4. Users (ฝั่งแอดมิน)

| Method | Path | สิทธิ์ | หมายเหตุ |
|---|---|---|---|
| GET | `/users` | admin | filter: `?team_id=`, `?unassigned=true`, `?q=` (ค้นหาจากอีเมล ชื่อ นามสกุล) — แต่ละคนมี `first_name`, `last_name`, `avatar_url` |
| PATCH | `/users/:id` | admin | กำหนด `team_id` / เปลี่ยน `role` / `is_active` / แก้ `first_name` / `last_name` (1–100 ตัวอักษร ตัดช่องว่างหัวท้าย) (แอดมินใช้ endpoint นี้เปลี่ยนทีมของตัวเองจากหน้าโปรไฟล์ด้วย) **ต้องเหลือแอดมินที่ใช้งานได้อย่างน้อย 1 คนเสมอ** — ถ้าการลดบทบาทเป็น `member` หรือระงับ (`is_active:false`) จะทำให้ไม่เหลือแอดมินที่ใช้งานได้ -> 409 `LAST_ADMIN` (แอดมินที่ถูกระงับไม่นับเป็นแอดมินอีกคน) |
| POST | `/users/:id/reset-password` | admin | ออกรหัสผ่านชั่วคราวให้ผู้ใช้ที่ลืมรหัสผ่าน (ไม่มีการส่งอีเมล) ไม่ต้องมี body คืน `{ "data": { "temporary_password": "..." } }` (12 ตัวอักษร ไม่มีตัวที่หน้าตาคล้ายกัน) **ครั้งเดียว** พร้อม `Cache-Control: no-store` แอดมินส่งต่อให้ผู้ใช้เอง แล้วผู้ใช้เปลี่ยนรหัสที่ `POST /auth/me/password` ไม่ทำให้ token เดิมหมดอายุ และไม่เปิดใช้บัญชีที่ถูกระงับ |
| GET | `/users/:id/avatar` | admin | ไฟล์รูปโปรไฟล์ของผู้ใช้คนนั้น |

`?unassigned=true` คือ query ที่หน้า Admin ใช้แสดงแบนเนอร์ "มีสมาชิก N คนที่ยังไม่ถูกกำหนดทีม"

**ไม่มี `DELETE /users/:id`** — ใช้ `PATCH { "is_active": false }` แทน เพราะการลบ user ทิ้งจะทำให้ `locations.created_by_user_id` กลายเป็น null และเสีย audit trail ไปโดยไม่จำเป็น

---

## 5. Locations (หัวใจของระบบ)

| Method | Path | สิทธิ์ | หมายเหตุ |
|---|---|---|---|
| GET | `/locations` | authenticated | รายการ/แผนที่ |
| GET | `/locations/:id` | authenticated | รายละเอียดสำหรับ popup |
| POST | `/locations` | admin หรือ member ที่มีทีม | สร้างจุดใหม่ |
| PATCH | `/locations/:id` | `canEditLocation` | แก้ไข |
| DELETE | `/locations/:id` | **admin เท่านั้น** | cascade ลบ images + indicator_readings ทั้งหมดของจุดนั้น |
| POST | `/locations/:id/image` | `canEditLocation` | อัปโหลดรูปหมุด (multipart) |
| DELETE | `/locations/:id/image` | `canEditLocation` | ลบรูปหมุด |

เหตุผลที่ `DELETE /locations/:id` จำกัดไว้ที่ admin: มันลบประวัติค่าตัวชี้วัดทั้งหมดของจุดนั้นไปด้วย (ตาม `ON DELETE CASCADE`) ซึ่งกู้คืนไม่ได้ — member ควรแก้ไขได้ แต่ไม่ควรลบทิ้งได้เอง

### GET /locations

Query parameters:

| Param | ตัวอย่าง | หน้าที่ |
|---|---|---|
| `team_id` | uuid | กรองตามทีม |
| `meta_data_1` | `แม่น้ำ` | กรองตาม Meta Data 1 |
| `q` | `บ้านดง` | ค้นหาจาก `location_name` |
| `bbox` | `98.90,18.70,99.05,18.85` | กรองตามกรอบพิกัดที่มองเห็นบนแผนที่ (`minLng,minLat,maxLng,maxLat`) |
| `include` | `latest_readings` | แนบค่าตัวชี้วัดล่าสุดของแต่ละ indicator type มาด้วย (หน้าแผนที่ใช้อันนี้) |

```json
// GET /locations?include=latest_readings
{
  "data": [
    {
      "id": "uuid",
      "location_name": "ท่าน้ำบ้านดง",
      "team": { "id": "uuid", "team_name": "ทีมลุ่มน้ำปิง" },
      "latitude": 18.7904,
      "longitude": 98.9847,
      "meta_data_1": "แม่น้ำ",
      "avatar_image_url": "/api/v1/locations/uuid/image",
      "latest_readings": [
        { "indicator_type": { "code": "ph", "name": "ค่าความเป็นกรด-ด่าง (pH)", "unit": null },
          "value": 7.4, "measured_at": "2026-10-25T10:24:00+07:00", "source": "ai" },
        { "indicator_type": { "code": "do", "name": "ออกซิเจนละลายน้ำ (DO)", "unit": "mg/L" },
          "value": 6.6, "measured_at": "2026-10-25T10:24:00+07:00", "source": "ai" }
      ],
      "updated_at": "2026-10-25T10:24:00+07:00"
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 4 }
}
```

หมายเหตุ: การผูก LINE ย้ายจาก location ไปอยู่ที่ **ผู้ใช้ (`users`)** แล้ว (ตัดสินใจ 2026-11-25) ตาราง `locations` ไม่มี `line_user_id` อีก จึงไม่มีฟิลด์ LINE ใน payload ของ location · `line_user_id` ดิบ **ไม่ถูกส่งออกจาก endpoint ใดเลย** ฝั่งผู้ใช้ (`/auth/me`, `/users`) ส่งเฉพาะ boolean `line_linked`

### POST /locations

```json
{
  "team_id": "uuid",            // optional (nullable ตาม schema)
  "location_name": "ท่าน้ำบ้านดง",
  "latitude": 18.7904,
  "longitude": 98.9847,
  "meta_data_1": "แม่น้ำ"
}
```

Validation: `latitude` ต้องอยู่ใน −90..90, `longitude` −180..180 (ตรงกับ CHECK constraint ใน DB — ตรวจทั้งสองชั้น)

Server กำหนด `created_by_user_id` จาก JWT เอง **ไม่รับจาก client**

ไม่มีฟิลด์ `member_name` แล้ว — ผู้รับผิดชอบจุดตรวจวัดแสดงเป็น **ทีม** ของจุดนั้น และชื่อสมาชิกอยู่ในโปรไฟล์ของผู้ใช้ (`first_name`, `last_name`)

สิทธิ์ตอนสร้าง: `role='admin'` ส่ง `team_id` เป็นทีมใดก็ได้ · `role='member'` ส่งได้เฉพาะ `team_id` ของทีมตนเอง (ถ้าส่งทีมอื่น -> 403)

---

## 6. Indicator Types (master data)

| Method | Path | สิทธิ์ | หมายเหตุ |
|---|---|---|---|
| GET | `/indicator-types` | authenticated | |
| POST | `/indicator-types` | admin | `{ code, name, unit, description }` · `code` ซ้ำ -> 409 |
| PATCH | `/indicator-types/:id` | admin | |
| DELETE | `/indicator-types/:id` | admin | FK เป็น `ON DELETE RESTRICT` — ถ้ามี reading อ้างอยู่ -> **409** ไม่ใช่ลบตาม |

---

## 6.1 Strip Brands (แอดมิน)

ทะเบียนยี่ห้อแถบทดสอบ พร้อมรูปแผ่นเทียบสี 1 รูปต่อยี่ห้อ · ทุก endpoint เป็นแอดมินเท่านั้น (member -> 403) · brand = `{ id, name, description, chart_image_url, created_at, updated_at }` (`chart_image_url` เป็น `null` ถ้ายังไม่มีรูป)

| Method | Path | หมายเหตุ |
|---|---|---|
| GET | `/strip-brands` | เรียงตามชื่อ (ไม่สนตัวพิมพ์) |
| POST | `/strip-brands` | `{ name, description? }` · ชื่อซ้ำ (ไม่สนตัวพิมพ์/ช่องว่างหัวท้าย) -> 409 · `created_by_user_id` เซิร์ฟเวอร์ตั้งเอง |
| PATCH | `/strip-brands/:id` | `{ name?, description? }` อย่างน้อยหนึ่งฟิลด์ · ไม่พบ -> 404 |
| DELETE | `/strip-brands/:id` | 204 · ลบไฟล์แผ่นเทียบสีด้วย |
| PUT | `/strip-brands/:id/chart` | multipart ฟิลด์ `image` (JPG/PNG/WebP ตรวจ magic bytes) · แทนที่รูปเดิมและลบไฟล์เก่า |
| GET | `/strip-brands/:id/chart` | ไฟล์รูป (ต้องแนบ token) · ยังไม่มีรูป -> 404 |

---

## 7. Indicator Readings

| Method | Path | สิทธิ์ | หมายเหตุ |
|---|---|---|---|
| GET | `/locations/:id/readings` | authenticated | ข้อมูลสำหรับกราฟ + ตาราง |
| POST | `/locations/:id/readings` | `canEditLocation` | บันทึกค่าด้วยมือ |
| DELETE | `/readings/:id` | admin | |

`GET /locations/:id/readings?from=2026-10-14&to=2026-10-25&indicator_type_id=uuid`

ตอบกลับแบบ **group ตาม indicator type** เพราะหน้า popup วาดกราฟแยกสเกลต่อตัวชี้วัด (small multiples) ไม่ได้วาดรวมแกนเดียว:

```json
{
  "data": [
    {
      "indicator_type": { "id": "uuid", "code": "ph", "name": "ค่าความเป็นกรด-ด่าง (pH)", "unit": null },
      "series": [
        { "measured_at": "2026-10-14T09:10:00+07:00", "value": 7.2, "source": "ai" },
        { "measured_at": "2026-10-15T09:05:00+07:00", "value": 7.3, "source": "ai" }
      ]
    }
  ]
}
```

`POST /locations/:id/readings`

```json
{ "indicator_type_id": "uuid", "value": 7.4, "measured_at": "2026-10-25T10:24:00+07:00" }
```

**`source` เป็นค่าที่ server กำหนด ไม่รับจาก client** — endpoint นี้เขียน `'manual'` ตายตัว ค่าที่ `source='ai'` สร้างได้จาก pipeline การแปลผลภาพเท่านั้น ถ้าให้ client ส่ง `source` มาได้ ก็จะปลอมที่มาของข้อมูลว่า "AI แปลผล" ได้

---

## 8. Images (รับจาก LINE OA)

| Method | Path | สิทธิ์ | หมายเหตุ |
|---|---|---|---|
| GET | `/locations/:id/images` | `canEditLocation` | รายการ record ภาพ (ไม่รวม `status='deleted'`), `?page=&limit=` · ไม่ส่ง `line_user_id` ออก ส่ง `uploaded_by` (ชื่อ-นามสกุล) แทน |
| GET | `/images/:id/file` | `canEditLocation` | ไฟล์ต้นฉบับ — **410 Gone** ถ้าถูกลบตาม retention แล้ว |
| GET | `/images/:id/ai-result` | `canEditLocation` | ผลแปลล่าสุดของรูปนี้ รูปแบบเดียวกับ `ai_result` ในรายการ -> 200 `{ data: null }` ถ้ายังไม่มีผล · 403 · 404 ไม่พบรูป |
| GET | `/images/:id/ai-responses` | **admin เท่านั้น** | ทุกครั้งที่ AI แปลผลรูปนี้ (ใหม่สุดก่อน): `{ id, status, provider, confidence, created_at, response }` โดย `response` คือ `raw_response` ทั้งก้อน รวม `text` ที่ AI ตอบกลับมา (เก็บตั้งแต่ 2026-12-07 แถวเก่ามีแต่ข้อมูลที่ผ่านการตรวจแล้ว) และ `detail` ข้อความ error จาก provider — **ไม่ส่งให้ member** -> 404 ไม่พบรูป |
| POST | `/locations/:locationId/images` | **admin เท่านั้น** | อัปโหลดรูปจากเว็บเพื่อแปลผลด้วย AI (multipart ฟิลด์ `image`, JPG/PNG/WebP ไม่เกิน 5 MB) เก็บที่ `admin-uploads/<users.id>/<YYYY-MM-DD>/` ตั้ง `images.line_user_id = NULL` (ไม่มีผู้ส่งทาง LINE จึงไม่มี push แจ้งผล) -> 201 `{ data: { id, status: 'received', received_at } }` · 400 ไฟล์ไม่ใช่รูป · 403 ไม่ใช่ admin · 404 ไม่พบจุด · 409 `AI_DISABLED` ถ้า `AI_PROVIDER=none` |
| DELETE | `/images/:id` | **admin เท่านั้น** | ลบไฟล์รูปต้นฉบับ ตั้ง `status='deleted'`, `file_path=NULL` **เก็บแถวและ `ai_image_results` ไว้** -> 200 `{ data: { id, status: 'deleted' } }` · 404 ไม่พบ · 409 `IMAGE_BUSY` ถ้ากำลังแปลผล · 410 ถ้าลบไปแล้ว · รูป `deleted` ยังอยู่ในรายการ (`file_url: null`) เพื่อให้เห็นผลแปล |
| POST | `/images/:id/retry` | admin เท่านั้น | สั่งแปลผลใหม่ (เฉพาะ `status='failed'`) — ระบบไม่ลองใหม่อัตโนมัติ (429/503/timeout จบเป็น `failed` ทันที, reason `rate_limited` หรือ `provider_error`) ผู้ใช้ต้องสั่งผ่าน route นี้เอง -> 200 `{ data: { id, status: 'received' } }` · 404 ไม่พบ · 409 `NOT_RETRYABLE` ถ้าสถานะอื่น · 410 `GONE` ถ้าไฟล์ถูกลบแล้ว |

**`ai_result` (implement แล้ว, เฟส 1):** แต่ละรายการใน `GET /locations/:id/images` มี `ai_result` เป็น `null` (ยังไม่มีผล) หรือ `{ status: 'success'|'low_confidence'|'failed', confidence, reason, brand_guess, readings, created_at }` · `reason` เป็นรหัสเท่านั้น: `not_a_strip` · `file_missing` · `invalid_output` · `rate_limited` · `provider_error` (ข้อความดิบจาก provider เก็บใน `raw_response.detail` ไม่ส่งให้ client) · `meta.ai_enabled` บอกว่าเปิด AI อยู่หรือไม่ (`false` เมื่อ `AI_PROVIDER=none` หน้าเว็บจึงไม่รอผล) · worker ไม่ลองซ้ำเอง: ข้อผิดพลาดทุกชนิดจบเป็น `failed` ทันที · เว้นช่วงระหว่างการเรียก AI ตาม `AI_MIN_INTERVAL_MS` แม้คิวว่างไปแล้ว
  แต่ละรายการมี `source`: `line` หรือ `web` (admin อัปโหลด) · ผลแปลผลเป็นข้อมูลอ้างอิงเท่านั้น **ยังไม่เขียนลง `indicator_readings`** ไม่แสดงบนแผนที่

**ไม่มี POST** — ภาพการตรวจวัดเข้าระบบทาง LINE webhook ทางเดียวตาม TOR v2 ข้อ 1.3.1 (`POST /locations/:id/image` ในข้อ 5 เป็นรูปหมุดบนแผนที่ คนละเรื่องกัน)

ไฟล์ถูกเสิร์ฟผ่าน endpoint นี้เท่านั้น **ไม่ expose โฟลเดอร์ `/uploads` เป็น static path** — ไม่งั้นใครเดา path ถูกก็ดูภาพของจุดอื่นได้โดยไม่ผ่านการตรวจสิทธิ์

ตาราง `images` มี `user_id` (nullable) อยู่คู่กับ `line_user_id` — `user_id` คือบัญชีเว็บของผู้ส่ง ส่วน `line_user_id` เก็บค่าที่ LINE ส่งมา ณ เวลานั้นไว้เป็น audit · `location_id` คือจุดที่ผู้ส่งเลือกไว้ในหน้า LIFF (`users.line_location_id`) ณ เวลาที่ส่งรูป

---

## 9. LINE: การผูกบัญชี (LIFF) และ Webhook

### การตัดสินใจสำหรับช่วงทดลอง (2026-11-25)

LINE ผูกกับ **ผู้ใช้เว็บ (`users.line_user_id`)** ไม่ผูกกับ location รูปที่ส่งเข้ามาไปที่ location ที่ผู้ใช้เลือกไว้ในหน้า LIFF (`users.line_location_id`) · ผู้ที่สมัครผ่าน LIFF จะยังไม่มีทีมจนกว่าแอดมินกำหนดให้ · เจ้าของบัญชีและแอดมินยกเลิกการผูกได้ นี่เป็นข้อตัดสินใจสำหรับช่วงทดลอง **ไม่ใช่คำตอบสุดท้ายของ TOR**

### 9.1 LIFF endpoints (`/api/v1/line/*`)

ใช้ header `X-Line-Id-Token: <LIFF ID token>` แทน `Authorization` — server ตรวจ token กับ LINE (ใช้ `LINE_LOGIN_CHANNEL_ID`) แล้วใช้ `sub` เป็น LINE user id

| Method | Path | สิทธิ์ | หมายเหตุ |
|---|---|---|---|
| GET | `/line/status` | ID token | `{ linked: false }` หรือ `{ linked: true, user, location }` · ไม่ต้องผูกก่อน |
| POST | `/line/link` | ID token | body `{ email, password }` ตรวจรหัสผ่านแบบเดียวกับ `/auth/login` (rate limit 10 ครั้ง) · 409 `LINE_ALREADY_LINKED` / `USER_ALREADY_LINKED` ถ้าฝั่งใดผูกอยู่แล้ว |
| GET | `/line/locations` | ID token + ผูกแล้ว | `?q=` ค้นชื่อ · admin เห็นทุกจุด, member เห็นเฉพาะทีมตน, ไม่มีทีม -> รายการว่าง · สูงสุด 100 รายการ · ส่ง `current_location_id` มาด้วย |
| PUT | `/line/location` | ID token + ผูกแล้ว | `{ location_id }` · ต้องผ่าน `canEditLocation` (403 ถ้าไม่ผ่าน) |

ยังไม่ผูก -> 403 `LINE_NOT_LINKED` · token ไม่ถูกต้อง -> 401 `LINE_TOKEN_INVALID` · บัญชีถูกระงับ -> 403 `ACCOUNT_DISABLED`

ยกเลิกการผูก (ล้างทั้ง `line_user_id` และ `line_location_id`):

| Method | Path | สิทธิ์ |
|---|---|---|
| DELETE | `/auth/me/line` | เจ้าของบัญชี |
| DELETE | `/users/:id/line` | admin |

`line_user_id` ไม่ถูกส่งออกจาก endpoint ใดเลย — ผู้ใช้ (`/auth/me`, `/users`) เห็นเฉพาะ `line_linked`

### 9.2 Webhook

```
POST /webhook/line          (อยู่นอก /api/v1 · ไม่ใช้ JWT)
```

ลำดับการทำงาน:

1. **ตรวจ `X-Line-Signature` ก่อนทำอย่างอื่นทั้งสิ้น** — HMAC-SHA256 ของ **raw request body** ด้วย channel secret ไม่ตรง -> 401 ทันที (route นี้ mount ก่อน `express.json` เพื่อให้ได้ raw body)
2. ตอบ **200 ทันที** แล้วประมวลผลแบบ async — LINE มี timeout สั้นและจะ retry ถ้าตอบช้า
3. รองรับเฉพาะ event `message` จากแชตส่วนตัว (`source.type = 'user'`):
   - **ข้อความ "เปลี่ยนจุด"** -> reply ลิงก์ LIFF เพื่อเลือกจุดใหม่
   - **ข้อความอื่น** -> reply คำแนะนำ (ยังไม่ผูกบัญชี / จุดที่เลือกอยู่ / ยังไม่ได้เลือกจุด)
   - **รูปภาพ:**
     - หาผู้ใช้จาก `users.line_user_id = event.source.userId` · ไม่พบ -> reply ลิงก์ผูกบัญชี (รูปที่ส่งก่อนผูกบัญชีถูกทิ้ง ต้องส่งใหม่)
     - บัญชีถูกระงับ / member ไม่มีทีม / ยังไม่ได้เลือกจุด / จุดที่เลือกแก้ไขไม่ได้แล้ว (`canEditLocation` ไม่ผ่าน) -> reply แจ้งเหตุผล ไม่บันทึก
     - idempotency: ถ้า `line_message_id` มีใน DB แล้ว -> ข้ามเงียบๆ (LINE retry)
     - ดาวน์โหลดไฟล์ด้วย `GET /v2/bot/message/{messageId}/content`, ตรวจชนิดจาก magic bytes และขนาด, เซฟด้วยชื่อ UUID
     - insert `images` (`status='received'`, `expires_at = now() + 24h`) แล้ว reply "บันทึกรูปที่จุด … แล้ว"
     - ล้มเหลว -> reply "บันทึกรูปไม่สำเร็จ กรุณาลองส่งรูปใหม่อีกครั้ง" (ลบไฟล์ที่เซฟไปแล้ว)
   - **ขั้นที่ 3 (เฟส 1):** รูปที่บันทึกแล้วเข้าคิวแปลผล AI (worker ใน process เดียว ทำทีละรูป, ปิดได้ด้วย `AI_PROVIDER=none`) และ reply "บันทึกรูปที่จุด … แล้ว ระบบกำลังแปลผล" (ถ้าปิด AI ด้วย `AI_PROVIDER=none` จะ reply "บันทึกรูปที่จุด … แล้ว" เท่านั้น) · ผลลง `ai_image_results` และเปลี่ยน `images.status` · **ยังไม่ทำ:** เขียน `indicator_readings` ที่ `source='ai'`

วิธีตั้งค่า LINE Developers และรายการทดสอบ: [docs/line-setup.md](line-setup.md)

---

## 10. Scheduled Job — 24h retention

implement แล้วใน `backend/src/lib/retention.js` (TOR v2 ข้อ 1.3.4) รันตอน API เริ่มและทุก 1 ชั่วโมงด้วย `setInterval` ไฟล์จึงอาจอยู่เกินกำหนดได้ราว 1 ชม.

```
SELECT id, file_path FROM images
 WHERE status = 'processed' AND expires_at < now()
 ORDER BY expires_at LIMIT 100

ต่อ record:  ลบไฟล์จริงออกจาก disk
             UPDATE images SET status='deleted', file_path=NULL, deleted_at=now()
```

- **นับ 24 ชม. จากตอนแปลผลสำเร็จ** (worker ตั้ง `expires_at = now() + 24h` ตอนเป็น `processed`) ไม่ใช่ตอนรับรูป · `low_confidence` ก็นับเป็น `processed`
- **ลบเฉพาะ `processed`** รูป `received`/`processing`/`failed` ไม่ถูกลบ เพื่อให้แปลผลใหม่ได้ (ต่างจาก TOR ที่ไม่แยกสถานะ ควรแจ้งเจ้าของโครงการ)
- `ai_image_results` และ `indicator_readings` **ไม่ถูกแตะ**
- ไฟล์หายไปแล้วถือว่าสำเร็จและอัปเดต DB ต่อ · ลบรูปใดไม่ได้ให้ข้ามและลองใหม่รอบหน้า
- รูป `deleted` ยังอยู่ในรายการ `GET /locations/:id/images` (`file_url: null`, ผลแปลยังแสดง) และ `GET /images/:id/file` ตอบ 410

---

## 11. จุดที่ spec นี้ยังค้างอยู่ (ต้อง confirm กับเจ้าของโครงการ)

| # | คำถาม | กระทบอะไรใน spec นี้ |
|---|---|---|
| 1 | **Meta Data 1 เก็บอะไร** และมีตัวเลือกจำกัดหรือกรอกเสรี | ถ้ามีตัวเลือกจำกัด `meta_data_1` ควรเป็น enum/lookup + validate ที่ API (400 ถ้าค่าไม่อยู่ในชุด) ตอนนี้เป็น free text |
| 2 | ~~การผูก LINE เข้ากับ location~~ **ตัดสินสำหรับช่วงทดลองแล้ว (2026-11-25)** | LINE ผูกกับผู้ใช้เว็บ ไม่ใช่ location · ผู้ส่งเลือกจุดเองผ่าน LIFF · ผู้สมัครผ่าน LIFF ไม่มีทีมจนกว่าแอดมินกำหนด · เจ้าของและแอดมินยกเลิกการผูกได้ — ดูข้อ 9 · เป็นข้อตัดสินช่วงทดลอง ยังไม่ใช่คำตอบสุดท้ายของ TOR |
| 3 | ~~เกณฑ์มาตรฐานคุณภาพน้ำ (ปกติ/เฝ้าระวัง/เกินมาตรฐาน)~~ **ตอบแล้ว (2026-12-18): ไม่ต้องมี** แสดงเป็นตัวเลขและกราฟอย่างเดียว | ยังไม่ใส่ field `status` ใน response ของ `/locations` เพราะไม่มีเกณฑ์จริง — **ไม่ควรคิดเกณฑ์เอง** เพราะเป็นข้อมูลที่ผู้ใช้จะนำไปตัดสินใจ |
| 4 | ~~แผนที่ต้องเปิดให้คนทั่วไปดูได้โดยไม่ login หรือไม่~~ **ตอบแล้ว (2026-12-07): ต้องล็อกอินต่อไป** | ตอนนี้ `GET /locations` ต้อง authenticate ถ้าต้องเปิด public ต้องแยก endpoint สาธารณะที่ตัดข้อมูลส่วนบุคคลออก (ชื่อสมาชิก, LINE, email) |

---

## 12. Security checklist

- [ ] รหัสผ่าน hash ด้วย bcrypt (cost >= 10) ไม่เก็บ plaintext และไม่ส่ง `password_hash` ออก response ใดเลย
- [ ] `role`, `team_id`, `created_by_user_id`, `source` เป็นค่าที่ server กำหนด **ไม่รับจาก client**
- [ ] ตรวจ `X-Line-Signature` จาก raw body ก่อนประมวลผล webhook ทุกครั้ง
- [ ] rate limit `/auth/login` (ป้องกัน brute force)
- [ ] อัปโหลดรูป: ตรวจชนิดไฟล์จาก magic bytes ไม่ใช่แค่นามสกุล/`Content-Type`, จำกัดขนาด (เช่น 5MB -> 413), สร้างชื่อไฟล์เองด้วย UUID ไม่ใช้ชื่อที่ client ส่งมา (ป้องกัน path traversal)
- [ ] ไฟล์ทั้งหมดเสิร์ฟผ่าน API ที่ตรวจสิทธิ์ ไม่ใช่ static directory
- [ ] ไม่ส่ง `line_user_id` ดิบออกจาก endpoint ใดเลย ส่งเฉพาะ boolean `line_linked` (ดูข้อ 9)
- [ ] route `/line/*` ตรวจ LINE ID token ทุกครั้ง และ `/line/link` มี rate limit
- [ ] ใช้ parameterized query / ORM ทุกจุด (ค่าที่มาจาก `q`, `bbox` ไปอยู่ใน SQL)

### ยี่ห้อ default และยี่ห้อของทีม (2026-12-18)

- `PUT /strip-brands/:id/default` (admin) ตั้งยี่ห้อนี้เป็น default และยกเลิก default เดิม · `is_default` อยู่ในผลของ `/strip-brands` · `PATCH /strip-brands/:id` ไม่รับ `is_default` · `DELETE` ยี่ห้อ default -> 409
- `PATCH /teams/:id` (admin) รับ `team_name` และ/หรือ `strip_brand_id` (uuid หรือ `null` เพื่อกลับไปใช้ default) · ยี่ห้อที่ไม่มี -> 404
- `GET /teams` คืน `strip_brand_id` (ที่ทีมเลือก) และ `effective_strip_brand_id` (ที่ใช้จริง: ที่เลือก ไม่งั้น default ไม่งั้น `null`)
