import { one } from '../db.js';
import { AppError } from '../lib/errors.js';
import { verifyIdToken } from '../lib/line.js';

// LIFF pages run inside LINE and have no web login, so they authenticate with the LINE ID token
// (header X-Line-Id-Token) instead of the web JWT. LINE verifies the token and gives us `sub`;
// the linked web user is whoever owns that `sub`.
export async function requireLineIdentity(req, _res, next) {
  try {
    const idToken = req.get('x-line-id-token');
    if (!idToken) {
      throw new AppError(401, 'LINE_TOKEN_INVALID', 'ยืนยันตัวตนกับ LINE ไม่สำเร็จ กรุณาเปิดหน้านี้ใหม่จากแชต LINE');
    }
    const { sub } = await verifyIdToken(idToken);
    req.lineUserId = sub;
    next();
  } catch (err) {
    next(err);
  }
}

// Same columns as `authenticate`, plus the LINE fields. Reloaded on every request so
// deactivation and unlinking take effect immediately. Returns null when nothing is linked.
export async function loadLineUser(lineUserId) {
  const user = await one(
    `SELECT u.id, u.email, u.first_name, u.last_name, u.role, u.team_id, u.is_active,
            u.avatar_image_path, u.updated_at, u.line_user_id, u.line_location_id, t.team_name
       FROM users u
       LEFT JOIN teams t ON t.id = u.team_id
      WHERE u.line_user_id = $1`,
    [lineUserId]
  );
  if (user && !user.is_active) {
    throw new AppError(403, 'ACCOUNT_DISABLED', 'บัญชีนี้ถูกระงับการใช้งาน');
  }
  return user;
}

export async function requireLineUser(req, res, next) {
  await requireLineIdentity(req, res, async (err) => {
    if (err) return next(err);
    try {
      const user = await loadLineUser(req.lineUserId);
      if (!user) {
        throw new AppError(403, 'LINE_NOT_LINKED', 'บัญชี LINE นี้ยังไม่ได้ผูกกับบัญชีผู้ใช้');
      }
      req.user = user;
      next();
    } catch (e) {
      next(e);
    }
  });
}
