import { Router } from 'express';
import { z } from 'zod';
import { many, one } from '../db.js';
import { AppError, notFound } from '../lib/errors.js';
import { assertCanEditLocation } from '../lib/authz.js';
import { resolveUpload } from '../lib/uploads.js';
import { enqueueImage } from '../lib/interpretation.js';
import { getInterpreter } from '../lib/ai/index.js';
import { dayFolder, removeEmptyFolders, removeUpload, storeImage } from '../lib/uploads.js';
import { requireAdmin } from '../middleware/auth.js';
import { uploadImage } from '../middleware/upload.js';

// mounted at /api/v1/locations/:locationId/images
export const locationImages = Router({ mergeParams: true });

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20)
});

// Failure reasons the client may see; anything else (older rows hold raw provider text) is reported generically
const KNOWN_REASONS = new Set(['not_a_strip', 'file_missing', 'invalid_output', 'provider_error', 'rate_limited']);

// Shapes the latest ai_image_results row; raw_response itself is never exposed
function toAiResult(r) {
  if (!r.ai_status) return null;
  const failed = r.ai_status === 'failed';
  const raw = r.ai_raw ?? {};
  return {
    status: r.ai_status,
    confidence: r.ai_confidence === null ? null : Number(r.ai_confidence),
    reason: failed ? (KNOWN_REASONS.has(raw.error) ? raw.error : 'provider_error') : null,
    brand_guess: failed ? null : (raw.output?.brand_guess ?? null),
    readings: failed ? [] : (raw.output?.readings ?? []),
    created_at: r.ai_created_at
  };
}

locationImages.get('/', async (req, res, next) => {
  try {
    const { page, limit } = listQuery.parse(req.query);
    const location = await one(`SELECT * FROM locations WHERE id = $1`, [req.params.locationId]);
    if (!location) throw notFound('ไม่พบจุดตรวจวัดนี้');
    assertCanEditLocation(req.user, location);

    const total = await one(
      `SELECT count(*)::int AS n FROM images WHERE location_id = $1`,
      [location.id]
    );
    // line_user_id is deliberately not selected: it never leaves the server
    const rows = await many(
      `SELECT i.id, i.received_at, i.expires_at, i.status, i.user_id, u.first_name, u.last_name,
            (i.line_user_id IS NOT NULL) AS from_line,
            r.status AS ai_status, r.confidence::float8 AS ai_confidence,
            r.raw_response AS ai_raw, r.created_at AS ai_created_at
         FROM images i
         LEFT JOIN users u ON u.id = i.user_id
         LEFT JOIN LATERAL (
              SELECT status, confidence, raw_response, created_at
                FROM ai_image_results
               WHERE image_id = i.id
            ORDER BY created_at DESC
               LIMIT 1
         ) r ON true
        WHERE i.location_id = $1
     ORDER BY i.received_at DESC, i.id DESC
        LIMIT $2 OFFSET $3`,
      [location.id, limit, (page - 1) * limit]
    );

    res.json({
      data: rows.map((r) => ({
        id: r.id,
        received_at: r.received_at,
        expires_at: r.expires_at,
        status: r.status,
        // channel only: the LINE user id itself never leaves the server
        source: r.from_line ? 'line' : 'web',
        // a deleted photo keeps its row and AI results but has no file to fetch
        file_url: r.status === 'deleted' ? null : `/api/v1/images/${r.id}/file`,
        uploaded_by: r.user_id ? { first_name: r.first_name, last_name: r.last_name } : null,
        ai_result: toAiResult(r)
      })),
      // ai_enabled lets the UI stop waiting for results when AI_PROVIDER=none
      meta: { page, limit, total: total.n, ai_enabled: getInterpreter() !== null }
    });
  } catch (err) {
    next(err);
  }
});

// Admin uploads a photo on the web to be interpreted, without going through LINE.
locationImages.post('/', requireAdmin, uploadImage, async (req, res, next) => {
  try {
    const location = await one(`SELECT id FROM locations WHERE id = $1`, [req.params.locationId]);
    if (!location) throw notFound('ไม่พบจุดตรวจวัดนี้');
    // Without a provider nothing would ever pick the photo up, so refuse instead of storing it
    if (!getInterpreter()) {
      throw new AppError(409, 'AI_DISABLED', 'ยังไม่ได้เปิดใช้การแปลผลด้วย AI');
    }
    // storeImage checks the magic bytes and names the file itself
    const stored = await storeImage(req.file, 'admin-uploads', req.user.id, dayFolder());
    let row;
    try {
      row = await one(
        `INSERT INTO images (location_id, user_id, file_path, status, expires_at)
         VALUES ($1, $2, $3, 'received', now() + interval '24 hours')
         RETURNING id, status, received_at`,
        [location.id, req.user.id, stored.relative]
      );
    } catch (err) {
      await removeUpload(stored.relative).catch(() => {});
      throw err;
    }
    enqueueImage(row.id);
    res.status(201).json({ data: { id: row.id, status: row.status, received_at: row.received_at } });
  } catch (err) {
    next(err);
  }
});

