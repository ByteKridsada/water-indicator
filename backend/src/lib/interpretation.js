import fs from 'node:fs/promises';
import { config } from '../config.js';
import { query } from '../db.js';
import { getInterpreter, AiRateLimitError } from './ai/index.js';
import { parseInterpretation } from './ai/result.js';
import { resolveUpload } from './uploads.js';
import { detectImageType } from '../middleware/upload.js';
import { notifySender } from './lineNotify.js';

// In-memory FIFO with a single consumer, so the AI provider sees one request at a time.
// Nothing is lost on restart: rows stay in `images` and the sweep re-enqueues them.
const queue = [];
const queued = new Set();
let consumer = null; // promise of the running consumer loop, or null when idle
let started = false;
let sweepTimer = null;
let startGeneration = 0; // bumped by start and stop so a stale startup chain can be ignored
let rateLimited = false; // set by processImage when it defers because of a 429
let lastCallEnd = 0; // when the previous image finished, so the minimum gap holds even after the queue ran dry
// Unexpected DB/filesystem failures per image. Past the cap the image is marked failed instead of
// being re-sent to the provider on every sweep forever.
const MAX_UNEXPECTED_FAILURES = 3;
const unexpectedFailures = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function saveResult(imageId, interpreter, status, rawResponse, confidence = null) {
  await query(
    `INSERT INTO ai_image_results (image_id, ai_provider, status, raw_response, confidence)
     VALUES ($1, $2, $3, $4, $5)`,
    [imageId, `${interpreter.provider}:${interpreter.model}`, status, JSON.stringify(rawResponse), confidence]
  );
}

async function setStatus(imageId, status) {
  await query('UPDATE images SET status = $2 WHERE id = $1', [imageId, status]);
}

async function fail(imageId, interpreter, raw) {
  await saveResult(imageId, interpreter, 'failed', { model: interpreter.model, ...raw });
  await setStatus(imageId, 'failed');
  await notifySender(imageId, { status: 'failed', reason: raw.error });
  return 'failed';
}

// Runs one image through the AI. Never inserts into indicator_readings.
export async function processImage(imageId) {
  const interpreter = getInterpreter();
  if (!interpreter) return 'skipped';

  const claim = await query(
    `UPDATE images SET status = 'processing' WHERE id = $1 AND status = 'received' RETURNING id, file_path`,
    [imageId]
  );
  if (claim.rows.length === 0) return 'skipped';
  const { file_path: filePath } = claim.rows[0];

  try {
    let buffer;
    try {
      buffer = await fs.readFile(resolveUpload(filePath));
    } catch {
      return await fail(imageId, interpreter, { error: 'file_missing' });
    }

    let text;
    try {
      // Only the bytes and the MIME type leave the server: no user or location data
      ({ text } = await interpreter.interpret({ buffer, mimeType: detectImageType(buffer).mime }));
    } catch (err) {
      if (err instanceof AiRateLimitError) {
        rateLimited = true;
        console.warn(`AI rate limit hit on image ${imageId}, pausing until the next sweep: ${err.message}`);
        await setStatus(imageId, 'received');
        return 'deferred';
      }
      // The client only ever sees the code; the provider's own text stays in raw_response.detail
      return await fail(imageId, interpreter, { error: 'provider_error', detail: err.message });
    }

    const parsed = parseInterpretation(text);
    if (!parsed.ok) return await fail(imageId, interpreter, { error: 'invalid_output', text });
    const { output } = parsed;
    if (output.is_test_strip === false) {
      return await fail(imageId, interpreter, { error: 'not_a_strip', output, text });
    }

    const confidence = Math.round(Math.min(...output.readings.map((r) => r.confidence)) * 1000) / 1000;
    const status = confidence < config.ai.minConfidence ? 'low_confidence' : 'success';
    // text is the provider's answer as received, kept so admins can inspect it later
    await saveResult(imageId, interpreter, status, { model: interpreter.model, output, text }, confidence);
    // The 24 hour retention clock for the file starts now, not when LINE delivered the photo
    await query(
      `UPDATE images SET status = 'processed', expires_at = now() + interval '24 hours' WHERE id = $1`,
      [imageId]
    );
    unexpectedFailures.delete(imageId);
    await notifySender(imageId, { status, readings: output.readings });
    return 'processed';
  } catch (err) {
    // Unexpected DB or filesystem failure: hand the row back so the sweep retries it
    const attempts = (unexpectedFailures.get(imageId) ?? 0) + 1;
    console.error(`Interpretation of image ${imageId} failed unexpectedly (attempt ${attempts}):`, err.message);
    if (attempts >= MAX_UNEXPECTED_FAILURES) {
      unexpectedFailures.delete(imageId);
      await setStatus(imageId, 'failed').catch(() => {});
      await notifySender(imageId, { status: 'failed', reason: 'provider_error' });
      return 'failed';
    }
    unexpectedFailures.set(imageId, attempts);
    await setStatus(imageId, 'received').catch(() => {});
    return 'deferred';
  }
}

