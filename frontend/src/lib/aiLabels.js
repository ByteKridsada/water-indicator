// Thai labels shared by the photo table and the result dialog
const FAILURE_REASONS = {
  not_a_strip: 'ไม่พบแถบวัดในรูป',
  file_missing: 'ไม่พบไฟล์รูป',
  invalid_output: 'AI ตอบกลับในรูปแบบที่อ่านไม่ได้',
  provider_error: 'AI ตอบไม่สำเร็จหรือใช้เวลานานเกินไป ลองแปลผลใหม่อีกครั้ง',
  rate_limited: 'AI ถูกจำกัดการใช้งานชั่วคราว รอสักครู่แล้วสั่งแปลผลใหม่',
};

export function failureText(reason) {
  return FAILURE_REASONS[reason] ?? 'เกิดข้อผิดพลาดระหว่างแปลผล';
}

// one-line version for the table, where long sentences would wrap on narrow screens
export function failureShort(reason) {
  if (reason === 'provider_error') return 'AI ตอบไม่สำเร็จ';
  if (reason === 'rate_limited') return 'AI ถูกจำกัดชั่วคราว';
  return failureText(reason);
}

export const SOURCE_TEXT = { line: 'ส่งผ่าน LINE', web: 'อัปโหลดบนเว็บ' };
