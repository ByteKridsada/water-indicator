import { Router } from 'express';
import { one } from '../db.js';
import { AppError } from '../lib/errors.js';
import { loadLineUser, requireLineIdentity } from '../middleware/liffAuth.js';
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

export default router;
