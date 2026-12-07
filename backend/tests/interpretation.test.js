import test from 'node:test';
import assert from 'node:assert/strict';

// env vars must be set before importing any module that reads config — hence the dynamic imports
process.env.JWT_SECRET = 'integration-test-secret';
process.env.ADMIN_EMAIL = 'admin@example.org';
process.env.ADMIN_PASSWORD = 'admin-password-123';
process.env.UPLOAD_DIR = './tmp-test-uploads-interp';
process.env.BCRYPT_ROUNDS = '4';
process.env.AI_PROVIDER = 'none'; // isolate from backend/.env
process.env.LINE_CHANNEL_ACCESS_TOKEN = ''; // never call the real LINE API, even if backend/.env has a token

const fs = await import('node:fs/promises');
const path = await import('node:path');
const { PGlite } = await import('@electric-sql/pglite');
const { setClient, query } = await import('../src/db.js');
const pglite = new PGlite();
setClient(pglite);
const { runMigrations } = await import('../src/migrate.js');
await runMigrations();

const { config } = await import('../src/config.js');
const { setInterpreter, AiRateLimitError } = await import('../src/lib/ai/index.js');
const worker = await import('../src/lib/interpretation.js');

test.after(async () => {
  worker.stopInterpretationWorker();
  setInterpreter(null);
  await pglite.close();
  await fs.rm('./tmp-test-uploads-interp', { recursive: true, force: true });
});

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('fake-png-body')
]);

const loc = (await query(
  `INSERT INTO locations (location_name, latitude, longitude) VALUES ('Test pond', 13.7, 100.5) RETURNING id`
)).rows[0];

let seq = 0;
async function makeImage({ withFile = true, status = 'received' } = {}) {
  const rel = `line/test/${++seq}.png`;
  if (withFile) {
    await fs.mkdir(path.dirname(path.resolve(config.uploadDir, rel)), { recursive: true });
    await fs.writeFile(path.resolve(config.uploadDir, rel), PNG_BYTES);
  }
  const r = await query(
    `INSERT INTO images (location_id, line_user_id, file_path, status, expires_at)
     VALUES ($1, 'U-test', $2, $3, now() + interval '24 hours') RETURNING id`,
    [loc.id, rel, status]
  );
  return r.rows[0].id;
}

const strip = (conf = [0.9, 0.8]) => ({
  is_test_strip: true,
  brand_guess: null,
  readings: conf.map((c, i) => ({ parameter: `p${i}`, value: 1, value_text: '1', unit: null, confidence: c })),
  notes: ''
});
const fakeReturning = (obj) => ({
  provider: 'fake',
  model: 'm1',
  interpret: async () => ({ text: typeof obj === 'string' ? obj : JSON.stringify(obj) })
});

async function state(id) {
  const img = (await query('SELECT status FROM images WHERE id=$1', [id])).rows[0].status;
  const results = (await query(
    'SELECT status, raw_response, confidence, ai_provider FROM ai_image_results WHERE image_id=$1',
    [id]
  )).rows;
  return { img, results };
}
const readingCount = async () => Number((await query('SELECT count(*) AS n FROM indicator_readings')).rows[0].n);

test('claim fails -> skipped, nothing changes', async () => {
  setInterpreter(fakeReturning(strip()));
  const id = await makeImage({ status: 'processed' });
  assert.equal(await worker.processImage(id), 'skipped');
  const s = await state(id);
  assert.equal(s.img, 'processed');
  assert.equal(s.results.length, 0);
});

test('no interpreter -> skipped without claiming', async () => {
  setInterpreter(null);
  const id = await makeImage();
  assert.equal(await worker.processImage(id), 'skipped');
  assert.equal((await state(id)).img, 'received');
});

test('file missing -> failed with file_missing', async () => {
  setInterpreter(fakeReturning(strip()));
  const before = await readingCount();
  const id = await makeImage({ withFile: false });
  assert.equal(await worker.processImage(id), 'failed');
  const s = await state(id);
  assert.equal(s.img, 'failed');
  assert.equal(s.results.length, 1);
  assert.equal(s.results[0].status, 'failed');
  assert.equal(s.results[0].raw_response.error, 'file_missing');
  assert.equal(await readingCount(), before);
});

