# Strip AI Interpretation (phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Photos received through LINE are sent to an AI vision service, and the result is stored in `ai_image_results` and shown to location editors. Nothing is written to `indicator_readings`.

**Architecture:** A provider-neutral interpreter module (`lib/ai/`) returns a validated JSON result. A single-process worker (`lib/interpretation.js`) works through a serial queue and a periodic sweep, claims `images` rows, calls the interpreter and records the outcome. The LINE bot enqueues new photos. The image list route exposes the latest result, and a retry route re-queues failed photos.

**Tech Stack:** Node ES modules, Express, zod v4, `@google/genai` (Gemini), PGlite tests with `node:test`, React.

**Spec:** `docs/superpowers/specs/2026-12-04-strip-ai-interpretation-design.md`

## Global Constraints

- Never insert into `indicator_readings` from this pipeline.
- Send the AI only the image bytes, its MIME type and the fixed prompt. Never send a LINE user ID, name, email or location.
- Code comments, `console.*` output and thrown `Error` messages are in English. API error messages and UI text are in Thai.
- SQL is parameterized, goes through `backend/src/db.js` and runs on both PGlite and pg. No schema change and no migration.
- Tests never call a real AI service. Use `setInterpreter(fake)`.
- UI uses no green, amber or red. Status pills are `pill--neutral`, `pill--indigo` or `pill--teal`, with text.
- The worker runs only when `AI_PROVIDER` is not `none`. The default is `none`, and the app must start without any AI config.
- Config keys and defaults:
  - `AI_PROVIDER` = `none` | `gemini` (default `none`)
  - `GEMINI_API_KEY`
  - `GEMINI_MODEL` (required when the provider is `gemini`; no default in code)
  - `AI_MIN_CONFIDENCE` = `0.5`
  - `AI_MIN_INTERVAL_MS` = `4000`
  - `AI_SWEEP_INTERVAL_MS` = `300000`
  - `AI_TIMEOUT_MS` = `60000`

## Review Focus

1. **A photo that is not a test strip** (selfie, river, blank). Expect `failed`, the label "ไม่พบแถบวัดในรูป", and no values. *Test: Task 2, `not a strip -> failed with reason not_a_strip`.*
2. **Gemini quota or rate limit (HTTP 429).** The image returns to `received` and is retried on a later sweep, never marked `failed`. *Test: Task 2, `rate limited -> back to received`.*
3. **The AI returns malformed JSON or out-of-range fields** (confidence 1.5, missing `readings`). Expect `failed`, with the raw text kept in `raw_response`. *Tests: Task 1 parse tests and Task 2 `invalid output -> failed`.*
4. **The server restarts while an image is `processing`.** On start, the image goes back to `received`. *Test: Task 2, `startup resets processing rows`.*
5. **The photo file is missing on disk, or a retry targets a deleted file.** A missing file means `failed` with reason `file_missing` and no crash. A retry with a null `file_path` returns 410. *Tests: Task 2 and Task 3.*

---

### Task 1: Interpreter module (config, result schema, Gemini provider)

**Files:**
- Modify: `backend/src/config.js`, `backend/.env.example`, `.env.example` (root), `docker-compose.yml` (api `environment`), `backend/package.json` (add `@google/genai`)
- Create: `backend/src/lib/ai/result.js`, `backend/src/lib/ai/gemini.js`, `backend/src/lib/ai/index.js`
- Test: `backend/tests/ai.test.js`

**Interfaces:**
- Produces: `config.ai = { provider, geminiApiKey, geminiModel, minConfidence, minIntervalMs, sweepIntervalMs, timeoutMs }`
- Produces (`result.js`):
  - `STRIP_PROMPT: string`
  - `parseInterpretation(text: string) -> { ok: true, output: StripResult } | { ok: false, error: string }`
  - `StripResult = { is_test_strip: boolean, brand_guess: string|null, readings: Array<{ parameter: string, value: number|null, value_text: string, unit: string|null, confidence: number }>, notes: string }`
  - `confidence` is in [0, 1]. `readings` may be empty only when `is_test_strip` is false.
- Produces (`index.js`):
  - `getInterpreter() -> Interpreter | null` (null when the provider is `none`)
  - `setInterpreter(fake | null)` (tests only; overrides `getInterpreter`)
  - `Interpreter = { provider: string, model: string, interpret({ buffer: Buffer, mimeType: string }) -> Promise<{ text: string }> }`
  - The interpreter throws `AiRateLimitError` (exported from `index.js`) on 429 or quota errors, and a plain `Error` otherwise.

