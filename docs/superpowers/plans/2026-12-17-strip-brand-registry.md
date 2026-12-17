# Strip Brand Registry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admins can add, edit and delete test-strip brands, each with one colour-chart image, stored in the database.

**Architecture:** A new `strip_brands` table (schema + idempotent migration 004), an admin-only Express router at `/api/v1/strip-brands` that stores the chart through the existing `storeImage` helper, and a new admin page `/admin/strip-brands` in the React app. Nothing reads brands yet; the AI prompt and brand selection are later work.

**Tech Stack:** Express (ES modules), zod, multer, PostgreSQL/PGlite, node:test; React + Vite + axios.

**Spec:** `docs/superpowers/specs/2026-12-17-strip-brand-registry-design.md`

## Global Constraints

- Code comments, `console.*` and thrown `Error` messages in English; API error messages and all UI text in Thai.
- Parameterized SQL only, through `backend/src/db.js` (`one`, `many`); SQL must run on PGlite (PG 18) and PG 16.
- Uploads: magic-byte check and UUID filename via `storeImage` in `backend/src/lib/uploads.js`; serve only through an authenticated route (`res.sendFile(resolveUpload(...))`), never a static directory.
- `created_by_user_id` is set by the server from `req.user.id`, never accepted from the client.
- Schema change = edit `db/schema.sql` **and** add `db/migrations/004_strip_brands.sql` (idempotent).
- Frontend: API calls only in `src/api/stripBrands.js` wrapping `apiClient`; protected images loaded as blobs (same pattern as `fetchLocationImageUrl`). No status colours (green/amber/red).
- Keep existing explanatory comments, including the React ↔ Swift ones.

## Review Focus

1. Name that differs only by case or surrounding spaces from an existing brand (`"AquaCheck"` vs `" aquacheck "`) → 409 with the Thai conflict message, on create and on rename. (Task 2 test)
2. A non-image upload for the chart (text bytes named `chart.jpg`) → 400, and the brand's previous chart is still served. (Task 2 test)
3. A member (non-admin) token on every endpoint, including the list and the chart image → 403. (Task 2 test)
4. Replacing a chart or deleting a brand leaves no orphan file on disk. (Task 2 test)
5. Chart request for a brand that has none → 404 `ยี่ห้อนี้ยังไม่มีแผ่นเทียบสี`; the page shows the "ยังไม่มีแผ่นเทียบสี" badge instead of a broken image. (Task 2 test; Task 3 manual check)

---

### Task 1: `strip_brands` table

**Files:**
- Modify: `db/schema.sql` (new table after `indicator_types`; trigger next to the other `set_updated_at_*` triggers; ER diagram line `USERS ||--o{ STRIP_BRANDS : "created_by"`)
- Create: `db/migrations/004_strip_brands.sql`
- Test: `backend/tests/stripBrands.test.js` (new file; copy the bootstrap of `api.test.js` lines 1–30 with `UPLOAD_DIR = './tmp-test-uploads-brands'` so it does not clash with other test files running in parallel)

**Interfaces:**
- Produces: table `strip_brands(id UUID PK DEFAULT gen_random_uuid(), name VARCHAR(255) NOT NULL, description TEXT, chart_image_path TEXT, created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`, unique index `uq_strip_brands_name_lower ON strip_brands (lower(name))`, trigger `set_updated_at_strip_brands`.

- [ ] **Step 1: Write the failing test** `test('migration creates strip_brands and is idempotent')`: after the bootstrap's `runMigrations()`, call `runMigrations()` again (must not throw); `INSERT` two rows with names `'Brand'` and `'brand'` through `pglite.query` and assert the second rejects with `code === '23505'`.
- [ ] **Step 2: Run** `cd backend && node --test tests/stripBrands.test.js` → FAIL (relation "strip_brands" does not exist).
- [ ] **Step 3: Add the table to `schema.sql` and write `004_strip_brands.sql`** with `CREATE TABLE IF NOT EXISTS`, `CREATE UNIQUE INDEX IF NOT EXISTS`, and `DROP TRIGGER IF EXISTS set_updated_at_strip_brands ON strip_brands;` before `CREATE TRIGGER` (CREATE TRIGGER has no IF NOT EXISTS). Thai header comment in `schema.sql` like the other tables: `-- strip_brands: ยี่ห้อแถบวัดพร้อมรูปแผ่นเทียบสี (แอดมินลงทะเบียน)`.
- [ ] **Step 4: Run** `node --test tests/stripBrands.test.js` → PASS; then `npm test` → all pass.
- [ ] **Step 5: Commit** `git add db/schema.sql db/migrations/004_strip_brands.sql backend/tests/stripBrands.test.js && git commit -m "Add strip_brands table"`