test('rate limited -> failed with reason rate_limited, no retry', async () => {
  let calls = 0;
  setInterpreter({ provider: 'fake', model: 'm1', interpret: async () => { calls++; throw new AiRateLimitError('quota'); } });
  const warn = console.warn;
  console.warn = () => {};
  try {
    const before = await readingCount();
    const id = await makeImage();
    assert.equal(await worker.processImage(id), 'failed');
    const s = await state(id);
    assert.equal(s.img, 'failed');
    assert.equal(s.results.length, 1);
    assert.equal(s.results[0].status, 'failed');
    assert.equal(JSON.parse(JSON.stringify(s.results[0].raw_response)).error, 'rate_limited');
    assert.equal(await worker.processImage(id), 'skipped');
    assert.equal(calls, 1);
    assert.equal(await readingCount(), before);
  } finally {
    console.warn = warn;
  }
});

test('interpreter error -> failed with provider_error code, raw text kept as detail', async () => {
  setInterpreter({ provider: 'fake', model: 'm1', interpret: async () => { throw new Error('boom'); } });
  const before = await readingCount();
  const id = await makeImage();
  assert.equal(await worker.processImage(id), 'failed');
  const s = await state(id);
  assert.equal(s.img, 'failed');
  assert.equal(s.results.length, 1);
  assert.equal(s.results[0].status, 'failed');
  assert.equal(s.results[0].raw_response.error, 'provider_error');
  assert.equal(s.results[0].raw_response.detail, 'boom');
  assert.equal(s.results[0].raw_response.model, 'm1');
  assert.equal(await readingCount(), before);
});

test('invalid output -> failed', async () => {
  setInterpreter(fakeReturning('not json at all'));
  const before = await readingCount();
  const id = await makeImage();
  assert.equal(await worker.processImage(id), 'failed');
  const s = await state(id);
  assert.equal(s.img, 'failed');
  assert.equal(s.results.length, 1);
  assert.equal(s.results[0].status, 'failed');
  assert.equal(s.results[0].raw_response.error, 'invalid_output');
  assert.equal(s.results[0].raw_response.text, 'not json at all');
  assert.equal(await readingCount(), before);
});

test('not a strip -> failed with reason not_a_strip', async () => {
  const out = { ...strip(), is_test_strip: false };
  setInterpreter(fakeReturning(out));
  const before = await readingCount();
  const id = await makeImage();
  assert.equal(await worker.processImage(id), 'failed');
  const s = await state(id);
  assert.equal(s.img, 'failed');
  assert.equal(s.results.length, 1);
  assert.equal(s.results[0].status, 'failed');
  assert.equal(s.results[0].raw_response.error, 'not_a_strip');
  assert.equal(s.results[0].raw_response.output.is_test_strip, false);
  assert.equal(await readingCount(), before);
});

test('low confidence -> processed with low_confidence', async () => {
  setInterpreter(fakeReturning(strip([0.9, 0.1])));
  const before = await readingCount();
  const id = await makeImage();
  assert.equal(await worker.processImage(id), 'processed');
  const s = await state(id);
  assert.equal(s.img, 'processed');
  assert.equal(s.results.length, 1);
  assert.equal(s.results[0].status, 'low_confidence');
  assert.equal(Number(s.results[0].confidence), 0.1);
  assert.equal(s.results[0].raw_response.error, undefined);
  assert.equal(await readingCount(), before);
});

test('valid output -> processed with success', async () => {
  setInterpreter(fakeReturning(strip([0.9, 0.8])));
  const before = await readingCount();
  const id = await makeImage();
  assert.equal(await worker.processImage(id), 'processed');
  const s = await state(id);
  assert.equal(s.img, 'processed');
  assert.equal(s.results.length, 1);
  assert.equal(s.results[0].status, 'success');
  assert.equal(Number(s.results[0].confidence), 0.8);
  assert.equal(s.results[0].ai_provider, 'fake:m1');
  assert.equal(s.results[0].raw_response.model, 'm1');
  assert.equal(s.results[0].raw_response.output.readings.length, 2);
  assert.equal(await readingCount(), before);
});