- [ ] **Step 1: Write failing tests in `backend/tests/ai.test.js`**
  - `parseInterpretation accepts a valid strip result`: a JSON string with two readings → `ok === true`, and `output.readings.length === 2`.
  - `parseInterpretation accepts fenced JSON`: the same payload wrapped in a markdown json code fence → `ok === true`.
  - `parseInterpretation rejects non-JSON`: input `'sorry I cannot'` → `ok === false`.
  - `parseInterpretation rejects confidence above 1`: one reading with `confidence: 1.5` → `ok === false`.
  - `parseInterpretation rejects a strip with no readings`: `is_test_strip: true`, `readings: []` → `ok === false`.
  - `getInterpreter is null when AI_PROVIDER is unset` → `null`.
  - `setInterpreter overrides`: `setInterpreter(fake)`, then `getInterpreter() === fake`, then `setInterpreter(null)`.

- [ ] **Step 2: Run** `cd backend && node --test tests/ai.test.js`. Expected: FAIL (module not found).

- [ ] **Step 3: Add `config.ai`.** Read the env keys in Global Constraints. When `provider === 'gemini'`, require both `GEMINI_API_KEY` and `GEMINI_MODEL` (use the existing `required()` helper). An unknown provider throws `unknown AI_PROVIDER: <value>`. Add the keys to both `.env.example` files with a Thai comment. Set `GEMINI_MODEL=` with a comment telling the reader to pick a free-tier vision model from https://ai.google.dev/gemini-api/docs/pricing. Add the keys to the `docker-compose.yml` api environment as `${KEY:-}`.

- [ ] **Step 4: Implement `result.js`.**
  - Build a zod schema for `StripResult`.
  - `parseInterpretation` strips one surrounding code fence if present, then runs `JSON.parse` and the schema. Return the first zod issue message as `error`.
  - `STRIP_PROMPT` is fixed English text that tells the model:
    - Decide whether the photo shows a water-quality test strip or a colour test kit result. If not, return `is_test_strip: false` and empty readings.
    - Report every parameter pad on the strip, in order. Include the parameter name as printed or as commonly known, the estimated value with its unit, and `value_text` for ranges or blocks such as "0.5-1".
    - No colour chart is provided, so the values are estimates from typical scales for that parameter. Lower `confidence` when lighting, focus or the brand is uncertain.
    - Never invent pads that are not visible.
    - Reply with JSON only, in the exact shape of the schema.

- [ ] **Step 5: Implement `gemini.js`: `createGeminiInterpreter({ apiKey, model, timeoutMs }) -> Interpreter`.**
  - Use `GoogleGenAI` from `@google/genai`.
  - Call `models.generateContent` with an `inlineData` image part (base64), then a text part with `STRIP_PROMPT`.
  - Set `responseMimeType: 'application/json'` and `temperature: 0`.
  - Return `{ text: response.text }`.
  - Abort after `timeoutMs`.
  - Map a 429 or `RESOURCE_EXHAUSTED` error to `AiRateLimitError`.
  - Check the installed SDK's exported names (`node_modules/@google/genai`) before writing the call, rather than relying on memory.
  - Gemini is not covered by automated tests (Task 5 checks it by hand).

- [ ] **Step 6: Implement `index.js`.** Provide `getInterpreter`, `setInterpreter` and `AiRateLimitError`. Create the Gemini interpreter lazily, once.

- [ ] **Step 7: Run** `node --test tests/ai.test.js`, then `npm test`. Expected: all PASS.

- [ ] **Step 8: Commit.** `git commit -m "Add AI interpreter module with Gemini provider"`

### Task 2: Interpretation worker

**Files:**
- Create: `backend/src/lib/interpretation.js`
- Modify: `backend/src/index.js`, `backend/src/dev-server.js` (call `startInterpretationWorker()` after the app listens)
- Test: `backend/tests/interpretation.test.js` (its own PGlite instance; copy the bootstrap from `line.test.js`; insert a `locations` row and `images` rows directly with SQL, and write a PNG into `UPLOAD_DIR`)

**Interfaces:**
- Consumes: `getInterpreter`, `AiRateLimitError` and `parseInterpretation` from Task 1, `resolveUpload` from `lib/uploads.js`, and `detectImageType` from `middleware/upload.js` for the MIME type.
- Produces:
  - `processImage(imageId: string) -> Promise<'processed' | 'failed' | 'deferred' | 'skipped'>`
  - `enqueueImage(imageId: string) -> void` (does nothing unless the worker is started)
  - `startInterpretationWorker() -> void`
  - `drainQueue() -> Promise<void>` (tests)
  - `resetStaleProcessing() -> Promise<number>`

Outcome rules for `processImage`:

