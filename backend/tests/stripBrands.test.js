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

// ---------- API ----------
const base = `http://127.0.0.1:${server.address().port}`;
const API = '/api/v1/strip-brands';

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

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 1)
]);

async function upload(path, token, buffer, type, filename, method = 'POST') {
  const form = new FormData();
  form.append('image', new Blob([buffer], { type }), filename);
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${token}` },
    body: form
  });
  return { status: res.status, data: await res.json() };
}

const putChart = (id, token, buffer = PNG, filename = 'chart.png', type = 'image/png') =>
  upload(`${API}/${id}/chart`, token, buffer, type, filename, 'PUT');

const createBrand = async (name) => {
  const res = await call(API, { token: adminToken, method: 'POST', body: { name } });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.data;
};

const pathOf = async (id) =>
  (await pglite.query(`SELECT chart_image_path FROM strip_brands WHERE id = $1`, [id])).rows[0]
    .chart_image_path;

const exists = async (relative) => {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  return fs.access(path.resolve('./tmp-test-uploads-brands', relative)).then(
    () => true,
    () => false
  );
};

let adminToken;
let adminId;
let memberToken;
let memberId;
let brandA;

test('setup: admin login and a member', async () => {
  const login = await call('/api/v1/auth/login', {
    method: 'POST',
    body: { email: 'admin@example.org', password: 'admin-password-123' }
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  adminToken = login.data.data.token;
  adminId = login.data.data.user.id;

  const reg = await call('/api/v1/auth/register', {
    method: 'POST',
    body: { email: 'member@example.org', password: 'password-1234', first_name: 'สมชาย', last_name: 'ใจดี' }
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  memberToken = reg.data.data.token;
  memberId = reg.data.data.user.id;
});

test('admin creates, lists, renames a brand', async () => {
  const created = await call(API, {
    token: adminToken,
    method: 'POST',
    body: { name: 'AquaCheck 6-in-1', description: 'แถบ 6 ค่า' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  brandA = created.data.data;
  assert.equal(brandA.chart_image_url, null);
  assert.ok(!('chart_image_path' in brandA));
  assert.ok(!('created_by_user_id' in brandA));

  const list = await call(API, { token: adminToken });
  assert.equal(list.status, 200);
  assert.ok(list.data.data.some((b) => b.id === brandA.id));

  const patched = await call(`${API}/${brandA.id}`, {
    token: adminToken,
    method: 'PATCH',
    body: { name: 'AquaCheck 7-in-1' }
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.data));
  assert.equal(patched.data.data.name, 'AquaCheck 7-in-1');

  const empty = await call(`${API}/${brandA.id}`, { token: adminToken, method: 'PATCH', body: {} });
  assert.equal(empty.status, 400);
});

test('duplicate name ignoring case and spaces -> 409', async () => {
  const dup = await call(API, { token: adminToken, method: 'POST', body: { name: ' aquacheck 7-in-1 ' } });
  assert.equal(dup.status, 409, JSON.stringify(dup.data));
  assert.equal(dup.data.error.message, 'ข้อมูลนี้มีอยู่ในระบบแล้ว');

  const other = await createBrand('Other Brand');
  const rename = await call(`${API}/${other.id}`, {
    token: adminToken,
    method: 'PATCH',
    body: { name: 'AQUACHECK 7-IN-1' }
  });
  assert.equal(rename.status, 409, JSON.stringify(rename.data));
});

test('client cannot set created_by_user_id', async () => {
  const res = await call(API, {
    token: adminToken,
    method: 'POST',
    body: { name: 'Sneaky', created_by_user_id: memberId }
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const row = (
    await pglite.query(`SELECT created_by_user_id FROM strip_brands WHERE id = $1`, [res.data.data.id])
  ).rows[0];
  assert.equal(row.created_by_user_id, adminId);
});

test('chart upload, fetch, replace removes old file', async () => {
  const first = await putChart(brandA.id, adminToken);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.ok(first.data.data.chart_image_url.startsWith(`${API}/${brandA.id}/chart`));
  assert.ok(!('chart_image_path' in first.data.data));

  const res = await fetch(base + first.data.data.chart_image_url, {
    headers: { authorization: `Bearer ${adminToken}` }
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');

  const oldPath = await pathOf(brandA.id);
  assert.ok(await exists(oldPath));

  // updated_at moves on the second upload, so the ?v= cache buster changes
  await new Promise((r) => setTimeout(r, 15));
  const second = await putChart(brandA.id, adminToken);
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.notEqual(second.data.data.chart_image_url, first.data.data.chart_image_url);
  const newPath = await pathOf(brandA.id);
  assert.notEqual(newPath, oldPath);
  assert.equal(await exists(oldPath), false);
  assert.ok(await exists(newPath));
});

test('non-image chart -> 400 and old chart kept', async () => {
  const res = await putChart(brandA.id, adminToken, Buffer.from('not an image at all'), 'chart.jpg', 'image/jpeg');
  assert.equal(res.status, 400, JSON.stringify(res.data));
  const get = await fetch(`${base}${API}/${brandA.id}/chart`, {
    headers: { authorization: `Bearer ${adminToken}` }
  });
  assert.equal(get.status, 200);
});

test('chart of brand without one -> 404', async () => {
  const brand = await createBrand('No Chart Brand');
  const res = await call(`${API}/${brand.id}/chart`, { token: adminToken });
  assert.equal(res.status, 404);
  assert.equal(res.data.error.message, 'ยี่ห้อนี้ยังไม่มีแผ่นเทียบสี');
});

test('delete removes row and file', async () => {
  const brand = await createBrand('To Delete');
  const up = await putChart(brand.id, adminToken);
  assert.equal(up.status, 200, JSON.stringify(up.data));
  const filePath = await pathOf(brand.id);
  assert.ok(await exists(filePath));

  const del = await fetch(`${base}${API}/${brand.id}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${adminToken}` }
  });
  assert.equal(del.status, 204);

  const list = await call(API, { token: adminToken });
  assert.ok(!list.data.data.some((b) => b.id === brand.id));
  assert.equal(await exists(filePath), false);
  assert.equal(await exists(`strip-charts/${brand.id}`), false);

  const again = await call(`${API}/${brand.id}`, { token: adminToken, method: 'DELETE' });
  assert.equal(again.status, 404);
});

test('member gets 403 everywhere', async () => {
  const id = brandA.id;
  const hit = async (path, method, body) => (await call(path, { token: memberToken, method, body })).status;
  assert.equal(await hit(API, 'GET'), 403);
  assert.equal(await hit(API, 'POST', { name: 'X' }), 403);
  assert.equal(await hit(`${API}/${id}`, 'PATCH', { name: 'X' }), 403);
  assert.equal(await hit(`${API}/${id}`, 'DELETE'), 403);
  assert.equal((await putChart(id, memberToken)).status, 403);
  assert.equal(await hit(`${API}/${id}/chart`, 'GET'), 403);
});

test('unknown id -> 404', async () => {
  const id = '00000000-0000-4000-8000-000000000000';
  const patch = await call(`${API}/${id}`, { token: adminToken, method: 'PATCH', body: { name: 'Zed' } });
  assert.equal(patch.status, 404);
  assert.equal(patch.data.error.message, 'ไม่พบยี่ห้อนี้');
  const chart = await call(`${API}/${id}/chart`, { token: adminToken });
  assert.equal(chart.status, 404);
  assert.equal((await putChart(id, adminToken)).status, 404);
});

test('blank description is stored as null', async () => {
  const created = await call(API, {
    token: adminToken,
    method: 'POST',
    body: { name: 'BlankDesc Brand', description: '   ' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.data.description, null);

  const withText = await call(`${API}/${created.data.data.id}`, {
    token: adminToken,
    method: 'PATCH',
    body: { description: 'มีคำอธิบาย' }
  });
  assert.equal(withText.data.data.description, 'มีคำอธิบาย');
  const cleared = await call(`${API}/${created.data.data.id}`, {
    token: adminToken,
    method: 'PATCH',
    body: { description: '' }
  });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.data));
  assert.equal(cleared.data.data.description, null);
});

test('malformed id on PATCH -> 400', async () => {
  const res = await call(`${API}/not-a-uuid`, { token: adminToken, method: 'PATCH', body: { name: 'Zed' } });
  assert.equal(res.status, 400);
});
