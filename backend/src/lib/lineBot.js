import { one } from '../db.js';
import { config } from '../config.js';
import { canEditLocation } from './authz.js';
import { detectImageType } from '../middleware/upload.js';
import { dayFolder, removeUpload, storeImage } from './uploads.js';
import { downloadContent, liffUrl, replyMessage } from './line.js';
import { getInterpreter } from './ai/index.js';
import { enqueueImage } from './interpretation.js';

const CHANGE_LOCATION_TEXT = 'เปลี่ยนจุด';

// A reply failure must never break event processing
async function reply(event, texts) {
  if (!event.replyToken) return;
  try {
    await replyMessage(event.replyToken, texts);
  } catch (err) {
    console.error(`LINE reply failed: ${err?.message ?? err}`);
  }
}

// Read fresh on every event so deactivation, team changes and unlinking apply immediately
function loadSender(lineUserId) {
  return one(
    `SELECT u.id, u.role, u.team_id, u.is_active, u.line_location_id
       FROM users u
      WHERE u.line_user_id = $1`,
    [lineUserId]
  );
}

async function handleText(event, userId) {
  const text = (event.message.text ?? '').trim();
  if (text === CHANGE_LOCATION_TEXT) {
    return reply(event, [`เลือกจุดตรวจวัดที่นี่\n${liffUrl()}`]);
  }
  const user = await loadSender(userId);
  if (!user) {
    return reply(event, [`ยังไม่ได้ผูกบัญชี กรุณาผูกบัญชีและเลือกจุดตรวจวัดที่นี่\n${liffUrl()}`]);
  }
  const location = user.line_location_id
    ? await one(`SELECT location_name FROM locations WHERE id = $1`, [user.line_location_id])
    : null;
  const hint = location
    ? `ส่งรูปได้เลย รูปจะถูกบันทึกที่จุด ${location.location_name}\nพิมพ์ "${CHANGE_LOCATION_TEXT}" เพื่อเลือกจุดใหม่`
    : `ส่งรูปได้เลย แต่ยังไม่ได้เลือกจุดตรวจวัด เลือกได้ที่นี่\n${liffUrl()}`;
  return reply(event, [hint]);
}

async function handleImage(event, userId) {
  const messageId = event.message.id;
  const user = await loadSender(userId);
  if (!user) {
    return reply(event, [`ยังไม่ได้ผูกบัญชี กรุณาผูกบัญชีที่นี่\n${liffUrl()}\nแล้วส่งรูปใหม่อีกครั้ง`]);
  }
  if (!user.is_active) return reply(event, ['บัญชีถูกระงับ ไม่สามารถบันทึกรูปได้']);
  if (user.role !== 'admin' && !user.team_id) {
    return reply(event, ['ยังไม่ถูกกำหนดทีม กรุณาติดต่อผู้ดูแลระบบ']);
  }
  const location = user.line_location_id
    ? await one(`SELECT id, team_id, location_name FROM locations WHERE id = $1`, [user.line_location_id])
    : null;
  if (!location || !canEditLocation(user, location)) {
    return reply(event, [`ยังไม่ได้เลือกจุดตรวจวัด เลือกจุดที่นี่\n${liffUrl()}`]);
  }

  // Duplicate delivery: LINE retries webhooks, so a known message id is silently skipped
  if (await one(`SELECT 1 AS found FROM images WHERE line_message_id = $1`, [messageId])) return;

  let stored = null;
  try {
    const buffer = await downloadContent(messageId);
    if (!Buffer.isBuffer(buffer) || buffer.length > config.maxUploadBytes) {
      throw new Error('downloaded content is missing or over the upload limit');
    }
    detectImageType(buffer);
    // TOR 1.3.2: one folder per member, then one per day (Thai time)
    stored = await storeImage({ buffer }, 'line-images', user.id, dayFolder());
    const inserted = await one(
      `INSERT INTO images (location_id, line_user_id, user_id, line_message_id, file_path, status, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'received', now() + interval '24 hours')
       ON CONFLICT (line_message_id) DO NOTHING
       RETURNING id`,
      [location.id, userId, user.id, messageId, stored.relative]
    );
    if (!inserted) {
      // A concurrent delivery won the race; drop our copy
      await removeUpload(stored.relative);
      return;
    }
    enqueueImage(inserted.id);
  } catch (err) {
    if (stored) await removeUpload(stored.relative).catch(() => {});
    console.error(`LINE image intake failed for message ${messageId}: ${err?.message ?? err}`);
    return reply(event, ['บันทึกรูปไม่สำเร็จ กรุณาลองส่งรูปใหม่อีกครั้ง']);
  }
  const interpreting = getInterpreter() ? ' ระบบกำลังแปลผล' : '';
  return reply(event, [`บันทึกรูปที่จุด ${location.location_name} แล้ว${interpreting}`]);
}

async function processEvent(event) {
  if (event?.type !== 'message' || event.source?.type !== 'user' || !event.source.userId) return;
  if (event.message?.type === 'text') return handleText(event, event.source.userId);
  if (event.message?.type === 'image') return handleImage(event, event.source.userId);
}

// Never throws: one bad event must not stop the rest
export async function processEvents(events) {
  for (const event of Array.isArray(events) ? events : []) {
    try {
      await processEvent(event);
    } catch (err) {
      console.error(`LINE event processing failed: ${err?.message ?? err}`);
      await reply(event ?? {}, ['เกิดข้อผิดพลาด กรุณาลองใหม่อีกครั้ง']);
    }
  }
}
