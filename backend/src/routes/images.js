import { Router } from 'express';
import { z } from 'zod';
import { many, one } from '../db.js';
import { AppError, notFound } from '../lib/errors.js';
import { assertCanEditLocation } from '../lib/authz.js';
import { resolveUpload } from '../lib/uploads.js';

// mounted at /api/v1/locations/:locationId/images
export const locationImages = Router({ mergeParams: true });

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20)
});

locationImages.get('/', async (req, res, next) => {
  try {
    const { page, limit } = listQuery.parse(req.query);
    const location = await one(`SELECT * FROM locations WHERE id = $1`, [req.params.locationId]);
    if (!location) throw notFound('ไม่พบจุดตรวจวัดนี้');
    assertCanEditLocation(req.user, location);

    const total = await one(
      `SELECT count(*)::int AS n FROM images WHERE location_id = $1 AND status <> 'deleted'`,
      [location.id]
    );
    // line_user_id is deliberately not selected: it never leaves the server
    const rows = await many(
      `SELECT i.id, i.received_at, i.expires_at, i.status, i.user_id, u.first_name, u.last_name
         FROM images i
         LEFT JOIN users u ON u.id = i.user_id
        WHERE i.location_id = $1 AND i.status <> 'deleted'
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
        file_url: `/api/v1/images/${r.id}/file`,
        uploaded_by: r.user_id ? { first_name: r.first_name, last_name: r.last_name } : null
      })),
      meta: { page, limit, total: total.n }
    });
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
