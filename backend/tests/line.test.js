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

// ---------- account linking ----------
const { AppError } = await import('../src/lib/errors.js');
line.setLineApi({
  verifyIdToken: async (t) => {
    if (t === 'bad') throw new AppError(401, 'LINE_TOKEN_INVALID', 'x');
    return { sub: t.replace('token-', ''), name: null };
  }
});

async function lcall(path, { idToken, method = 'GET', body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(idToken ? { 'x-line-id-token': idToken } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

const PASSWORD = 'password-1234';
const mkUser = async (email) => {
  const res = await call('/api/v1/auth/register', {
    method: 'POST',
    body: { email, password: PASSWORD, first_name: 'สุชาดา', last_name: 'อินทร' }
  });
  assert.equal(res.status, 201);
  return { token: res.data.data.token, id: res.data.data.user.id, email };
};
const loginAdmin = async () =>
  (await call('/api/v1/auth/login', {
    method: 'POST',
    body: { email: 'admin@example.org', password: 'admin-password-123' }
  })).data.data.token;
const link = (idToken, email, password = PASSWORD) =>
  lcall('/api/v1/line/link', { idToken, method: 'POST', body: { email, password } });

test('line status: needs a valid ID token, reports unlinked', async () => {
  assert.equal((await lcall('/api/v1/line/status')).status, 401);
  const bad = await lcall('/api/v1/line/status', { idToken: 'bad' });
  assert.equal(bad.status, 401);
  assert.equal(bad.data.error.code, 'LINE_TOKEN_INVALID');
  const ok = await lcall('/api/v1/line/status', { idToken: 'token-S0' });
  assert.deepEqual(ok.data.data, { linked: false });
});

test('line link: success, status, idempotent, wrong password, inactive', async () => {
  const u = await mkUser('link1@example.org');
  const wrong = await link('token-L1', u.email, 'wrong-password-1');
  assert.equal(wrong.status, 401);
  assert.equal(wrong.data.error.code, 'INVALID_CREDENTIALS');
  assert.deepEqual((await lcall('/api/v1/line/status', { idToken: 'token-L1' })).data.data, { linked: false });

  const ok = await link('token-L1', u.email);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data.data, { linked: true });
  const st = (await lcall('/api/v1/line/status', { idToken: 'token-L1' })).data.data;
  assert.equal(st.linked, true);
  assert.equal(st.user.email, u.email);
  assert.equal(st.user.team, null);
  assert.equal(st.location, null);
  assert.ok(!JSON.stringify(st).includes('L1'));

  assert.equal((await link('token-L1', u.email)).status, 200);

  const admin = await loginAdmin();
  const off = await call(`/api/v1/users/${u.id}`, { token: admin, method: 'PATCH', body: { is_active: false } });
  assert.equal(off.status, 200);
  const inactive = await lcall('/api/v1/line/status', { idToken: 'token-L1' });
  assert.equal(inactive.status, 403);
  assert.equal(inactive.data.error.code, 'ACCOUNT_DISABLED');
  const u2 = await mkUser('link-inactive@example.org');
  await call(`/api/v1/users/${u2.id}`, { token: admin, method: 'PATCH', body: { is_active: false } });
  assert.equal((await link('token-L9', u2.email)).status, 403);
});

test('line link: conflicts leave the existing binding untouched', async () => {
  const a = await mkUser('conflict-a@example.org');
  const b = await mkUser('conflict-b@example.org');
  assert.equal((await link('token-C1', a.email)).status, 200);

  const taken = await link('token-C1', b.email);
  assert.equal(taken.status, 409);
  assert.equal(taken.data.error.code, 'LINE_ALREADY_LINKED');
  assert.equal((await call('/api/v1/auth/me', { token: a.token })).data.data.line_linked, true);
  assert.equal((await call('/api/v1/auth/me', { token: b.token })).data.data.line_linked, false);

  const other = await link('token-C2', a.email);
  assert.equal(other.status, 409);
  assert.equal(other.data.error.code, 'USER_ALREADY_LINKED');
  assert.equal((await lcall('/api/v1/line/status', { idToken: 'token-C1' })).data.data.linked, true);
});

test('line_linked appears on /auth/me and /users, raw ids never do', async () => {
  const u = await mkUser('flags@example.org');
  await link('token-F1', u.email);
  const me = await call('/api/v1/auth/me', { token: u.token });
  assert.equal(me.data.data.line_linked, true);
  const admin = await loginAdmin();
  const list = await call('/api/v1/users?limit=100', { token: admin });
  assert.equal(list.data.data.find((x) => x.id === u.id).line_linked, true);
  for (const res of [me, list]) {
    const text = JSON.stringify(res.data);
    assert.ok(!text.includes('line_user_id') && !text.includes('line_location_id') && !text.includes('F1'));
  }
  const login = await call('/api/v1/auth/login', { method: 'POST', body: { email: u.email, password: PASSWORD } });
  assert.equal(login.data.data.user.line_linked, true);
});

test('unlinking: self, admin, member forbidden, unknown id', async () => {
  const u = await mkUser('unlink@example.org');
  const v = await mkUser('unlink2@example.org');
  await link('token-U1', u.email);
  await link('token-U2', v.email);

  const own = await call('/api/v1/auth/me/line', { token: u.token, method: 'DELETE' });
  assert.equal(own.status, 200);
  assert.equal(own.data.data.line_linked, false);
  assert.equal((await lcall('/api/v1/line/status', { idToken: 'token-U1' })).data.data.linked, false);

  assert.equal((await call(`/api/v1/users/${v.id}/line`, { token: u.token, method: 'DELETE' })).status, 403);
  const admin = await loginAdmin();
  const res = await call(`/api/v1/users/${v.id}/line`, { token: admin, method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.equal(res.data.data.line_linked, false);
  const missing = await call('/api/v1/users/00000000-0000-0000-0000-000000000000/line', {
    token: admin,
    method: 'DELETE'
  });
  assert.equal(missing.status, 404);
});

// ---------- location selection ----------
test('line locations: team scoping, q filter, selection and authorization', async () => {
  const admin = await loginAdmin();
  const mkTeam = async (name) =>
    (await call('/api/v1/teams', { token: admin, method: 'POST', body: { team_name: name } })).data.data.id;
  const mkLoc = async (team_id, location_name) => {
    const res = await call('/api/v1/locations', {
      token: admin,
      method: 'POST',
      body: { team_id, location_name, latitude: 18.8, longitude: 99.0 }
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    return res.data.data.id;
  };
  const teamA = await mkTeam('ทีม LIFF A');
  const teamB = await mkTeam('ทีม LIFF B');
  const a1 = await mkLoc(teamA, 'LQ ท่าน้ำ 100%');
  await mkLoc(teamA, 'LQ สะพาน');
  const b1 = await mkLoc(teamB, 'LQ ฝาย');

  const member = await mkUser('liff-member@example.org');
  await call(`/api/v1/users/${member.id}`, { token: admin, method: 'PATCH', body: { team_id: teamA } });
  const noTeam = await mkUser('liff-noteam@example.org');
  await link('token-LM', member.email);
  await link('token-LN', noTeam.email);

  const list = await lcall('/api/v1/line/locations', { idToken: 'token-LM' });
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.data.map((l) => l.location_name), ['LQ สะพาน', 'LQ ท่าน้ำ 100%'].sort());
  assert.deepEqual(Object.keys(list.data.data[0]).sort(), ['id', 'location_name']);
  assert.equal(list.data.current_location_id, null);

  const q = await lcall('/api/v1/line/locations?q=' + encodeURIComponent('สะพาน'), { idToken: 'token-LM' });
  assert.deepEqual(q.data.data.map((l) => l.location_name), ['LQ สะพาน']);
  // literal % is not a wildcard
  const pct = await lcall('/api/v1/line/locations?q=' + encodeURIComponent('%'), { idToken: 'token-LM' });
  assert.deepEqual(pct.data.data.map((l) => l.id), [a1]);
  const wild = await lcall('/api/v1/line/locations?q=' + encodeURIComponent('_'), { idToken: 'token-LM' });
  assert.deepEqual(wild.data.data, []);

  assert.deepEqual((await lcall('/api/v1/line/locations', { idToken: 'token-LN' })).data.data, []);

  // admin sees every team's locations
  const adminUser = await call('/api/v1/auth/me', { token: admin });
  await link('token-LA', adminUser.data.data.email, 'admin-password-123');
  const all = await lcall('/api/v1/line/locations?q=LQ', { idToken: 'token-LA' });
  assert.equal(all.data.data.length, 3);

  // selection
  const put = (idToken, location_id) =>
    lcall('/api/v1/line/location', { idToken, method: 'PUT', body: { location_id } });
  const ok = await put('token-LM', a1);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data.data, { id: a1, location_name: 'LQ ท่าน้ำ 100%' });
  assert.equal((await lcall('/api/v1/line/status', { idToken: 'token-LM' })).data.data.location.id, a1);
  assert.equal((await lcall('/api/v1/line/locations', { idToken: 'token-LM' })).data.current_location_id, a1);

  const other = await put('token-LM', b1);
  assert.equal(other.status, 403);
  assert.equal((await lcall('/api/v1/line/status', { idToken: 'token-LM' })).data.data.location.id, a1);
  assert.equal((await put('token-LN', a1)).status, 403);
  assert.equal((await put('token-LM', '00000000-0000-0000-0000-000000000000')).status, 404);
  assert.equal((await put('token-LM', 'not-a-uuid')).status, 400);
  assert.equal((await put('token-LA', b1)).status, 200);

  assert.equal((await lcall('/api/v1/line/locations', { idToken: 'token-NOPE' })).data.error.code, 'LINE_NOT_LINKED');
  assert.equal((await put('token-NOPE', a1)).status, 403);
});