async function consume() {
  while (queue.length > 0) {
    const id = queue.shift();
    queued.delete(id);
    rateLimited = false;
    const wait = config.ai.minIntervalMs - (Date.now() - lastCallEnd);
    if (wait > 0) await sleep(wait);
    try {
      if ((await processImage(id)) === 'deferred' && rateLimited) {
        // Stop hammering a limited provider: drop the backlog, the next sweep re-enqueues it
        queue.length = 0;
        queued.clear();
        rateLimited = false;
        return;
      }
    } catch (err) {
      console.error(`Interpretation worker error for image ${id}:`, err.message);
    } finally {
      lastCallEnd = Date.now();
    }
  }
}

// Does nothing unless the worker is started
export function enqueueImage(imageId) {
  if (!started || queued.has(imageId)) return;
  queued.add(imageId);
  queue.push(imageId);
  consumer ??= consume().finally(() => {
    consumer = null;
  });
}

// Resolves when the queue is empty and the consumer is idle (tests)
export async function drainQueue() {
  while (consumer) await consumer;
}

// Rows left in "processing" by a crash go back to "received"
export async function resetStaleProcessing() {
  const r = await query(`UPDATE images SET status = 'received' WHERE status = 'processing'`);
  return r.rowCount ?? r.affectedRows ?? 0;
}

async function sweep() {
  try {
    const r = await query(`SELECT id FROM images WHERE status = 'received' ORDER BY received_at`);
    r.rows.forEach((row) => enqueueImage(row.id));
  } catch (err) {
    console.error('Interpretation sweep failed:', err.message);
  }
}

export function startInterpretationWorker() {
  if (!getInterpreter()) {
    console.log('AI interpretation disabled (AI_PROVIDER=none)');
    return;
  }
  if (sweepTimer) return;
  // Accept enqueues only once the stale reset is done (or failed); earlier ones are dropped and the sweep finds them
  started = false;
  const generation = ++startGeneration;
  resetStaleProcessing()
    .catch((err) => console.error('Resetting stale interpretation rows failed:', err.message))
    .then(() => {
      // A stop (or restart) during the reset must not switch the worker back on
      if (generation === startGeneration) started = true;
    })
    .then(sweep)
    .catch((err) => console.error('Interpretation worker startup failed:', err.message));
  sweepTimer = setInterval(sweep, config.ai.sweepIntervalMs);
  sweepTimer.unref();
  console.log('AI interpretation worker started');
}

// Tests only: stop the sweep timer and refuse new work
export function stopInterpretationWorker() {
  started = false;
  startGeneration++;
  clearInterval(sweepTimer);
  sweepTimer = null;
  queue.length = 0;
  queued.clear();
  unexpectedFailures.clear();
  lastCallEnd = 0;
}
