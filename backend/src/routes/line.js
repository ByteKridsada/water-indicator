import { Router } from 'express';
import { z } from 'zod';
import { many, one } from '../db.js';
import { assertCanEditLocation } from '../lib/authz.js';
import { AppError, notFound } from '../lib/errors.js';
import { loadLineUser, requireLineIdentity, requireLineUser } from '../middleware/liffAuth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { verifyCredentials } from './auth.js';

const router = Router();

// Does not require a link: the LIFF page calls this first to decide between the link form and the app.
router.get('/status', requireLineIdentity, async (req, res, next) => {
  try {
    const user = await loadLineUser(req.lineUserId);
    if (!user) return res.json({ data: { linked: false } });

    const location = user.line_location_id
      ? await one(`SELECT id, location_name FROM locations WHERE id = $1`, [user.line_location_id])
      : null;
    res.json({
      data: {
        linked: true,
        user: {
          first_name: user.first_name ?? null,
          last_name: user.last_name ?? null,
          email: user.email,
          role: user.role,
          team: user.team_id ? { id: user.team_id, team_name: user.team_name ?? null } : null
        },
        location: location ? { id: location.id, location_name: location.location_name } : null
      }
    });
  } catch (err) {
    next(err);
  }
});

const isLineKeyViolation = (err) =>
  err?.code === '23505' && String(err.constraint ?? err.message).includes('line_user_id');

// Binds the caller's LINE account to a web account. The credential check is the same one
// /auth/login uses, so the LIFF page can't be used to probe passwords more cheaply.
router.post('/link', rateLimit({ max: 10 }), requireLineIdentity, async (req, res, next) => {
  try {
    const row = await verifyCredentials(req.body);
    const sub = req.lineUserId;

    // checked explicitly (not only via the UNIQUE constraint) so an existing link is never overwritten
    const holder = await one(`SELECT id FROM users WHERE line_user_id = $1`, [sub]);
    if (holder && holder.id !== row.id) {
      throw new AppError(409, 'LINE_ALREADY_LINKED', 'บัญชี LINE นี้ผูกกับผู้ใช้อื่นอยู่แล้ว');
    }
    const alreadyLinked = new AppError(
      409,
      'USER_ALREADY_LINKED',
      'บัญชีนี้ผูกกับ LINE อื่นอยู่แล้ว ต้องยกเลิกการผูกเดิมก่อน'
    );
    if (row.line_user_id && row.line_user_id !== sub) throw alreadyLinked;

    if (!row.line_user_id) {
      let updated;
      try {
        updated = await one(
          `UPDATE users SET line_user_id = $1 WHERE id = $2 AND line_user_id IS NULL RETURNING id`,
          [sub, row.id]
        );
      } catch (err) {
        // lost a race with another request binding the same LINE account
        if (isLineKeyViolation(err)) {
          throw new AppError(409, 'LINE_ALREADY_LINKED', 'บัญชี LINE นี้ผูกกับผู้ใช้อื่นอยู่แล้ว');
        }
        throw err;
      }
      if (!updated) throw alreadyLinked;
    }
    res.json({ data: { linked: true } });
  } catch (err) {
    next(err);
  }
});

const locationsQuery = z.object({ q: z.string().trim().max(100).optional() });

// Locations the caller may pick: admins see all, members only their team's, a member without a team none.
router.get('/locations', requireLineUser, async (req, res, next) => {
  try {
    const { q } = locationsQuery.parse(req.query);
    const user = req.user;
    let rows = [];
    if (user.role === 'admin' || user.team_id) {
      const params = [];
      const where = [];
      if (user.role !== 'admin') {
        params.push(user.team_id);
        where.push(`team_id = $${params.length}`);
      }
      if (q) {
        // escape LIKE wildcards so the user's literal %, _ and \ match themselves
        params.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`);
        where.push(`location_name ILIKE $${params.length} ESCAPE '\\'`);
      }
      rows = await many(
        `SELECT id, location_name FROM locations
          ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
          ORDER BY location_name, id LIMIT 100`,
        params
      );
    }
    res.json({
      data: rows.map((r) => ({ id: r.id, location_name: r.location_name })),
      current_location_id: user.line_location_id ?? null
    });
  } catch (err) {
    next(err);
  }
});

const selectBody = z.object({ location_id: z.string().uuid() });

router.put('/location', requireLineUser, async (req, res, next) => {
  try {
    const { location_id } = selectBody.parse(req.body);
    const location = await one(`SELECT id, location_name, team_id FROM locations WHERE id = $1`, [location_id]);
    if (!location) throw notFound('ไม่พบจุดตรวจวัดนี้');
    assertCanEditLocation(req.user, location);
    await one(`UPDATE users SET line_location_id = $1 WHERE id = $2 RETURNING id`, [location.id, req.user.id]);
    res.json({ data: { id: location.id, location_name: location.location_name } });
  } catch (err) {
    next(err);
  }
});

export default router;
