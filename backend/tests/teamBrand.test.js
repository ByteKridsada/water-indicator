import test from 'node:test';
import assert from 'node:assert/strict';

// env vars must be set before importing any module that reads config — hence the dynamic imports throughout
process.env.JWT_SECRET = 'integration-test-secret';
process.env.ADMIN_EMAIL = 'admin@example.org';
process.env.ADMIN_PASSWORD = 'admin-password-123';
process.env.UPLOAD_DIR = './tmp-test-uploads-team-brand';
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
  await fs.rm('./tmp-test-uploads-team-brand', { recursive: true, force: true });
});

const base = `http://127.0.0.1:${server.address().port}`;
const BRANDS = '/api/v1/strip-brands';
const TEAMS = '/api/v1/teams';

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

const createBrand = async (name) => {
  const res = await call(BRANDS, { token: adminToken, method: 'POST', body: { name } });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.data;
};
const createTeam = async (team_name) => {
  const res = await call(TEAMS, { token: adminToken, method: 'POST', body: { team_name } });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.data;
};
const teamRow = async (id) =>
  (await call(TEAMS, { token: adminToken })).data.data.find((t) => t.id === id);
const setDefault = (id, token = adminToken) =>
  call(`${BRANDS}/${id}/default`, { token, method: 'PUT' });
const chooseBrand = (teamId, strip_brand_id, token = adminToken) =>
  call(`${TEAMS}/${teamId}`, { token, method: 'PATCH', body: { strip_brand_id } });

let adminToken;
let memberToken;
let brandA;
let brandB;
let team;

test('setup: admin, member, two brands, one team', async () => {
  const login = await call('/api/v1/auth/login', {
    method: 'POST',
    body: { email: 'admin@example.org', password: 'admin-password-123' }
  });
  adminToken = login.data.data.token;
  const reg = await call('/api/v1/auth/register', {
    method: 'POST',
    body: { email: 'member@example.org', password: 'password-1234', first_name: 'สมชาย', last_name: 'ใจดี' }
  });
  memberToken = reg.data.data.token;
  brandA = await createBrand('Brand A');
  brandB = await createBrand('Brand B');
  team = await createTeam('ทีมทดสอบ');
});

test('with no default and no choice, a team has no effective brand', async () => {
  assert.equal(brandA.is_default, false);
  const row = await teamRow(team.id);
  assert.equal(row.strip_brand_id, null);
  assert.equal(row.effective_strip_brand_id, null);
});

test('admin sets the default; exactly one brand is default; setting another moves it', async () => {
  const first = await setDefault(brandA.id);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.data.is_default, true);

  const second = await setDefault(brandB.id);
  assert.equal(second.status, 200);

  const list = (await call(BRANDS, { token: adminToken })).data.data;
  assert.deepEqual(
    list.filter((b) => b.is_default).map((b) => b.id),
    [brandB.id]
  );
});

test('setting default on an unknown brand -> 404 and the old default stays', async () => {
  const res = await setDefault('00000000-0000-4000-8000-000000000000');
  assert.equal(res.status, 404);
  const list = (await call(BRANDS, { token: adminToken })).data.data;
  assert.equal(list.find((b) => b.id === brandB.id).is_default, true);
});

test('member cannot set the default -> 403', async () => {
  assert.equal((await setDefault(brandA.id, memberToken)).status, 403);
});

test('client cannot set is_default through PATCH', async () => {
  const res = await call(`${BRANDS}/${brandA.id}`, {
    token: adminToken,
    method: 'PATCH',
    body: { name: 'Brand A', is_default: true }
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.data.is_default, false);
});

test('a team without a choice uses the default', async () => {
  const row = await teamRow(team.id);
  assert.equal(row.strip_brand_id, null);
  assert.equal(row.effective_strip_brand_id, brandB.id);
});

test('admin picks a brand for the team; it overrides the default', async () => {
  const res = await chooseBrand(team.id, brandA.id);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.data.strip_brand_id, brandA.id);
  const row = await teamRow(team.id);
  assert.equal(row.strip_brand_id, brandA.id);
  assert.equal(row.effective_strip_brand_id, brandA.id);
});

test('renaming a team alone keeps its brand; picking a brand alone keeps its name', async () => {
  const renamed = await call(`${TEAMS}/${team.id}`, {
    token: adminToken,
    method: 'PATCH',
    body: { team_name: 'ทีมทดสอบ 2' }
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.data.strip_brand_id, brandA.id);
  const picked = await chooseBrand(team.id, brandA.id);
  assert.equal(picked.data.data.team_name, 'ทีมทดสอบ 2');
});

test('PATCH team with no fields -> 400; unknown brand -> 404; malformed id -> 400', async () => {
  const empty = await call(`${TEAMS}/${team.id}`, { token: adminToken, method: 'PATCH', body: {} });
  assert.equal(empty.status, 400);
  const unknown = await chooseBrand(team.id, '00000000-0000-4000-8000-000000000000');
  assert.equal(unknown.status, 404);
  const bad = await chooseBrand(team.id, 'not-a-uuid');
  assert.equal(bad.status, 400);
  assert.equal((await teamRow(team.id)).strip_brand_id, brandA.id);
});

test('member cannot pick a team brand -> 403', async () => {
  assert.equal((await chooseBrand(team.id, brandB.id, memberToken)).status, 403);
});

test('picking null clears the choice and the team falls back to the default', async () => {
  const res = await chooseBrand(team.id, null);
  assert.equal(res.status, 200);
  const row = await teamRow(team.id);
  assert.equal(row.strip_brand_id, null);
  assert.equal(row.effective_strip_brand_id, brandB.id);
});

test('the default brand cannot be deleted -> 409', async () => {
  const res = await call(`${BRANDS}/${brandB.id}`, { token: adminToken, method: 'DELETE' });
  assert.equal(res.status, 409);
  assert.match(res.data.error.message, /default/);
});

test('deleting a brand a team chose sends the team back to the default', async () => {
  await chooseBrand(team.id, brandA.id);
  const res = await call(`${BRANDS}/${brandA.id}`, { token: adminToken, method: 'DELETE' });
  assert.equal(res.status, 204);
  const row = await teamRow(team.id);
  assert.equal(row.strip_brand_id, null);
  assert.equal(row.effective_strip_brand_id, brandB.id);
});

test('once the default moves, the old default can be deleted', async () => {
  const other = await createBrand('Brand C');
  await setDefault(other.id);
  const res = await call(`${BRANDS}/${brandB.id}`, { token: adminToken, method: 'DELETE' });
  assert.equal(res.status, 204);
});
