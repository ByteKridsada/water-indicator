# LINE Photo Intake via LIFF Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Field staff send water photos to a LINE Official Account; each photo is stored against the location the sender chose, using a LINE account linked to a web user through a LIFF page. No AI step.

**Architecture:** `users.line_user_id` (UNIQUE) links one LINE account to one web user; `users.line_location_id` remembers the location photos go to. A LIFF page (React route `/liff`, no web JWT) proves the LINE identity with a LINE ID token and the web account with email + password, then lets the user pick a location from their team. The LINE webhook (`POST /webhook/line`, raw-body HMAC check) resolves the sender to a user, downloads the image, and stores it in `images`. Photos are viewed through authenticated routes guarded by `canEditLocation`.

**Tech Stack:** Express 4, zod, multer-free (LINE content is fetched server-side), PGlite tests (`node --test`), React 19 + Vite, `@line/liff`.

**Spec:** conversation decisions of 2026-11-25 (recorded in the user's memory `project-open-requirements` item 2); `docs/api-spec.md` §8–§9 and `docs/architecture.md` §LINE flow are the older design this plan replaces where they conflict.

## Global Constraints

- Open requirement #2 is answered for the trial: LINE binds to a **web user**, not a location. Requirements #1 (Meta Data 1), #3 (thresholds) and #4 (public map) stay open; do not touch them.
- A new LIFF registrant gets `team_id = NULL` (existing `/auth/register` behaviour); an admin assigns the team. A member with no team cannot choose a location or store photos. Admins may use any location.
- Never return raw `line_user_id` from any endpoint. Expose the boolean `line_linked`.
- LINE data is untrusted: verify `X-Line-Signature` on the **raw bytes** before parsing; verify the ID token with LINE (`POST https://api.line.me/oauth2/v2.1/verify`, form fields `id_token`, `client_id`) and read `sub` from LINE's answer only.
- Images: detect type with `detectImageType` (magic bytes), file name = UUID, stored under `<UPLOAD_DIR>/line-images/<locationId>/`, never a static directory, size cap `config.maxUploadBytes`.
- `images.expires_at = received_at + 24 hours`. The retention job is NOT part of this plan (known gap, recorded in Task 9).
- SQL: parameterized only, through `backend/src/db.js`; must run on PGlite (PG 18) and Postgres 16.
- Client-facing error messages and UI text in Thai; code comments, `console.*` and thrown `Error` messages in English. New React components get short Swift/iOS-analogy comments like the existing files.
- Schema changes: edit `db/schema.sql` AND add an idempotent migration `db/migrations/NNN_*.sql`.
- Frontend: API calls only in `src/api/<resource>.js`; no status colours (green/amber/red); teal = brand/data, indigo = interaction.
- End every commit message with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Do not push; do not commit `.env` files.

## Review Focus

1. A LINE account that is already linked to another web user tries to link again → 409, existing link untouched (Task 3).
2. Forged or re-serialised webhook body: signature must be checked against the exact raw bytes; a body with different whitespace but a valid signature of the original must fail (Task 5).
3. Sender's rights change after linking (deactivated, team removed, location now belongs to another team): every photo is re-checked against current state (Task 5).
4. LINE re-delivers the same message, or sends a burst: no duplicate row or file (Task 5).
5. Non-image or oversized content, or a failed download, arrives as an "image": nothing stored, no partial file left, webhook still answers 200 (Task 5).

---

## File Structure

| File | Responsibility |
|---|---|
| `db/schema.sql`, `db/migrations/002_line_binding.sql` | users LINE columns; drop `locations.line_user_id` |
| `backend/src/config.js` | `config.line` (env vars) |
| `backend/src/lib/line.js` | LINE API access (ID-token verify, reply, content download), signature check, test override |
| `backend/src/middleware/liffAuth.js` | `requireLineUser`: ID token → linked, active user |
| `backend/src/routes/line.js` | `/api/v1/line/*` for the LIFF page |
| `backend/src/lib/lineBot.js` | `processEvents(events)`: bot behaviour for webhook events |
| `backend/src/routes/lineWebhook.js` | `POST /webhook/line` raw body, signature, async processing |
| `backend/src/routes/images.js` | `locationImages`, `images` routers (list, file) |
| `backend/tests/line.test.js` | all LINE tests (own PGlite + server, same header pattern as `api.test.js`) |
| `frontend/src/api/line.js`, `pages/LiffPage.jsx`, `components/LiffLinkForm.jsx`, `components/LiffLocationPicker.jsx` | LIFF experience |
| `frontend/src/components/LineImagesCard.jsx` | photo gallery on the location edit page |
| `docs/line-setup.md` | how to create the free LINE channels and run the tunnel |

---

### Task 1: Move LINE binding to users; drop `locations.line_user_id`

**Files:**
- Modify: `db/schema.sql` (users table ~line 39-52; locations ~72, ~79; images comments ~96-103)
- Create: `db/migrations/002_line_binding.sql`
- Modify: `backend/src/routes/locations.js` (remove `line_user_id` from `createBody`, `serialize`, INSERT, PATCH field list; remove `line_linked`)
- Modify: `backend/tests/api.test.js` (~296, ~367-382)
- Modify: `frontend/src/pages/LocationFormPage.jsx` (~23, 112, 141, 249-253), `DashboardPage.jsx` (~60 and the "ผูก LINE" column ~166 plus its header), `MapPage.jsx` (~155 pill)

**Interfaces:**
- Produces: columns `users.line_user_id VARCHAR(255) UNIQUE NULL`, `users.line_location_id UUID NULL REFERENCES locations(id) ON DELETE SET NULL`. `locations` has no LINE column; location payloads have no `line_user_id` / `line_linked`.

- [ ] **Step 1: Update the existing tests first.** In `api.test.js` delete the `line_user_id: 'U4af4980629'` fixture field and the two tests "list ส่ง line_linked…" and "detail ส่ง line_user_id…". Add a test `'location payloads carry no LINE fields'` asserting `'line_user_id' in item === false` and `'line_linked' in item === false` for list and detail.
- [ ] **Step 2: Run** `cd backend && npm test` → the new test FAILS (fields still returned).
- [ ] **Step 3: Edit `schema.sql`:** add the two users columns (with Thai/English comment that `line_location_id` is the location photos from this user's LINE go to), remove `locations.line_user_id` and `idx_locations_line_user_id`, fix the `images` comments that say matching goes through `locations.line_user_id`.
- [ ] **Step 4: Write `002_line_binding.sql`** (idempotent): `ALTER TABLE users ADD COLUMN IF NOT EXISTS line_user_id VARCHAR(255) UNIQUE;` `ALTER TABLE users ADD COLUMN IF NOT EXISTS line_location_id UUID REFERENCES locations(id) ON DELETE SET NULL;` `ALTER TABLE locations DROP COLUMN IF EXISTS line_user_id;` with a comment that existing LINE IDs on locations are discarded by design (owner decision 2026-11-25).
- [ ] **Step 5: Edit `locations.js`** to drop every `line_user_id`/`line_linked` reference (and the now-unneeded `includeLineUserId` option of `serialize`; update its callers).
- [ ] **Step 6: Edit the three frontend files** to remove the LINE field, the dashboard linked count/column and the map pill. Keep column layout intact (adjust the grid template if the dashboard row uses a fixed column count).
- [ ] **Step 7: Verify:** `cd backend && npm test` → all PASS; `cd frontend && npm run lint && npm run build` → no new warnings/errors.
- [ ] **Step 8: Commit** `git add -A db backend frontend` → message "Move LINE binding to users; drop locations.line_user_id".

---

### Task 2: LINE config and API client

**Files:**
- Modify: `backend/src/config.js`, `backend/.env.example`, root `.env.example`, `docker-compose.yml` (`api.environment`)
- Create: `backend/src/lib/line.js`
- Create: `backend/tests/line.test.js` (harness header only + unit tests for this task)

**Interfaces:**
- Produces `config.line = { channelSecret, channelAccessToken, loginChannelId, liffId }` from env `LINE_CHANNEL_SECRET`, `LINE_CHANNEL_ACCESS_TOKEN`, `LINE_LOGIN_CHANNEL_ID`, `LIFF_ID`; all default `''` (the app must still start without them).
- Produces in `lib/line.js`:
  - `verifySignature(rawBody: Buffer, signature: string | undefined, secret: string): boolean` (HMAC-SHA256, base64, `crypto.timingSafeEqual`; `false` when secret or signature is empty)
  - `verifyIdToken(idToken: string): Promise<{ sub: string, name: string | null }>` (throws `AppError(401, 'LINE_TOKEN_INVALID', 'ยืนยันตัวตนกับ LINE ไม่สำเร็จ กรุณาเปิดหน้านี้ใหม่จากแชต LINE')`; 503 `LINE_NOT_CONFIGURED` when `loginChannelId` empty)
  - `replyMessage(replyToken: string, texts: string[]): Promise<void>` (LINE reply API, text messages, max 5)
  - `downloadContent(messageId: string): Promise<Buffer>` (rejects if larger than `config.maxUploadBytes`)
  - `setLineApi(fake: { verifyIdToken, replyMessage, downloadContent } | null): void` — tests inject fakes; the three functions above delegate to the override when set
  - `liffUrl(): string` → `https://liff.line.me/${config.line.liffId}`

- [ ] **Step 1: Write failing tests** in `line.test.js`: copy the harness header of `api.test.js` (env vars first, with extra `LINE_CHANNEL_SECRET='test-line-secret'`, `LINE_LOGIN_CHANNEL_ID='test-login'`, `LIFF_ID='1234567890-TestLiff'`, `UPLOAD_DIR='./tmp-test-uploads-line'`; PGlite, `runMigrations`, `createApp`, `call()` helper). Tests: `verifySignature` true for a correct signature of the raw bytes; false for a wrong signature, a missing signature, an empty secret, and a body that differs by one whitespace character.
- [ ] **Step 2: Run** `node --test tests/line.test.js` → FAIL (module missing).
- [ ] **Step 3: Implement** `config.line` and `lib/line.js` per the signatures. Use global `fetch` for LINE (`https://api.line.me/v2/bot/message/reply`, `https://api-data.line.me/v2/bot/message/{id}/content` with `Authorization: Bearer <channelAccessToken>`, the verify endpoint with `application/x-www-form-urlencoded`). Check `Content-Length`/buffer size against `maxUploadBytes`.
- [ ] **Step 4: Add env placeholders** (blank values + one-line Thai comment) to both `.env.example` files and pass the four variables through `docker-compose.yml` `api.environment` with `${VAR:-}` defaults.
- [ ] **Step 5: Run** `node --test tests/line.test.js` → PASS; `npm test` → PASS.
- [ ] **Step 6: Commit** "Add LINE config and API client".

---

### Task 3: Account linking API and `line_linked` flags

**Files:**
- Create: `backend/src/middleware/liffAuth.js`, `backend/src/routes/line.js`
- Modify: `backend/src/app.js` (mount `/api/v1/line`), `backend/src/routes/auth.js` (`USER_COLUMNS`, `publicUser`, login query; add `DELETE /me/line`), `backend/src/routes/users.js` (`ADMIN_SELECT`, serializer, add `DELETE /:id/line`)
- Test: `backend/tests/line.test.js`

**Interfaces:**
- Consumes: `verifyIdToken`, `setLineApi` (Task 2); `rateLimit` from `middleware/rateLimit.js`.
- Produces:
  - `requireLineUser(req, res, next)` in `liffAuth.js`: reads header `X-Line-Id-Token`; missing → 401 `LINE_TOKEN_INVALID`; calls `verifyIdToken`; loads the user with `line_user_id = sub` (same columns as `authenticate` plus `line_user_id`, `line_location_id`); none → 403 `LINE_NOT_LINKED` ('บัญชี LINE นี้ยังไม่ได้ผูกกับบัญชีผู้ใช้'); inactive → 403 `ACCOUNT_DISABLED`; sets `req.user`, `req.lineUserId`.
  - `GET /api/v1/line/status` (ID token only, no linked requirement) → `{ data: { linked: false } }` or `{ data: { linked: true, user: { first_name, last_name, email, role, team: {id, team_name} | null }, location: { id, location_name } | null } }`.
  - `POST /api/v1/line/link` body `{ email, password }` + header `X-Line-Id-Token`, `rateLimit({ max: 10 })`. Same credential checks and error messages as `/auth/login` (reuse, do not copy the DUMMY_HASH logic: extract a shared helper from `auth.js` if needed). Returns `{ data: { linked: true } }`.
  - `publicUser` and the admin user serializer add `line_linked: boolean`; every query that feeds them selects `line_user_id` (never returned raw).
  - `DELETE /api/v1/auth/me/line` (JWT) and `DELETE /api/v1/users/:id/line` (admin) → set `line_user_id = NULL, line_location_id = NULL`; return the updated user; admin route 404 `ไม่พบผู้ใช้นี้` for unknown id.

- [ ] **Step 1: Write failing tests.** Inject a fake via `setLineApi({ verifyIdToken: async (t) => { if (t === 'bad') throw new AppError(401,'LINE_TOKEN_INVALID','x'); return { sub: t.replace('token-', ''), name: null }; } })`. Cases: status without header → 401; status with `token-U1` unlinked → `linked:false`; link with right credentials → 200 and status becomes `linked:true`; wrong password → 401 `INVALID_CREDENTIALS` and not linked; inactive user → 403; same pair again → 200 (idempotent); `token-U1` already bound to user A while user B tries → 409 `LINE_ALREADY_LINKED` and A still bound (Review Focus 1); user already bound to `U1` linking with `token-U2` → 409 `USER_ALREADY_LINKED`; `/auth/me` and the `/users` list contain `line_linked` and never `line_user_id` or `line_location_id`; `DELETE /auth/me/line` clears; admin `DELETE /users/:id/line` clears, member calling it → 403, unknown id → 404.
- [ ] **Step 2: Run** `node --test tests/line.test.js` → FAIL.
- [ ] **Step 3: Implement** the middleware, router and the serializer/query edits. Map PG `23505` on `users_line_user_id_key` to `LINE_ALREADY_LINKED` (check the user holding it explicitly before UPDATE as well; do not rely on the race alone). Thai messages: `LINE_ALREADY_LINKED` 'บัญชี LINE นี้ผูกกับผู้ใช้อื่นอยู่แล้ว', `USER_ALREADY_LINKED` 'บัญชีนี้ผูกกับ LINE อื่นอยู่แล้ว ต้องยกเลิกการผูกเดิมก่อน'.
- [ ] **Step 4: Run** `npm test` → PASS.
- [ ] **Step 5: Commit** "Add LINE account linking API and line_linked flag".

---

### Task 4: Location selection API

**Files:**
- Modify: `backend/src/routes/line.js`
- Test: `backend/tests/line.test.js`

**Interfaces:**
- Consumes: `requireLineUser`, `canEditLocation`/`assertCanEditLocation` (`lib/authz.js`).
- Produces:
  - `GET /api/v1/line/locations?q=` (requireLineUser) → `{ data: [{ id, location_name }], current_location_id: string | null }`. Admin: all locations; member with team: that team's locations; member without team: `[]`. `q` is a case-insensitive substring of `location_name`; ordered by name; at most 100 rows.
  - `PUT /api/v1/line/location` body `{ location_id: uuid }` (requireLineUser) → sets `users.line_location_id`; 404 if the location does not exist; 403 via `assertCanEditLocation`; 400 on non-UUID. Returns `{ data: { id, location_name } }`.

- [ ] **Step 1: Write failing tests:** member sees only own-team locations; `q` filters; no-team member gets `[]`; admin sees all; selecting an own-team location persists and `/line/status.location` reflects it and `current_location_id` matches; selecting another team's location → 403 and previous selection unchanged; unknown uuid → 404; `not-a-uuid` → 400; unlinked token → 403 `LINE_NOT_LINKED`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `npm test` → PASS.
- [ ] **Step 5: Commit** "Add LIFF location selection API".

---

### Task 5: Webhook and bot

**Files:**
- Create: `backend/src/lib/lineBot.js`, `backend/src/routes/lineWebhook.js`
- Modify: `backend/src/app.js` (mount `/webhook/line` **before** `express.json`), `frontend/nginx.conf` (proxy `location /webhook/` to `http://api:4000` with the same forwarded headers as `/api/`)
- Test: `backend/tests/line.test.js`

**Interfaces:**
- Consumes: `verifySignature`, `replyMessage`, `downloadContent`, `liffUrl` (Task 2); `detectImageType`, `storeImage`, `removeUpload` (existing, `storeImage(file: { buffer }, folder, ownerId)`); `canEditLocation`.
- Produces:
  - `processEvents(events: object[]): Promise<void>` in `lineBot.js` — never throws; per-event errors are logged in English and answered with the failure reply when a reply token exists.
  - `webhookRouter` default export of `lineWebhook.js`: `POST /` with `express.raw({ type: '*/*', limit: '1mb' })`; invalid/missing signature → 401 (nothing parsed); valid → respond `200` immediately, then run `processEvents(JSON.parse(raw).events)` in the background; malformed JSON with a valid signature → 400.
  - `flushWebhookWork(): Promise<void>` exported from `lineWebhook.js` — awaits in-flight background work (tests only).

Bot rules per event (ignore events whose `source.type !== 'user'`):

| Event | Condition | Behaviour (Thai reply text must contain the quoted part) |
|---|---|---|
| text | message text trimmed equals `เปลี่ยนจุด` | reply with `liffUrl()` ("เลือกจุดตรวจวัดที่นี่") |
| text | anything else | reply: current state hint; unlinked → link instructions with `liffUrl()`; linked → "ส่งรูปได้เลย" plus current location name if any |
| image | no user with this `line_user_id` | reply "ยังไม่ได้ผูกบัญชี" + `liffUrl()` + "แล้วส่งรูปใหม่อีกครั้ง"; **no download, no row** |
| image | user inactive | reply "บัญชีถูกระงับ"; nothing stored |
| image | non-admin and `team_id` null | reply "ยังไม่ถูกกำหนดทีม" + "ติดต่อผู้ดูแลระบบ"; nothing stored |
| image | `line_location_id` null, or the location no longer passes `canEditLocation` | reply "ยังไม่ได้เลือกจุดตรวจวัด" + `liffUrl()`; nothing stored |
| image | otherwise | skip if `line_message_id` already in `images`; `downloadContent`; `detectImageType`; `storeImage({ buffer }, 'line-images', locationId)`; `INSERT INTO images (location_id, line_user_id, user_id, line_message_id, file_path, status, expires_at) VALUES (…, 'received', now() + interval '24 hours') ON CONFLICT (line_message_id) DO NOTHING RETURNING id`; if no row returned, `removeUpload` the new file; reply "บันทึกรูปที่จุด {location_name} แล้ว" |
| image | download/type/size failure | reply "บันทึกรูปไม่สำเร็จ"; remove any file written; no row |

- [ ] **Step 1: Write failing tests** (sign bodies with `crypto.createHmac('sha256','test-line-secret').update(raw).digest('base64')`; send the exact raw string; fake `replyMessage` records `(replyToken, texts)`, fake `downloadContent` returns a valid PNG buffer (reuse the `PNG` pattern from `api.test.js`) unless a test overrides it; call `await flushWebhookWork()` before asserting):
  1. missing signature, wrong signature → 401, no replies, no rows.
  2. body re-serialised with different whitespace but signature of the original → 401 (Review Focus 2).
  3. unlinked sender image → reply contains `ยังไม่ได้ผูกบัญชี` and the LIFF URL; `downloadContent` not called; zero `images` rows.
  4. linked member without team → "ยังไม่ถูกกำหนดทีม"; no row.
  5. linked, team, no selected location → "ยังไม่ได้เลือกจุดตรวจวัด"; no row.
  6. happy path: row has `location_id`, `user_id`, `line_user_id`, `line_message_id`, status `received`, `expires_at - received_at` between 23.9 and 24.1 hours; file exists under `<UPLOAD_DIR>/line-images/<locationId>/` with a `.png` name that is a UUID; reply contains the location name.
  7. same event delivered twice → one row, one file on disk (Review Focus 4).
  8. user deactivated after linking → "บัญชีถูกระงับ", no row (Review Focus 3); team changed so the remembered location is no longer theirs → "ยังไม่ได้เลือกจุดตรวจวัด".
  9. content is plain text bytes → "บันทึกรูปไม่สำเร็จ", no row, no file; `downloadContent` rejecting → same and the request still got 200; buffer of `maxUploadBytes + 1` → rejected (Review Focus 5).
  10. text `เปลี่ยนจุด` → reply with LIFF URL; group-source event → ignored (no reply, no row).
- [ ] **Step 2: Run** `node --test tests/line.test.js` → FAIL.
- [ ] **Step 3: Implement** `lineBot.js` and `lineWebhook.js` per the table. Order matters: signature check first, 200 before any database or LINE call.
- [ ] **Step 4: Edit `nginx.conf`** to forward `/webhook/` and keep `client_max_body_size` as is.
- [ ] **Step 5: Run** `npm test` → PASS.
- [ ] **Step 6: Commit** "Add LINE webhook and photo intake".

---

### Task 6: Image list and file routes

**Files:**
- Create: `backend/src/routes/images.js` (exports `locationImages` and `images` routers, same shape as `routes/readings.js`)
- Modify: `backend/src/app.js` (`/api/v1/locations/:locationId/images` before `/api/v1/locations`; `/api/v1/images`, both behind `authenticate`)
- Test: `backend/tests/line.test.js`

**Interfaces:**
- Produces:
  - `GET /api/v1/locations/:locationId/images?page&limit` → `{ data: [{ id, received_at, expires_at, status, file_url: '/api/v1/images/<id>/file', uploaded_by: { first_name, last_name } | null }], meta }`; newest first; excludes `status = 'deleted'`; requires `canEditLocation` (403), 404 for unknown location. No `line_user_id` in the payload.
  - `GET /api/v1/images/:id/file` → the file via `res.sendFile(resolveUpload(path))`; 404 unknown id; 403 without `canEditLocation` on the image's location; 410 `GONE` ('รูปนี้ถูกลบตามนโยบายเก็บรักษาแล้ว') when `file_path` is null or status deleted.

- [ ] **Step 1: Write failing tests** (insert images through the webhook helper from Task 5): list returns newest first with the right `uploaded_by`; other team's member → 403; admin OK; no `line_user_id` key; file route returns bytes with an image content type for an editor, 403 for an outsider, 410 after setting `file_path = NULL, status = 'deleted'` directly, 404 for a random uuid, 401 without a token.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `npm test` → PASS.
- [ ] **Step 5: Commit** "Add LINE photo list and file routes".

---

### Task 7: LIFF page (frontend)

**Files:**
- Modify: `frontend/package.json` (+ lockfile: `@line/liff`), `frontend/src/api/client.js`, `frontend/src/App.jsx`, `frontend/src/index.css`, `frontend/Dockerfile`, `docker-compose.yml` (`web.build.args`)
- Create: `frontend/src/api/line.js`, `frontend/src/pages/LiffPage.jsx`, `frontend/src/components/LiffLinkForm.jsx`, `frontend/src/components/LiffLocationPicker.jsx`

**Interfaces:**
- Consumes: backend routes from Tasks 3-4; existing `register` in `api/auth.js` (creates the account; its JWT is ignored here).
- Produces in `api/line.js` (all pass `skipAuth: true`, see below, and the ID token as header `X-Line-Id-Token`): `fetchLineStatus(idToken)`, `linkLine(idToken, { email, password })`, `listLineLocations(idToken, q)`, `chooseLineLocation(idToken, locationId)`.
- `client.js` change: a request config flag `skipAuth` makes the request interceptor not add the web JWT and makes the response interceptor not clear the stored token on 401, so a LIFF call can never log the web session out.
- Route `/liff` is public (outside `ProtectedRoute` and `Layout`), uses `AuthLayout` or an equivalent centred card.

Behaviour of `LiffPage` (state machine, Thai UI text):
1. `VITE_LIFF_ID` empty → message "ยังไม่ได้ตั้งค่า LIFF" (no crash). `liff.init({ liffId })` failure → show `err.message`-based Thai error with a retry button.
2. Not logged in to LINE → `liff.login()`; then `liff.getIDToken()`; on 401 from the API (expired token) → `liff.login()` again.
3. Status `linked: false` → `LiffLinkForm`: two tabs "เข้าสู่ระบบ" / "สมัครสมาชิก" (register needs email, password, first and last name, reusing the same validation rules and Thai messages as `RegisterPage`; no team field, with a note that the admin assigns the team). Submit = (register then) `linkLine`. Errors show `err.message`.
4. Linked, non-admin, `team` null → message "บัญชีของคุณยังไม่ถูกกำหนดทีม กรุณาติดต่อผู้ดูแลระบบ แล้วเปิดหน้านี้อีกครั้ง".
5. Linked with rights → `LiffLocationPicker`: search box (debounced `q`), list of locations as buttons, current one marked, choosing calls `chooseLineLocation`; success view "เลือก {name} แล้ว กลับไปที่แชตแล้วส่งรูปได้เลย" with a "ปิดหน้านี้" button calling `liff.closeWindow()`.

- [ ] **Step 1: Install** `cd frontend && npm install @line/liff`.
- [ ] **Step 2: Implement** `client.js` flag, `api/line.js`, the page and two components, the `/liff` route and CSS (tokens from `index.css`; no status colours; works at phone width).
- [ ] **Step 3: Wire the build variable:** `frontend/Dockerfile` `ARG VITE_LIFF_ID` + `ENV VITE_LIFF_ID=$VITE_LIFF_ID` before `npm run build`; `docker-compose.yml` `web.build.args: VITE_LIFF_ID: ${LIFF_ID:-}`.
- [ ] **Step 4: Verify:** `npm run lint` (only the 3 known `set-state-in-effect` warnings may remain; avoid adding more) and `npm run build` succeed; open `/liff` in Chrome without a LIFF id and confirm the "ยังไม่ได้ตั้งค่า LIFF" message renders and `/map` still requires login. Full LIFF behaviour is verified manually in Task 9 (needs a real LINE channel).
- [ ] **Step 5: Commit** "Add LIFF page for linking LINE and choosing a location".

---

### Task 8: Profile/admin unlink and photo gallery (frontend)

**Files:**
- Modify: `frontend/src/api/auth.js` (+`unlinkMyLine()`), `frontend/src/api/users.js` (+`unlinkUserLine(id)`), `frontend/src/pages/ProfilePage.jsx`, `frontend/src/components/UserEditDialog.jsx`, `frontend/src/pages/AdminUsersPage.jsx` (merge the returned row, as `handleUserSaved` does), `frontend/src/pages/LocationFormPage.jsx`, `frontend/src/api/locations.js` (+`listLocationImages(id, params)`, `fetchLocationPhotoUrl(imageId)` via blob like `fetchLocationImageUrl`), `frontend/src/index.css`
- Create: `frontend/src/components/LineImagesCard.jsx`

**Interfaces:**
- Consumes: `line_linked` on the user payloads; `DELETE /auth/me/line`, `DELETE /users/:id/line`, image routes (Task 6).
- Produces: `LineImagesCard({ locationId })` — grid of thumbnails (blob URLs, revoked on unmount), received time via existing `format.js` helpers, empty state "ยังไม่มีรูปที่ส่งผ่าน LINE", shows only when `isEdit && canEdit` in `LocationFormPage`.

- [ ] **Step 1: Profile page:** row "LINE": linked → "ผูกแล้ว" + button "ยกเลิกการผูก" with `window.confirm`; unlinked → "ยังไม่ได้ผูก — เปิดแชต LINE ของระบบแล้วส่งรูปหรือพิมพ์ข้อความ เพื่อรับลิงก์ผูกบัญชี". After unlinking, refresh the auth user.
- [ ] **Step 2: Admin dialog:** in `UserEditDialog` a section "LINE" showing linked state and a button "ยกเลิกการผูก LINE" when `line_linked`; it must not close mid-request (reuse the `resetBusy`-style busy callback) and the parent row updates.
- [ ] **Step 3: Gallery:** implement `LineImagesCard` and mount it in `LocationFormPage` below the location image card.
- [ ] **Step 4: Verify:** `npm run lint` and `npm run build`; with a dev stack (see CLAUDE.md commands, PGlite + Vite on spare ports) insert one image through the webhook test helper path or SQL plus a file, and confirm the gallery shows it for an editor and the page shows nothing for a read-only viewer. Confirm unlink buttons update state.
- [ ] **Step 5: Commit** "Show LINE link status, unlink controls and LINE photos".

---

### Task 9: Docs, setup guide, CLAUDE.md, manual end-to-end check

**Files:**
- Create: `docs/line-setup.md` (Thai)
- Modify: `docs/api-spec.md` (§5 location fields, §8–§9 flow, §11 item 2 closed with the trial decision; new `/line/*`, `/webhook/line`, image routes, `DELETE …/line`), `docs/architecture.md` (LINE sequence ~71-88: sender → user, not location), `CLAUDE.md` (open requirements list now 3 items; invariant "never return raw line_user_id"; "Not implemented yet" now: AI interpretation, 24-hour retention job, `ai-result` route; Gotchas: LIFF routes use ID-token auth, `skipAuth`, webhook needs raw body before `express.json`), `.env.example` comments

- [ ] **Step 1: Write `docs/line-setup.md`:** create a provider; one **Messaging API** channel (OA) → copy channel secret + long-lived access token; one **LINE Login** channel **in the same provider** (name must not contain "LINE") → channel ID; add a LIFF app to the Login channel (size Full, scope `openid`, endpoint URL `https://<tunnel-host>/liff`); put values in root `.env` (`LINE_CHANNEL_SECRET`, `LINE_CHANNEL_ACCESS_TOKEN`, `LINE_LOGIN_CHANNEL_ID`, `LIFF_ID`), `docker compose up -d --build`; free tunnel to `localhost:8080` (Cloudflare quick tunnel; the URL changes on every start, so update the LIFF endpoint URL and the webhook URL `https://<tunnel-host>/webhook/line` in the consoles each time); turn on "Use webhook"; turn off auto-reply and greeting messages in the OA settings; test checklist below.
- [ ] **Step 2: Update the docs and CLAUDE.md** as listed. Replace statements that matching uses `locations.line_user_id`.
- [ ] **Step 3: Update the user's memory** `project_open_requirements.md`: item 2 final wording, note that the plan was implemented (do this only after Step 4 passes).
- [ ] **Step 4: Run the full suite and a manual end-to-end check** (user performs the LINE steps; record results honestly): `cd backend && npm test` → all PASS. Then with a real OA: (a) send a photo as an unlinked user → bot replies with the link; (b) open it, register or log in → linked; (c) admin assigns the team in the users page; (d) open the link again, pick a location; (e) send a photo → "บันทึกรูปที่จุด … แล้ว", photo visible on the location edit page; (f) send the same photo twice quickly → two rows (different message ids), re-delivery is covered by tests; (g) unlink from the profile page → next photo gets the link reply.
- [ ] **Step 5: Commit** "Document LINE photo intake and setup".

---

## Self-review notes

- Coverage: each decision of 2026-11-25 maps to a task — login-first LIFF (3, 7), `line_user_id` on users (1, 3), drop from locations (1), admin assigns team (3, 7), owner/admin unlink (3, 8), remembered location + "เปลี่ยนจุด" (4, 5), drop first unlinked photo (5), images viewed through authenticated routes (6).
- Out of scope, recorded as known gaps in Task 9: AI interpretation, the 24-hour deletion job (photos stay on disk until it exists), `GET /images/:id/ai-result`, more than 100 locations in the LIFF picker without searching, per-photo reply noise on bursts.
- Names used across tasks: `requireLineUser`, `setLineApi`, `verifyIdToken`, `liffUrl`, `processEvents`, `flushWebhookWork`, `line_location_id`, `line_linked`, header `X-Line-Id-Token`, request flag `skipAuth`.