### Task 2: Admin API `/api/v1/strip-brands`

**Files:**
- Create: `backend/src/routes/stripBrands.js`
- Modify: `backend/src/app.js` (mount `app.use('/api/v1/strip-brands', authenticate, requireAdmin, stripBrandRoutes)`; `requireAdmin` from `./middleware/auth.js`)
- Modify: `docs/api-spec.md` (new section after §6 "Indicator Types": `## 6.1 Strip Brands (แอดมิน)` listing the endpoints below)
- Test: `backend/tests/stripBrands.test.js`

**Interfaces:**
- Consumes: `strip_brands` (Task 1); `storeImage(file, 'strip-charts', brandId)`, `removeUpload`, `removeEmptyFolders`, `resolveUpload` from `lib/uploads.js`; `uploadImage` from `middleware/upload.js`; `notFound`, `AppError` from `lib/errors.js`.
- Produces (all JSON wrapped in `{ data }`; brand view = `{ id, name, description, chart_image_url, created_at, updated_at }`, where `chart_image_url` is `/api/v1/strip-brands/<id>/chart?v=<updated_at ms>` or `null`; never return `chart_image_path`):
  - `GET /` → 200 list ordered by `lower(name)`
  - `POST /` body `{ name, description? }` → 201 brand
  - `PATCH /:id` body `{ name?, description? }` (at least one) → 200 brand; 404 `ไม่พบยี่ห้อนี้`
  - `DELETE /:id` → 204; removes the chart file and its empty folder
  - `PUT /:id/chart` multipart field `image` → 200 brand; replaces and removes the old file
  - `GET /:id/chart` → the file; 404 `ไม่พบยี่ห้อนี้` / `ยี่ห้อนี้ยังไม่มีแผ่นเทียบสี`
- Validation (zod): `name` trimmed, 1–255 chars; `description` trimmed, max 2000, nullable. Duplicate name surfaces as PG `23505` → existing handler → 409 `ข้อมูลนี้มีอยู่ในระบบแล้ว`.

- [ ] **Step 1: Write the failing tests** in `stripBrands.test.js` (setup test logs in the admin as in `api.test.js` lines 84–91 and registers one member; reuse the `call`/`upload` helpers, but give `upload` a `method` parameter because the chart route is `PUT`):
  - `admin creates, lists, renames a brand`: POST `{ name: 'AquaCheck 6-in-1', description: 'แถบ 6 ค่า' }` → 201, `chart_image_url === null`, no `chart_image_path` key, no `created_by_user_id` key; GET → contains it; PATCH `{ name: 'AquaCheck 7-in-1' }` → 200 with new name.
  - `duplicate name ignoring case and spaces → 409`: POST `{ name: ' aquacheck 7-in-1 ' }` → 409; PATCH another brand to `'AQUACHECK 7-IN-1'` → 409.
  - `client cannot set created_by_user_id`: POST with `created_by_user_id: memberId` → 201; `SELECT created_by_user_id` via `pglite.query` equals the admin's id.
  - `chart upload, fetch, replace removes old file`: PUT PNG fixture → 200, `chart_image_url` starts with `/api/v1/strip-brands/<id>/chart`; GET chart → 200 `content-type` `image/png`; read the first path from DB, PUT again, assert the old file no longer exists (`fs.access` rejects) and the DB path changed.
  - `non-image chart → 400 and old chart kept`: PUT `Buffer.from('not an image at all')` as `chart.jpg` → 400; GET chart still 200.
  - `chart of brand without one → 404`: new brand, GET chart → 404, message `ยี่ห้อนี้ยังไม่มีแผ่นเทียบสี`.
  - `delete removes row and file`: brand with chart, DELETE → 204; GET list no longer has it; file and its `strip-charts/<id>` folder gone; DELETE again → 404.
  - `member gets 403 everywhere`: member token on GET `/`, POST `/`, PATCH, DELETE, PUT chart, GET chart → all 403.
  - `unknown id → 404` on PATCH and GET chart with a random UUID.
