import crypto from 'node:crypto';
import { config } from '../config.js';
import { AppError } from './errors.js';

const TOKEN_INVALID_MSG = 'ยืนยันตัวตนกับ LINE ไม่สำเร็จ กรุณาเปิดหน้านี้ใหม่จากแชต LINE';
const LINE_FAILED_MSG = 'เชื่อมต่อ LINE ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง';

// Without a timeout a stalled LINE call would hang for minutes and delay every later webhook event
const LINE_API_TIMEOUT_MS = 10_000;
const LINE_UNAVAILABLE_MSG = 'เชื่อมต่อ LINE ไม่ได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง';

// Tests inject fakes here so no real HTTP call to LINE is made
let override = null;
export function setLineApi(fake) {
  override = fake;
}

export function liffUrl() {
  return `https://liff.line.me/${config.line.liffId}`;
}

// HMAC-SHA256 of the raw request bytes, compared in constant time
export function verifySignature(rawBody, signature, secret) {
  if (!secret || !signature || !Buffer.isBuffer(rawBody)) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const given = Buffer.from(signature, 'base64');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// The ID token is verified by LINE itself; `sub` is read only from LINE's answer
export async function verifyIdToken(idToken) {
  if (override) return override.verifyIdToken(idToken);
  if (!config.line.loginChannelId) {
    throw new AppError(503, 'LINE_NOT_CONFIGURED', 'ระบบยังไม่ได้ตั้งค่าการเชื่อมต่อ LINE');
  }
  if (typeof idToken !== 'string' || !idToken) {
    throw new AppError(401, 'LINE_TOKEN_INVALID', TOKEN_INVALID_MSG);
  }
  let res;
  try {
    res = await fetch('https://api.line.me/oauth2/v2.1/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id_token: idToken, client_id: config.line.loginChannelId }),
      signal: AbortSignal.timeout(LINE_API_TIMEOUT_MS)
    });
  } catch (err) {
    // Network failure or timeout is an outage, not an invalid token
    console.error(`LINE token verification request failed: ${err?.name ?? 'Error'}`);
    throw new AppError(502, 'LINE_API_ERROR', LINE_UNAVAILABLE_MSG);
  }
  if (!res.ok) {
    // Only a LINE 4xx answer (other than rate limiting) means the token itself is bad
    if (res.status >= 400 && res.status < 500 && res.status !== 429) {
      throw new AppError(401, 'LINE_TOKEN_INVALID', TOKEN_INVALID_MSG);
    }
    console.error(`LINE token verification failed with status ${res.status}`);
    throw new AppError(502, 'LINE_API_ERROR', LINE_UNAVAILABLE_MSG);
  }
  const data = await res.json().catch(() => null);
  if (!data || typeof data.sub !== 'string' || !data.sub) {
    throw new AppError(401, 'LINE_TOKEN_INVALID', TOKEN_INVALID_MSG);
  }
  return { sub: data.sub, name: typeof data.name === 'string' ? data.name : null };
}

// Reply to a webhook event with up to 5 text messages
export async function replyMessage(replyToken, texts) {
  if (override) return override.replyMessage(replyToken, texts);
  const res = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.line.channelAccessToken}`
    },
    body: JSON.stringify({
      replyToken,
      messages: texts.slice(0, 5).map((text) => ({ type: 'text', text }))
    }),
    signal: AbortSignal.timeout(LINE_API_TIMEOUT_MS)
  });
  if (!res.ok) {
    console.error(`LINE reply failed with status ${res.status}`);
    throw new AppError(502, 'LINE_API_ERROR', LINE_FAILED_MSG);
  }
}

// Push text messages to a user outside a webhook event, e.g. when AI interpretation finishes.
// Unlike replies, pushes count against the channel's monthly message quota.
export async function pushMessage(lineUserId, texts) {
  if (override) return override.pushMessage(lineUserId, texts);
  if (!config.line.channelAccessToken) return;
  const res = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.line.channelAccessToken}`
    },
    body: JSON.stringify({
      to: lineUserId,
      messages: texts.slice(0, 5).map((text) => ({ type: 'text', text }))
    }),
    signal: AbortSignal.timeout(LINE_API_TIMEOUT_MS)
  });
  if (!res.ok) {
    console.error(`LINE push failed with status ${res.status}`);
    throw new AppError(502, 'LINE_API_ERROR', LINE_FAILED_MSG);
  }
}

// Download a message's content (an image) from LINE, refusing anything over the upload limit
export async function downloadContent(messageId) {
  if (override) return override.downloadContent(messageId);
  const res = await fetch(
    `https://api-data.line.me/v2/bot/message/${encodeURIComponent(messageId)}/content`,
    {
      headers: { authorization: `Bearer ${config.line.channelAccessToken}` },
      signal: AbortSignal.timeout(LINE_API_TIMEOUT_MS)
    }
  );
  if (!res.ok) {
    console.error(`LINE content download failed with status ${res.status}`);
    throw new AppError(502, 'LINE_API_ERROR', LINE_FAILED_MSG);
  }
  const tooBig = () => new AppError(413, 'PAYLOAD_TOO_LARGE', 'ไฟล์รูปภาพมีขนาดใหญ่เกินกำหนด');
  const declared = Number(res.headers.get('content-length'));
  if (declared > config.maxUploadBytes) throw tooBig();
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > config.maxUploadBytes) throw tooBig();
  return buf;
}
