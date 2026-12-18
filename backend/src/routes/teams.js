import { Router } from 'express';
import { z } from 'zod';
import { many, one } from '../db.js';
import { notFound } from '../lib/errors.js';
import { requireAdmin } from '../middleware/auth.js';

const router = Router();

const teamBody = z.object({ team_name: z.string().trim().min(1).max(255) });

// PATCH may rename the team, pick its strip brand (null = back to the default), or both
const patchBody = teamBody
  .extend({ strip_brand_id: z.string().uuid().nullable() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'ต้องระบุฟิลด์ที่จะแก้ไขอย่างน้อยหนึ่งฟิลด์' });

const TEAM_COLUMNS = `id, team_name, strip_brand_id, created_at`;

router.get('/', async (_req, res, next) => {
  try {
    const rows = await many(
      `SELECT t.id, t.team_name, t.strip_brand_id, t.created_at,
              -- the brand the team actually uses: its own choice, else the default (NULL if neither exists)
              COALESCE(t.strip_brand_id, (SELECT b.id FROM strip_brands b WHERE b.is_default)) AS effective_strip_brand_id,
              (SELECT count(*) FROM locations l WHERE l.team_id = t.id)::int AS location_count,
              (SELECT count(*) FROM users u WHERE u.team_id = t.id)::int AS member_count
         FROM teams t
     ORDER BY t.team_name`
    );
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireAdmin, async (req, res, next) => {
  try {
    const { team_name } = teamBody.parse(req.body);
    const team = await one(
      `INSERT INTO teams (team_name) VALUES ($1) RETURNING id, team_name, created_at`,
      [team_name]
    );
    res.status(201).json({ data: team });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', requireAdmin, async (req, res, next) => {
  try {
    const input = patchBody.parse(req.body);
    if (input.strip_brand_id) {
      const brand = await one(`SELECT id FROM strip_brands WHERE id = $1`, [input.strip_brand_id]);
      if (!brand) throw notFound('ไม่พบยี่ห้อนี้');
    }
    const sets = [];
    const params = [];
    for (const field of ['team_name', 'strip_brand_id']) {
      if (field in input) {
        params.push(input[field]);
        sets.push(`${field} = $${params.length}`);
      }
    }
    params.push(req.params.id);
    const team = await one(
      `UPDATE teams SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING ${TEAM_COLUMNS}`,
      params
    );
    if (!team) throw notFound('ไม่พบทีมนี้');
    res.json({ data: team });
  } catch (err) {
    next(err);
  }
});

// the locations/users FK is ON DELETE SET NULL — locations aren't deleted, they just become teamless
router.delete('/:id', requireAdmin, async (req, res, next) => {
  try {
    const deleted = await one(`DELETE FROM teams WHERE id = $1 RETURNING id`, [req.params.id]);
    if (!deleted) throw notFound('ไม่พบทีมนี้');
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