// mounted at /api/v1/images
export const images = Router();

images.get('/:id/file', async (req, res, next) => {
  try {
    const row = await one(`SELECT id, location_id, file_path, status FROM images WHERE id = $1`, [
      req.params.id
    ]);
    if (!row) throw notFound('ไม่พบรูปนี้');
    const location = await one(`SELECT * FROM locations WHERE id = $1`, [row.location_id]);
    assertCanEditLocation(req.user, location);
    if (!row.file_path || row.status === 'deleted') {
      throw new AppError(410, 'GONE', 'รูปนี้ถูกลบตามนโยบายเก็บรักษาแล้ว');
    }
    res.sendFile(resolveUpload(row.file_path));
  } catch (err) {
    next(err);
  }
});

// Admin-only view of every AI attempt for a photo, including what the provider actually sent back.
// raw_response can hold provider error text, so it is never part of the normal image list.
// Latest interpretation of one photo, in the same shape as `ai_result` in the image list
images.get('/:id/ai-result', async (req, res, next) => {
  try {
    const image = await one(`SELECT id, location_id FROM images WHERE id = $1`, [req.params.id]);
    if (!image) throw notFound('ไม่พบรูปนี้');
    const location = await one(`SELECT * FROM locations WHERE id = $1`, [image.location_id]);
    assertCanEditLocation(req.user, location);
    const r = await one(
      `SELECT status AS ai_status, confidence::float8 AS ai_confidence, raw_response AS ai_raw,
              created_at AS ai_created_at
         FROM ai_image_results
        WHERE image_id = $1
     ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      [image.id]
    );
    res.json({ data: r ? toAiResult(r) : null });
  } catch (err) {
    next(err);
  }
});

images.get('/:id/ai-responses', requireAdmin, async (req, res, next) => {
  try {
    const image = await one(`SELECT id FROM images WHERE id = $1`, [req.params.id]);
    if (!image) throw notFound('ไม่พบรูปนี้');
    const rows = await many(
      `SELECT id, status, ai_provider, confidence::float8 AS confidence, raw_response, created_at
         FROM ai_image_results
        WHERE image_id = $1
     ORDER BY created_at DESC, id DESC`,
      [image.id]
    );
    res.json({
      data: rows.map((r) => ({
        id: r.id,
        status: r.status,
        provider: r.ai_provider,
        confidence: r.confidence,
        created_at: r.created_at,
        response: r.raw_response
      }))
    });
  } catch (err) {
    next(err);
  }
});

// Admin removes the original photo; the row and its AI results stay.
images.delete('/:id', requireAdmin, async (req, res, next) => {
  try {
    // One guarded UPDATE decides who wins: the worker only claims 'received' rows, so after this
    // the photo can no longer be picked up, and a photo being interpreted right now is refused.
    const row = await one(
      `UPDATE images SET status = 'deleted', deleted_at = now()
        WHERE id = $1 AND status IN ('received', 'processed', 'failed')
        RETURNING id, file_path`,
      [req.params.id]
    );
    if (!row) {
      const current = await one(`SELECT status FROM images WHERE id = $1`, [req.params.id]);
      if (!current) throw notFound('ไม่พบรูปนี้');
      if (current.status === 'deleted') throw new AppError(410, 'GONE', 'รูปนี้ถูกลบไปแล้ว');
      throw new AppError(409, 'IMAGE_BUSY', 'รูปนี้กำลังแปลผล รอให้เสร็จก่อนแล้วจึงลบ');
    }
    // A file that is already missing is fine (rm with force)
    await removeUpload(row.file_path);
    await removeEmptyFolders(row.file_path);
    await one(`UPDATE images SET file_path = NULL WHERE id = $1 RETURNING id`, [row.id]);
    res.json({ data: { id: row.id, status: 'deleted' } });
  } catch (err) {
    next(err);
  }
});

// Admin only: failures are never retried automatically, so a person decides when to spend another AI call
images.post('/:id/retry', requireAdmin, async (req, res, next) => {
  try {
    const row = await one(`SELECT id, location_id, file_path, status FROM images WHERE id = $1`, [
      req.params.id
    ]);
    if (!row) throw notFound('ไม่พบรูปนี้');
    if (row.status !== 'failed') {
      throw new AppError(409, 'NOT_RETRYABLE', 'รูปนี้ไม่อยู่ในสถานะที่แปลผลใหม่ได้');
    }
    if (!row.file_path) throw new AppError(410, 'GONE', 'รูปนี้ถูกลบตามนโยบายเก็บรักษาแล้ว');
    // The status guard makes a double click safe: only one request flips failed -> received
    const updated = await one(
      `UPDATE images SET status = 'received' WHERE id = $1 AND status = 'failed' RETURNING id`,
      [row.id]
    );
    if (!updated) throw new AppError(409, 'NOT_RETRYABLE', 'รูปนี้ไม่อยู่ในสถานะที่แปลผลใหม่ได้');
    enqueueImage(row.id);
    res.json({ data: { id: row.id, status: 'received' } });
  } catch (err) {
    next(err);
  }
});