test('fake receives only image bytes and mime type', async () => {
  let seen;
  setInterpreter({
    provider: 'fake',
    model: 'm1',
    interpret: async (arg) => {
      seen = arg;
      return { text: JSON.stringify(strip()) };
    }
  });
  const id = await makeImage();
  await worker.processImage(id);
  assert.deepEqual(Object.keys(seen).sort(), ['buffer', 'mimeType']);
  assert.equal(seen.mimeType, 'image/png');
  assert.deepEqual(seen.buffer, PNG_BYTES);
});

test('startup resets processing rows', async () => {
  await query(`UPDATE images SET status='received' WHERE status='processing'`);
  const a = await makeImage({ status: 'processing' });
  const b = await makeImage({ status: 'processing' });
  assert.equal(await worker.resetStaleProcessing(), 2);
  assert.equal((await state(a)).img, 'received');
  assert.equal((await state(b)).img, 'received');
});

test('queue processes serially', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  setInterpreter({
    provider: 'fake',
    model: 'm1',
    interpret: async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight--;
      return { text: JSON.stringify(strip()) };
    }
  });
  const saved = { ...config.ai };
  config.ai.minIntervalMs = 5;
  config.ai.sweepIntervalMs = 60_000;
  const log = console.log;
  console.log = () => {};
  try {
    // clear leftovers from earlier tests so only these 3 are pending
    await query(`UPDATE images SET status='failed' WHERE status='received'`);
    const ids = [await makeImage(), await makeImage(), await makeImage()];
    worker.startInterpretationWorker();
    // the startup sweep enqueues the 3 received images (enqueues before it are dropped)
    for (let i = 0; i < 400 && (await state(ids[2])).img !== 'processed'; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    await worker.drainQueue();
    for (const id of ids) assert.equal((await state(id)).img, 'processed');
    assert.equal(maxInFlight, 1);
  } finally {
    console.log = log;
    worker.stopInterpretationWorker();
    Object.assign(config.ai, saved);
  }
});

test('a failure in the queue does not stop the others and nothing is retried by the sweep', async () => {
  let calls = 0;
  setInterpreter({
    provider: 'fake',
    model: 'm1',
    interpret: async () => {
      calls++;
      throw new AiRateLimitError('quota');
    }
  });
  const saved = { ...config.ai };
  config.ai.minIntervalMs = 1;
  config.ai.sweepIntervalMs = 60_000;
  const log = console.log;
  const warn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try {
    await query(`UPDATE images SET status='failed' WHERE status='received'`);
    const ids = [await makeImage(), await makeImage(), await makeImage()];
    worker.startInterpretationWorker();
    for (let i = 0; i < 200 && calls < 3; i++) await new Promise((r) => setTimeout(r, 5));
    await worker.drainQueue();
    assert.equal(calls, 3);
    for (const id of ids) assert.equal((await state(id)).img, 'failed');
    // failed rows are not picked up again by the sweep
    worker.stopInterpretationWorker();
    worker.startInterpretationWorker();
    await new Promise((r) => setTimeout(r, 50));
    await worker.drainQueue();
    assert.equal(calls, 3);
  } finally {
    console.log = log;
    console.warn = warn;
    worker.stopInterpretationWorker();
    Object.assign(config.ai, saved);
  }
});

