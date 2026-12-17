import test from 'node:test';
import assert from 'node:assert/strict';

// env vars must be set before importing any module that reads config — hence the dynamic imports throughout
process.env.JWT_SECRET = 'integration-test-secret';
process.env.ADMIN_EMAIL = 'admin@example.org';
process.env.ADMIN_PASSWORD = 'admin-password-123';
process.env.UPLOAD_DIR = './tmp-test-uploads-brands';
process.env.BCRYPT_ROUNDS = '4';

const { PGlite } = await import('@electric-sql/pglite');
const { setClient } = await import('../src/db.js');

const pglite = new PGlite();
setClient(pglite);

const { runMigrations } = await import('../src/migrate.js');
await runMigrations();

const { createApp } = await import('../src/app.js');
const server = createApp().listen(0);

test.after(async () => {
  server.close();
  await pglite.close();
  const fs = await import('node:fs/promises');
  await fs.rm('./tmp-test-uploads-brands', { recursive: true, force: true });
});

test('migration creates strip_brands and is idempotent', async () => {
  await runMigrations();
  await pglite.query(`INSERT INTO strip_brands (name) VALUES ('Brand')`);
  await assert.rejects(
    pglite.query(`INSERT INTO strip_brands (name) VALUES ('brand')`),
    (err) => err.code === '23505'
  );
});