| Situation | `images.status` | `ai_image_results` row | Return |
|---|---|---|---|
| Claim fails (row is not `received`) | unchanged | none | `skipped` |
| File missing on disk | `failed` | `status='failed'`, `raw_response={ error: 'file_missing' }` | `failed` |
| `AiRateLimitError` | back to `received` | none | `deferred` |
| Other interpreter error | `failed` | `failed`, `{ error: <message> }` | `failed` |
| `parseInterpretation` not ok | `failed` | `failed`, `{ error: 'invalid_output', text }` | `failed` |
| `is_test_strip === false` | `failed` | `failed`, `{ error: 'not_a_strip', output }` | `failed` |
| Valid, minimum reading confidence < `minConfidence` | `processed` | `low_confidence`, `{ output }`, `confidence` = minimum | `processed` |
| Valid, otherwise | `processed` | `success`, `{ output }`, `confidence` = minimum | `processed` |

- Claim with `UPDATE images SET status='processing' WHERE id=$1 AND status='received' RETURNING id, file_path`.
- `ai_provider` = `` `${interpreter.provider}:${interpreter.model}` ``.
- `raw_response` always includes `model`.
- When no interpreter is configured, `processImage` returns `skipped` without claiming.

- [ ] **Step 1: Write failing tests.** One per table row, named after the row (for example `not a strip -> failed with reason not_a_strip`, `rate limited -> back to received`, `invalid output -> failed`, `low confidence -> processed with low_confidence`). Each asserts:
  - the image status
  - the count, `status` and `raw_response.error` of `ai_image_results` rows
  - that `SELECT count(*) FROM indicator_readings` is unchanged

  Add these tests too:
  - `startup resets processing rows`: two `processing` rows → `resetStaleProcessing()` returns 2 → both rows are `received`.
  - `fake receives only image bytes and mime type`: the fake records its argument → the keys are exactly `['buffer', 'mimeType']`.
  - `queue processes serially`: enqueue 3 images with the worker started (use small interval config) → `drainQueue()` → all 3 are `processed`, and the fake never ran 2 calls at the same time (track an in-flight counter).

- [ ] **Step 2: Run** `node --test tests/interpretation.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement `interpretation.js`.**
  - Use an in-memory FIFO with one consumer, and wait `minIntervalMs` between interpreter calls.
  - `startInterpretationWorker()`:
    - If `getInterpreter()` is null, log `AI interpretation disabled (AI_PROVIDER=none)` and return.
    - Otherwise call `resetStaleProcessing()`, then sweep (enqueue all `received` images, oldest first), then repeat the sweep every `sweepIntervalMs` with an `unref()`'d timer.
  - Wrap every DB and filesystem step so that one bad image never stops the queue. Log errors in English.

- [ ] **Step 4: Run the tests, then `npm test`.** Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "Add serial AI interpretation worker for LINE photos"`

### Task 3: Hook into LINE intake, image list result, retry route

**Files:**
- Modify: `backend/src/lib/lineBot.js`, `backend/src/routes/images.js`
- Test: `backend/tests/line.test.js` (add tests at the end)

**Interfaces:**
- Consumes: `enqueueImage` from Task 2.
- Produces:
  - `GET /api/v1/locations/:id/images` items gain `ai_result: null | { status: 'success'|'low_confidence'|'failed', confidence: number|null, reason: string|null, brand_guess: string|null, readings: StripResult['readings'], created_at }`. This is the latest `ai_image_results` row for the image. `reason` is `raw_response.error`. `readings` is `[]` when the result failed.
  - `POST /api/v1/images/:id/retry` → `200 { data: { id, status: 'received' } }`. It requires `canEditLocation`. A missing image returns 404. A status other than `failed` returns 409 `NOT_RETRYABLE` with "รูปนี้ไม่อยู่ในสถานะที่แปลผลใหม่ได้". A null `file_path` returns 410 `GONE`.

- [ ] **Step 1: Write failing tests.**
  - `bot: stored photo reply mentions interpretation`: the reply text equals `บันทึกรูปที่จุด <name> แล้ว ระบบกำลังแปลผล`.
  - `image list: ai_result null before interpretation, filled after`: use `setInterpreter(fake)` and `processImage(row.id)`. The list item's `ai_result.status` is `'success'`, its `readings[0].parameter` matches the fake, and the item has no `raw_response` key.
  - `image list: failed result exposes reason, not raw text`.
  - `retry: failed -> received, 409 for processed, 410 when file gone, 403 outsider, 404 unknown`.