- [ ] **Step 2: Run** `node --test tests/stripBrands.test.js` → FAIL (404 "ไม่พบ endpoint นี้").
- [ ] **Step 3: Implement the router** following `routes/indicatorTypes.js` (PATCH builds `SET` from present fields) and `routes/locations.js` lines 285–337 (image upload/serve/remove). In `PUT /:id/chart`, store the new file first, update the row, then `removeUpload` + `removeEmptyFolders` the old path; if the brand does not exist, 404 before storing. In `DELETE`, delete the row `RETURNING chart_image_path`, then remove the file and empty folders. Add the mount in `app.js` and the §6.1 section in `docs/api-spec.md`.
- [ ] **Step 4: Run** `node --test tests/stripBrands.test.js` → PASS; `npm test` → all pass.
- [ ] **Step 5: Commit** `git add backend/src/routes/stripBrands.js backend/src/app.js backend/tests/stripBrands.test.js docs/api-spec.md && git commit -m "Add admin API for strip brands and colour charts"`

### Task 3: Admin page "ยี่ห้อแถบวัด"

**Files:**
- Create: `frontend/src/api/stripBrands.js`
- Create: `frontend/src/pages/AdminStripBrandsPage.jsx`
- Create: `frontend/src/components/StripBrandDialog.jsx`
- Modify: `frontend/src/App.jsx` (route `/admin/strip-brands` inside the existing `<AdminRoute />`)
- Modify: `frontend/src/components/Layout.jsx` (admin-only `NavLink` "ยี่ห้อแถบวัด" after "จัดการทีม", same markup with an icon from `components/icons.jsx`)
- Modify: `frontend/src/index.css` only if existing classes do not cover the card grid

**Interfaces:**
- Consumes: Task 2 endpoints.
- Produces in `src/api/stripBrands.js`: `listStripBrands() → Brand[]`, `createStripBrand({ name, description }) → Brand`, `updateStripBrand(id, { name?, description? }) → Brand`, `deleteStripBrand(id) → void`, `uploadStripBrandChart(id, file) → Brand` (FormData field `image`, `PUT`), `fetchStripBrandChartUrl(chartImageUrl) → objectURL string` (strip the `/api/v1` prefix, `responseType: 'blob'`, as `fetchLocationPhotoUrl` does).

Behaviour (all text Thai):
- Page title "ยี่ห้อแถบวัด", button "เพิ่มยี่ห้อ". Grid of cards: chart thumbnail (loaded with `fetchStripBrandChartUrl`, object URLs revoked on unmount or on change), name, description, buttons "แก้ไข" and "ลบ". A brand without a chart shows the neutral badge "ยังไม่มีแผ่นเทียบสี" in place of the image. Empty state: "ยังไม่มียี่ห้อแถบวัด เพิ่มยี่ห้อแรกพร้อมรูปแผ่นเทียบสี".
- `StripBrandDialog` (native `<dialog>` like `UserEditDialog`): fields ชื่อยี่ห้อ (required), คำอธิบาย (optional), รูปแผ่นเทียบสี (`accept="image/jpeg,image/png,image/webp"`, preview of the chosen file). On add the image is required, and the dialog calls `createStripBrand` and then `uploadStripBrandChart`. If the upload fails after the brand was created, keep the dialog open in edit mode for that brand and show `err.message`. On edit the image is optional.
- Delete asks `window.confirm('ลบยี่ห้อ "<name>" และรูปแผ่นเทียบสี?')`.
- Errors show `err.message` from `apiClient`.

- [ ] **Step 1: Write `src/api/stripBrands.js`, the dialog, the page, the route and the nav tab.**
- [ ] **Step 2: Run** `cd frontend && npm run lint && npm run build` → no errors.
- [ ] **Step 3: Manual check** with `cd backend && npm run dev:pglite` and `cd frontend && npm run dev`, logged in as the admin: add a brand with a PNG chart → card shows the thumbnail; edit name and replace the image → the thumbnail changes; add `" aquacheck..."` duplicate → Thai 409 message in the dialog; create a brand through the API without a chart → badge shown; delete → card gone. Log in as a member: no "ยี่ห้อแถบวัด" tab, and `/admin/strip-brands` redirects.
- [ ] **Step 4: Commit** `git add frontend/src && git commit -m "Add admin page for strip brands"`

### Task 4: Record the decision in the TOR notes

**Files:**
- Modify: `docs/tor.md` §5 "เรื่องแถบวัด": mark question 2 as answered 2026-12-17 (the admin registers a brand with one colour-chart image; the values come from the chart, not from `indicator_types`) and question 5 (any brand means any registered brand). Leave questions 1 and 3 open, linking the spec.
- Modify: `CLAUDE.md` Gotchas: one line saying `strip_brands` holds admin-registered charts, which the AI does not read yet, and which the 24-hour retention job never deletes.

- [ ] **Step 1: Edit both files.**
- [ ] **Step 2: Run** `cd backend && npm test` once more → all pass.
- [ ] **Step 3: Commit** `git add docs/tor.md CLAUDE.md && git commit -m "Record strip brand registry decision"`