test('enqueue before startup reset finishes is dropped', async () => {
  let calls = 0;
  setInterpreter({
    provider: 'fake',
    model: 'm1',
    interpret: async () => {
      calls++;
      return { text: JSON.stringify(strip()) };
    }
  });
  const saved = { ...config.ai };
  config.ai.minIntervalMs = 1;
  config.ai.sweepIntervalMs = 60_000;
  const log = console.log;
  console.log = () => {};
  try {
    await query(`UPDATE images SET status='failed' WHERE status IN ('received','processing')`);
    const id = await makeImage();
    worker.startInterpretationWorker();
    worker.enqueueImage(id); // reset has not resolved yet
    await worker.drainQueue();
    assert.equal(calls, 0);
    assert.equal((await state(id)).img, 'received');
    // the startup sweep then picks it up
    for (let i = 0; i < 200 && (await state(id)).img !== 'processed'; i++) {
      await worker.drainQueue();
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.equal((await state(id)).img, 'processed');
    assert.equal(calls, 1);
  } finally {
    console.log = log;
    worker.stopInterpretationWorker();
    Object.assign(config.ai, saved);
  }
});

test('startup reset failure still starts the worker', async () => {
  setInterpreter(fakeReturning(strip()));
  const saved = { ...config.ai };
  config.ai.minIntervalMs = 1;
  config.ai.sweepIntervalMs = 60_000;
  const log = console.log;
  const error = console.error;
  const errors = [];
  console.log = () => {};
  console.error = (...args) => errors.push(args.join(' '));
  const realQuery = pglite.query.bind(pglite);
  let failed = false;
  pglite.query = (sql, params) => {
    if (!failed && /SET status = 'received' WHERE status = 'processing'/.test(sql)) {
      failed = true;
      return Promise.reject(new Error('transient db error'));
    }
    return realQuery(sql, params);
  };
  try {
    await query(`UPDATE images SET status='failed' WHERE status IN ('received','processing')`);
    const id = await makeImage();
    worker.startInterpretationWorker();
    for (let i = 0; i < 400 && (await state(id)).img !== 'processed'; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    await worker.drainQueue();
    assert.equal(failed, true);
    assert.equal((await state(id)).img, 'processed');
    assert.equal(errors.length, 1);
    assert.match(errors[0], /transient db error/);
  } finally {
    pglite.query = realQuery;
    console.log = log;
    console.error = error;
    worker.stopInterpretationWorker();
    Object.assign(config.ai, saved);
  }
});

test('an unexpected failure ends in failed immediately', async () => {
  const err = console.error;
  console.error = () => {};
  // a provider whose metadata blows up after the call, so the failure happens outside the provider try block
  setInterpreter({
    get provider() {
      throw new Error('db down');
    },
    model: 'm1',
    interpret: async () => ({ text: JSON.stringify(strip()) })
  });
  try {
    const id = await makeImage();
    assert.equal(await worker.processImage(id), 'failed');
    assert.equal((await state(id)).img, 'failed');
  } finally {
    console.error = err;
  }
});

test('minimum interval holds between images enqueued after the queue went idle', async () => {
  const starts = [];
  setInterpreter({
    provider: 'fake',
    model: 'm1',
    interpret: async () => {
      starts.push(Date.now());
      return { text: JSON.stringify(strip()) };
    }
  });
  const saved = { ...config.ai };
  config.ai.minIntervalMs = 150;
  config.ai.sweepIntervalMs = 60_000;
  const log = console.log;
  console.log = () => {};
  try {
    await query(`UPDATE images SET status='failed' WHERE status='received'`);
    const a = await makeImage();
    const b = await makeImage();
    await query(`UPDATE images SET status='failed' WHERE id IN ($1,$2)`, [a, b]);
    worker.startInterpretationWorker();
    await new Promise((r) => setTimeout(r, 80)); // let the startup reset finish
    await query(`UPDATE images SET status='received' WHERE id=$1`, [a]);
    worker.enqueueImage(a);
    await worker.drainQueue();
    await query(`UPDATE images SET status='received' WHERE id=$1`, [b]);
    worker.enqueueImage(b);
    await worker.drainQueue();
    assert.equal(starts.length, 2);
    assert.ok(starts[1] - starts[0] >= 140, `gap was ${starts[1] - starts[0]} ms`);
  } finally {
    console.log = log;
    worker.stopInterpretationWorker();
    Object.assign(config.ai, saved);
  }
});

test('success starts the 24 hour retention clock', async () => {
  setInterpreter(fakeReturning(strip()));
  const id = await makeImage();
  await query(`UPDATE images SET expires_at = now() - interval '1 hour' WHERE id=$1`, [id]);
  assert.equal(await worker.processImage(id), 'processed');
  const r = (await query(
    `SELECT extract(epoch FROM (expires_at - now())) AS secs FROM images WHERE id=$1`, [id]
  )).rows[0];
  assert.ok(r.secs > 23.9 * 3600 && r.secs <= 24 * 3600, `secs ${r.secs}`);
});

test('retention deletes only expired processed photos and keeps their results', async () => {
  const { deleteExpiredImages } = await import('../src/lib/retention.js');
  const expire = (id) => query(`UPDATE images SET expires_at = now() - interval '1 minute' WHERE id=$1`, [id]);
  const abs = async (id) => path.resolve(config.uploadDir, (await query('SELECT file_path FROM images WHERE id=$1', [id])).rows[0].file_path);
  const exists = (p) => fs.access(p).then(() => true, () => false);

  setInterpreter(fakeReturning(strip()));
  const done = await makeImage();           // processed and expired -> deleted
  await worker.processImage(done);
  await expire(done);
  const fresh = await makeImage();          // processed, not expired -> kept
  await worker.processImage(fresh);
  const pending = await makeImage();        // received but expired -> kept (never interpreted)
  await expire(pending);
  const failed = await makeImage({ status: 'failed' }); // failed and expired -> kept for retry
  await expire(failed);
  const gone = await makeImage({ withFile: false });    // processed, file already missing -> still marked deleted
  await query(`UPDATE images SET status='processed', expires_at = now() - interval '1 minute' WHERE id=$1`, [gone]);

  const doneFile = await abs(done);
  const keptFiles = [await abs(fresh), await abs(pending), await abs(failed)];
  assert.equal(await deleteExpiredImages(), 2);

  const row = (await query('SELECT status, file_path, deleted_at FROM images WHERE id=$1', [done])).rows[0];
  assert.equal(row.status, 'deleted');
  assert.equal(row.file_path, null);
  assert.ok(row.deleted_at);
  assert.equal(await exists(doneFile), false);
  assert.equal((await state(done)).results.length, 1); // the AI result stays
  assert.equal((await state(gone)).img, 'deleted');
  assert.equal((await state(fresh)).img, 'processed');
  assert.equal((await state(pending)).img, 'received');
  assert.equal((await state(failed)).img, 'failed');
  for (const p of keptFiles) assert.equal(await exists(p), true);
  assert.equal(await deleteExpiredImages(), 0); // nothing left to do
});

test('retention skips an image it cannot delete and carries on', async () => {
  const { deleteExpiredImages } = await import('../src/lib/retention.js');
  const err = console.error;
  console.error = () => {};
  try {
    const bad = await makeImage();
    const good = await makeImage();
    await query(`UPDATE images SET status='processed', expires_at = now() - interval '2 minutes' WHERE id=$1`, [bad]);
    await query(`UPDATE images SET status='processed', expires_at = now() - interval '1 minute' WHERE id=$1`, [good]);
    // a path outside UPLOAD_DIR makes removeUpload throw, standing in for any delete failure
    await query(`UPDATE images SET file_path = '../outside.png' WHERE id=$1`, [bad]);
    assert.equal(await deleteExpiredImages(), 1);
    assert.equal((await state(bad)).img, 'processed');
    assert.equal((await state(good)).img, 'deleted');
  } finally {
    console.error = err;
  }
});

test('retention removes empty day and owner folders but keeps the top folder and non-empty ones', async () => {
  const { deleteExpiredImages } = await import('../src/lib/retention.js');
  const exists = (p) => fs.access(p).then(() => true, () => false);
  const top = path.resolve(config.uploadDir, 'prune-test');
  const mk = async (rel) => {
    const abs = path.resolve(top, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, PNG_BYTES);
    const r = await query(
      `INSERT INTO images (location_id, line_user_id, file_path, status, expires_at)
       VALUES ($1, 'U-test', $2, 'processed', now() - interval '1 minute') RETURNING id`,
      [loc.id, path.join('prune-test', rel)]
    );
    return r.rows[0].id;
  };
  await mk('u1/2026-01-01/a.png'); // alone in its day and owner folder
  await mk('u2/2026-01-01/b.png'); // shares the owner folder with a surviving day
  await fs.mkdir(path.resolve(top, 'u2/2026-01-02'), { recursive: true });
  await fs.writeFile(path.resolve(top, 'u2/2026-01-02/keep.png'), PNG_BYTES);
  await deleteExpiredImages();
  assert.equal(await exists(path.resolve(top, 'u1')), false);
  assert.equal(await exists(path.resolve(top, 'u2/2026-01-01')), false);
  assert.equal(await exists(path.resolve(top, 'u2/2026-01-02/keep.png')), true);
  assert.equal(await exists(top), true);
});
