import { Router } from 'express';
import { z } from 'zod';
import { many, one, query } from '../db.js';
import { conflict, notFound } from '../lib/errors.js';
import { removeEmptyFolders, removeUpload, resolveUpload, storeImage } from '../lib/uploads.js';
import { uploadImage } from '../middleware/upload.js';

// Admin-only: the router is mounted behind authenticate + requireAdmin in app.js.
const router = Router();

const body = z.object({
  name: z.string().trim().min(1).max(255),
  // a blank description is stored as NULL, not ''
  description: z
    .string()
    .trim()
    .max(2000)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional()
});

const patchBody = body
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'ต้องระบุฟิลด์ที่จะแก้ไขอย่างน้อยหนึ่งฟิลด์' });

const COLUMNS = `id, name, description, chart_image_path, is_default, created_at, updated_at`;

// Public shape of a brand: never expose the storage path or the audit column.
// ?v=<updated_at> busts the browser cache when the chart is replaced.
function view(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    is_default: row.is_default,
    chart_image_url: row.chart_image_path
      ? `/api/v1/strip-brands/${row.id}/chart?v=${new Date(row.updated_at).getTime()}`
      : null,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

router.get('/', async (_req, res, next) => {
  try {
    const rows = await many(`SELECT ${COLUMNS} FROM strip_brands ORDER BY lower(name)`);
    res.json({ data: rows.map(view) });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const input = body.parse(req.body);
    // a duplicate name (case-insensitive unique index; zod .trim() already strips surrounding spaces) raises 23505 -> 409 in errorHandler
    const created = await one(
      `INSERT INTO strip_brands (name, description, created_by_user_id)
            VALUES ($1,$2,$3)
         RETURNING ${COLUMNS}`,
      [input.name, input.description ?? null, req.user.id]
    );
    res.status(201).json({ data: view(created) });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', async (req, res, next) => {
  try {
    const input = patchBody.parse(req.body);
    const sets = [];
    const params = [];
    for (const field of ['name', 'description']) {
      if (field in input) {
        params.push(input[field] ?? null);
        sets.push(`${field} = $${params.length}`);
      }
    }
    params.push(req.params.id);
    const updated = await one(
      `UPDATE strip_brands SET ${sets.join(', ')} WHERE id = $${params.length}
         RETURNING ${COLUMNS}`,
      params
    );
    if (!updated) throw notFound('ไม่พบยี่ห้อนี้');
    res.json({ data: view(updated) });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    // the default brand is what teams without a choice fall back on, so it can't disappear
    const target = await one(`SELECT is_default FROM strip_brands WHERE id = $1`, [req.params.id]);
    if (!target) throw notFound('ไม่พบยี่ห้อนี้');
    if (target.is_default) {
      throw conflict('ลบยี่ห้อ default ไม่ได้ กรุณาตั้งยี่ห้ออื่นเป็น default ก่อน');
    }
    const deleted = await one(`DELETE FROM strip_brands WHERE id = $1 RETURNING chart_image_path`, [
      req.params.id
    ]);
    if (!deleted) throw notFound('ไม่พบยี่ห้อนี้');
    await removeUpload(deleted.chart_image_path);
    await removeEmptyFolders(deleted.chart_image_path);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// the unique index allows one default, so clear the old one first; a concurrent race fails with 409 (23505)
router.put('/:id/default', async (req, res, next) => {
  try {
    const target = await one(`SELECT id FROM strip_brands WHERE id = $1`, [req.params.id]);
    if (!target) throw notFound('ไม่พบยี่ห้อนี้');
    await query(`UPDATE strip_brands SET is_default = false WHERE is_default AND id <> $1`, [target.id]);
    const updated = await one(
      `UPDATE strip_brands SET is_default = true WHERE id = $1 RETURNING ${COLUMNS}`,
      [target.id]
    );
    res.json({ data: view(updated) });
  } catch (err) {
    next(err);
  }
});

router.put('/:id/chart', uploadImage, async (req, res, next) => {
  try {
    const existing = await one(`SELECT id, chart_image_path FROM strip_brands WHERE id = $1`, [
      req.params.id
    ]);
    if (!existing) throw notFound('ไม่พบยี่ห้อนี้');

    // store first: a rejected file (bad magic bytes) leaves the old chart untouched
    const { relative } = await storeImage(req.file, 'strip-charts', existing.id);
    const updated = await one(
      `UPDATE strip_brands SET chart_image_path = $1 WHERE id = $2 RETURNING ${COLUMNS}`,
      [relative, existing.id]
    );
    if (!updated) {
      // the brand was deleted while the file was being stored: drop the orphaned file
      await removeUpload(relative);
      await removeEmptyFolders(relative);
      throw notFound('ไม่พบยี่ห้อนี้');
    }

    await removeUpload(existing.chart_image_path);
    await removeEmptyFolders(existing.chart_image_path);
    res.json({ data: view(updated) });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/chart', async (req, res, next) => {
  try {
    const row = await one(`SELECT chart_image_path FROM strip_brands WHERE id = $1`, [req.params.id]);
    if (!row) throw notFound('ไม่พบยี่ห้อนี้');
    if (!row.chart_image_path) throw notFound('ยี่ห้อนี้ยังไม่มีแผ่นเทียบสี');
    res.sendFile(resolveUpload(row.chart_image_path));
  } catch (err) {
    next(err);
  }
});

export default router;
