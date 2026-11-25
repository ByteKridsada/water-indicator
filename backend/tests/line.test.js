import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

// env vars must be set before importing any module that reads config — hence the dynamic imports throughout
process.env.JWT_SECRET = 'integration-test-secret';
process.env.ADMIN_EMAIL = 'admin@example.org';
process.env.ADMIN_PASSWORD = 'admin-password-123';
process.env.UPLOAD_DIR = './tmp-test-uploads-line';
process.env.BCRYPT_ROUNDS = '4';
process.env.LINE_CHANNEL_SECRET = 'test-line-secret';
process.env.LINE_LOGIN_CHANNEL_ID = 'test-login';
process.env.LIFF_ID = '1234567890-TestLiff';

const { PGlite } = await import('@electric-sql/pglite');
const { setClient } = await import('../src/db.js');

const pglite = new PGlite();
setClient(pglite);

const { runMigrations } = await import('../src/migrate.js');
await runMigrations();

const { createApp } = await import('../src/app.js');
const server = createApp().listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

test.after(async () => {
  server.close();
  await pglite.close();
  const fs = await import('node:fs/promises');
  await fs.rm('./tmp-test-uploads-line', { recursive: true, force: true });
});

// eslint-disable-next-line no-unused-vars
async function call(path, { token, method = 'GET', body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

const line = await import('../src/lib/line.js');
const sign = (body, secret) => crypto.createHmac('sha256', secret).update(body).digest('base64');

test('verifySignature accepts a correct signature of the raw bytes', () => {
  const body = Buffer.from('{"events":[]}');
  assert.equal(line.verifySignature(body, sign(body, 'test-line-secret'), 'test-line-secret'), true);
});

test('verifySignature rejects wrong, missing and empty-secret cases', () => {
  const body = Buffer.from('{"events":[]}');
  assert.equal(line.verifySignature(body, sign(body, 'other'), 'test-line-secret'), false);
  assert.equal(line.verifySignature(body, undefined, 'test-line-secret'), false);
  assert.equal(line.verifySignature(body, sign(body, ''), ''), false);
});

test('verifySignature rejects a body that differs by one whitespace character', () => {
  const body = Buffer.from('{"events":[]}');
  const sig = sign(body, 'test-line-secret');
  assert.equal(line.verifySignature(Buffer.from('{"events": []}'), sig, 'test-line-secret'), false);
});