- [ ] **Step 2: Run** `node --test tests/line.test.js`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.**
  - In `lineBot.handleImage`, after a successful insert, call `enqueueImage(inserted.id)` and change the success reply text.
  - In the list query, add a `LEFT JOIN LATERAL` for the latest `ai_image_results` per image (`ORDER BY created_at DESC LIMIT 1`). This works on PG16 and PGlite.
  - Add the retry route on the `images` router. Load the image, then its location, then call `assertCanEditLocation`. Next apply the status and file checks, run `UPDATE ... SET status='received' WHERE id=$1 AND status='failed'`, and call `enqueueImage`.

- [ ] **Step 4: Run** `npm test`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "Queue LINE photos for AI interpretation; expose results and retry"`

### Task 4: Show the status and AI readings in the LINE photo card

**Files:**
- Modify: `frontend/src/api/locations.js` (add `retryImageInterpretation(imageId)`, a `POST /images/:id/retry` wrapper), `frontend/src/components/LineImagesCard.jsx`, `frontend/src/index.css` (only if a new layout class is needed)

**Interfaces:**
- Consumes: `ai_result` and the retry route from Task 3.

Fixed Thai copy:

| State | Pill text | Pill class |
|---|---|---|
| `status` is `received` or `processing` | รอแปลผล | `pill--neutral` |
| `ai_result.status` is `success` | แปลผลแล้ว | `pill--teal` |
| `ai_result.status` is `low_confidence` | แปลผลแล้ว · ความมั่นใจต่ำ | `pill--indigo` |
| `status` is `failed` | แปลผลไม่สำเร็จ | `pill--neutral` |

Failure reason text, shown under the pill:

| `reason` | Text |
|---|---|
| `not_a_strip` | ไม่พบแถบวัดในรูป |
| `file_missing` | ไม่พบไฟล์รูป |
| `invalid_output` | AI ตอบกลับในรูปแบบที่อ่านไม่ได้ |
| anything else | เกิดข้อผิดพลาดระหว่างแปลผล |

Other copy:
- Retry button: แปลผลใหม่. It is shown only for `failed`.
- Under readings: "ค่าจาก AI เป็นค่าประมาณ ยังไม่ถูกบันทึกเป็นค่าตัวชี้วัด"
- Replace the card hint with: "รูปที่สมาชิกส่งเข้ามาทาง LINE สำหรับจุดนี้ ระบบส่งรูปให้ AI อ่านค่าอัตโนมัติ ขณะนี้ระบบยังไม่ลบรูปอัตโนมัติ"

- [ ] **Step 1: Implement.**
  - Each `Photo` tile shows the pill, then either `readings` as a small list (`parameter`: `value_text` and `unit`) or the reason text, then the retry button.
  - After a retry succeeds, update that tile's status to `received` locally. While the request is in flight, disable the button. Show `err.message` on failure.
- [ ] **Step 2: Run** `cd frontend && npm run lint && npm run build`. Expected: no errors.
- [ ] **Step 3: Check by hand** in `npm run dev` against `npm run dev:pglite`. Insert a `failed` image and a `success` result with psql on :5433, then confirm both tiles render and the retry button works.
- [ ] **Step 4: Commit.** `git commit -m "Show AI interpretation status and readings on LINE photos"`

### Task 5: Trial script, docs, real Gemini check

**Files:**
- Create: `backend/scripts/try-interpret.js`. It reads one image path from argv, runs `detectImageType`, `getInterpreter().interpret` and `parseInterpretation`, then prints JSON. It touches no database. Add `"ai:try": "node scripts/try-interpret.js"` to `backend/package.json`.
- Modify:
  - `docs/api-spec.md` §8 (the `ai_result` field and the retry route), §9 (step 3 now queues interpretation and writes no readings yet)
  - `docs/architecture.md` (AI service section)
  - `CLAUDE.md` Gotchas: AI interpretation exists, but nothing is written to `indicator_readings`. The worker is single-process, and `AI_PROVIDER=none` disables it.
  - `docs/tor.md` row 1.3.3: "phase 1 in progress"
  - `docs/line-setup.md`: a short "Gemini" section on getting a key at aistudio.google.com, setting env, and noting that free-tier data may be used by Google.

- [ ] **Step 1: Write the script and the docs.**
- [ ] **Step 2: Run** `npm test`. Expected: PASS.
- [ ] **Step 3: Check by hand with a real key** (the owner runs this): `AI_PROVIDER=gemini GEMINI_API_KEY=... GEMINI_MODEL=... npm run ai:try <strip.jpg>` prints a valid result. Repeat with a non-strip photo and expect `is_test_strip: false`.
- [ ] **Step 4: Commit.** `git commit -m "Document AI interpretation and add a one-image trial script"`
