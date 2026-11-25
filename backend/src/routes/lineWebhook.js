import { Router } from 'express';
import express from 'express';
import { config } from '../config.js';
import { verifySignature } from '../lib/line.js';
import { processEvents } from '../lib/lineBot.js';

const router = Router();
const inFlight = new Set();

// Tests only: wait for background event processing to finish
export async function flushWebhookWork() {
  while (inFlight.size) await Promise.allSettled([...inFlight]);
}

// Raw bytes (not parsed JSON) so the signature is computed over exactly what LINE sent
router.post('/', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
  const raw = req.body;
  if (!verifySignature(raw, req.get('x-line-signature'), config.line.channelSecret)) {
    return res.status(401).json({ error: { code: 'INVALID_SIGNATURE', message: 'ลายเซ็นไม่ถูกต้อง' } });
  }
  let payload;
  try {
    payload = JSON.parse(raw.toString('utf8'));
  } catch {
    return res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'รูปแบบข้อมูลไม่ถูกต้อง' } });
  }
  // Answer first; LINE only needs a fast 200, the work happens in the background
  res.sendStatus(200);
  const work = processEvents(payload?.events).finally(() => inFlight.delete(work));
  inFlight.add(work);
});

export default router;
