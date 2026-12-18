# CLAUDE.md

Water-quality reporting system with an interactive map, built from a Thai TOR. The current TOR is v2 (`TOR_IRCS_v2.pdf`, single delivery due 2027-01-08); `docs/tor.md` summarises it, with a clause-by-clause checklist.

- `backend/`: Express + PostgreSQL REST API (ES modules, plain JavaScript)
- `frontend/`: React + Vite SPA with Leaflet/OpenStreetMap
- `db/`: `schema.sql` and `seed.sql`
- `docs/`: `tor.md`, `architecture.md` and `api-spec.md`

## Commands

Backend (run in `backend/`; needs a `.env` copied from `.env.example` with `JWT_SECRET` set):

```bash
npm test             # integration tests on PGlite; no database needed
npm run dev:pglite   # API on :4000 without Docker/Postgres; data is in memory and lost on restart.
                     # The same database is open to pgAdmin/psql at postgres://postgres@127.0.0.1:5433/postgres
npm run dev          # API against DATABASE_URL
npm run migrate      # apply schema and seed, create the admin from ADMIN_EMAIL/ADMIN_PASSWORD
```

Frontend (run in `frontend/`; there are no frontend tests):

```bash
npm run dev     # :5173
npm run build
npm run lint
```

`docker compose up` from the repo root runs Postgres and the API; it requires `POSTGRES_PASSWORD` and `JWT_SECRET`.

## Rules

- Ask before assuming when a requirement is ambiguous. Don't pick a default silently.
- Don't invent answers to these open requirements (`docs/api-spec.md` §11):
  1. What Meta Data 1 stores (free text for now)
  2. (Answered 2026-12-18: no water-quality thresholds. Show numbers and charts only, with no status field, threshold lines or status colours.)
  3. (Answered 2026-12-07: the map stays behind login.)
- TOR v2 also leaves open what "measurement result" on a map pin means (clause 1.2.2) and what the AI should read from a photo (1.3.3); see `docs/tor.md` §4.
- LINE binding was decided for the trial on 2026-11-25 (not a final TOR answer): LINE binds to a web user (`users.line_user_id`), photos go to the location that user chose in LIFF (`users.line_location_id`), new LIFF registrants have no team until an admin assigns one, owner and admin can unlink.
- Write code comments, `console.*` output and thrown `Error` messages in English.
- Keep API error messages returned to clients and all UI text in Thai.
- Keep the owner's explanatory comments in the code, including the ones comparing React to Swift/iOS concepts.

## Backend invariants

- Authorization lives in one rule, `canEditLocation` in `backend/src/lib/authz.js`: admins can edit everything, and members can edit locations in their own team. Edit rights never come from `created_by_user_id`, which is audit-only.
- The server sets `role`, `team_id` at registration, `created_by_user_id` and reading `source`. Never accept them from the client where the route assigns them.
- Never return raw `line_user_id` from any endpoint; expose the boolean `line_linked` instead.
- Detect upload types from magic bytes, generate filenames with UUIDs, and serve files through authenticated routes, never a static directory.
- Use parameterized SQL only. Go through `backend/src/db.js`, which supports both `pg` and PGlite.
- Tests run on PGlite, so SQL must work on both engines. PGlite is PostgreSQL 18 while `docker-compose.yml` runs 16; error codes can differ between them (RESTRICT violations are `23001` on 18, `23503` on 16).

## Gotchas

- `schema.sql` describes the latest schema and is applied only to an empty database. Existing databases get changes from `db/migrations/NNN_*.sql`, which `migrate.js` runs once each and records in `schema_migrations`. For a schema change, edit `schema.sql` and add a new idempotent migration file (`ADD COLUMN IF NOT EXISTS` and the like). Docker runs migrations on every `docker compose up`.
- Locations have no member name: the responsible party shown is the location's team. Users have `first_name`/`last_name` (required at registration, null on older accounts) and a profile image served through authenticated routes.
- `docs/api-spec.md` is the design, not the current state. AI interpretation of LINE photos exists (`backend/src/lib/ai/`, `backend/src/lib/interpretation.js`, `POST /images/:id/retry`, `ai_result` in the image list) but writes nothing to `indicator_readings`; the worker is single-process and `AI_PROVIDER=none` (default) disables it. The 24-hour retention job (`backend/src/lib/retention.js`) deletes the file of a `processed` image 24 hours after interpretation; queued and failed photos are kept so they can be retried, and a failed AI call is never retried automatically (the image ends as `failed`; a person re-requests it via `POST /images/:id/retry`; only crash recovery re-enqueues never-interpreted rows), and the row and AI result stay.
- LIFF routes (`/api/v1/line/*`) authenticate with the LINE ID token in header `X-Line-Id-Token`, not the web JWT; the frontend marks those calls with the `skipAuth` request flag. The webhook (`/webhook/line`) is mounted before `express.json` because the signature needs the raw body, and nginx forwards `/webhook/`. `VITE_LIFF_ID` is a build-time arg (rebuild `web` after changing `LIFF_ID`). Setup and the manual test checklist are in `docs/line-setup.md`.
- `strip_brands` holds admin-registered colour charts (admin-only `/api/v1/strip-brands`, page `/admin/strip-brands`). The AI does not read them yet, and the 24-hour retention job never deletes their images. One brand can be the default (`is_default`, partial unique index; it can't be deleted until another is set), and an admin can pick one brand per team (`teams.strip_brand_id`, admin-only `PATCH /teams/:id`); a team without a pick uses the default, exposed as `effective_strip_brand_id` on `GET /teams`. Deleting a chosen brand sends its teams back to the default.
- `<img src>` can't send the bearer token, so load protected images through `fetchLocationImageUrl`.

## Frontend conventions

- Add API calls in `src/api/<resource>.js` as thin wrappers around `apiClient`. Pages don't call axios directly.
- `apiClient` moves the server's error message into `err.message`, so pages display that.
- Hiding UI by role is for usability only; the backend enforces permissions.
- Styling is a soft console: tokens at the top of `src/index.css`. A navy header band sits behind each page title, and periwinkle (`--indigo`) is for interaction and selection. Teal is the data colour (pins, readings). Teams and indicator types get categorical hues `--c1..--c4` through `src/lib/tone.js`, ranked by sorted id. Keep status colors (green, amber, red) out of the UI: there are no water-quality thresholds, so nothing may read as good or bad water.

Map markers are clustered with `react-leaflet-cluster` in `MapPage.jsx`. Keep each pin's `position` array and `icon` stable between renders (memoised in `LocationMarker`): a new array makes react-leaflet call `setLatLng`, which collapses an open spiderfy fan.

Known gaps: there's no email or self-service password reset (an admin issues a temporary password from the users page via `POST /users/:id/reset-password`; existing tokens stay valid and nothing forces a change on first login), and there are no frontend tests.
