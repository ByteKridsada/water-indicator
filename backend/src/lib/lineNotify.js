import { one } from '../db.js';
import { pushMessage } from './line.js';

const FAILURE_TEXT = {
  not_a_strip: (loc) => `ไม่พบแถบวัดในรูปที่ส่งมาจุด ${loc} กรุณาถ่ายให้เห็นแถบทดสอบชัดเจนแล้วส่งใหม่`,
  file_missing: (loc) => `ไม่พบไฟล์รูปที่ส่งมาจุด ${loc} กรุณาส่งรูปใหม่อีกครั้ง`
};
// The system never retries on its own: an admin re-requests, or the sender sends a new photo
const GENERIC_FAILURE = (loc) =>
  `แปลผลรูปที่จุด ${loc} ไม่สำเร็จ ระบบจะไม่ลองใหม่เอง กรุณาแจ้งผู้ดูแลระบบให้สั่งแปลผลใหม่ หรือส่งรูปใหม่อีกครั้ง`;

function readingLine(r) {
  return `• ${r.parameter}: ${r.value_text}${r.unit ? ` ${r.unit}` : ''}`;
}

// outcome: { status: 'success' | 'low_confidence', readings } or { status: 'failed', reason }
export function buildMessage(locationName, outcome) {
  if (outcome.status === 'failed') {
    return (FAILURE_TEXT[outcome.reason] ?? GENERIC_FAILURE)(locationName);
  }
  const head =
    outcome.status === 'low_confidence'
      ? `แปลผลรูปที่จุด ${locationName} แล้ว อ่านได้ ${outcome.readings.length} ค่า แต่ความมั่นใจต่ำ ควรตรวจเทียบกับรูปที่หน้าเว็บ`
      : `แปลผลรูปที่จุด ${locationName} เสร็จแล้ว อ่านได้ ${outcome.readings.length} ค่า`;
  return [head, ...outcome.readings.map(readingLine), 'ค่าจาก AI เป็นค่าประมาณ'].join('\n');
}

// Tells the person who sent the photo how the interpretation ended. Never throws: a LINE
// problem must not change the stored result or stall the AI queue.
export async function notifySender(imageId, outcome) {
  try {
    const row = await one(
      `SELECT i.line_user_id, l.location_name
         FROM images i JOIN locations l ON l.id = i.location_id
        WHERE i.id = $1`,
      [imageId]
    );
    if (!row?.line_user_id) return;
    await pushMessage(row.line_user_id, [buildMessage(row.location_name, outcome)]);
  } catch (err) {
    console.error(`LINE notification for image ${imageId} failed: ${err?.message ?? err}`);
  }
}
