import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

// env vars must be set before importing any module that reads config — hence the dynamic imports throughout
process.env.JWT_SECRET = 'integration-test-secret';
process.env.ADMIN_EMAIL = 'admin@example.org';
process.env.ADMIN_PASSWORD = 'admin-password-123';
process.env.UPLOAD_DIR = './tmp-test-uploads-line';
process.env.BCRYPT_ROUNDS = '4';
process.env.AI_PROVIDER = 'none'; // isolate from backend/.env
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
const { dayFolder } = await import('../src/lib/uploads.js');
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

// ---------- webhook and bot ----------
const fsp = await import('node:fs/promises');
const nodePath = await import('node:path');
const { flushWebhookWork } = await import('../src/routes/lineWebhook.js');
const { one, many } = await import('../src/db.js');
const { config } = await import('../src/config.js');

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 1)
]);
const UUID_PNG = /^[0-9a-f-]{36}\.png$/;

// Fakes record every reply and download; tests override `content` to simulate failures
const bot = { replies: [], pushes: [], downloads: [], content: async () => PNG_BYTES };
const botApi = {
  verifyIdToken: async (t) => {
    if (t === 'bad') throw new AppError(401, 'LINE_TOKEN_INVALID', 'x');
    return { sub: t.replace('token-', ''), name: null };
  },
  replyMessage: async (replyToken, texts) => {
    bot.replies.push({ replyToken, texts });
  },
  pushMessage: async (to, texts) => {
    bot.pushes.push({ to, texts });
  },
  downloadContent: async (id) => {
    bot.downloads.push(id);
    return bot.content(id);
  }
};
// Installed in a before-hook so earlier tests keep their own fake
test.before(() => line.setLineApi(botApi));
function resetBot() {
  bot.replies = [];
  bot.pushes = [];
  bot.downloads = [];
  bot.content = async () => PNG_BYTES;
}

async function postWebhook(raw, signature = sign(raw, 'test-line-secret')) {
  const res = await fetch(base + '/webhook/line', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(signature ? { 'x-line-signature': signature } : {}) },
    body: raw
  });
  await flushWebhookWork();
  return res;
}

let eventSeq = 0;
const imageEvent = (lineUserId, messageId = `m-${++eventSeq}`, extra = {}) => ({
  type: 'message',
  replyToken: `rt-${messageId}`,
  source: { type: 'user', userId: lineUserId },
  message: { type: 'image', id: messageId },
  ...extra
});
const textEvent = (lineUserId, text) => ({
  type: 'message',
  replyToken: `rt-t-${++eventSeq}`,
  source: { type: 'user', userId: lineUserId },
  message: { type: 'text', id: `t-${eventSeq}`, text }
});
// Reusable: posts a correctly signed webhook with the given events
const postEvents = (events) => postWebhook(JSON.stringify({ destination: 'U0', events }));
// Reusable: sends one signed image event from a LINE user and returns the stored images row (or null)
async function postImageEvent(lineUserId, messageId = `m-${++eventSeq}`) {
  const res = await postEvents([imageEvent(lineUserId, messageId)]);
  return { res, messageId, row: await one(`SELECT * FROM images WHERE line_message_id = $1`, [messageId]) };
}

// Reusable: a team + location + member linked to LINE; select = false leaves no location chosen
let cachedAdmin = null; // admin login is rate limited, so log in once
async function setupLinked(tag, { team = true, select = true } = {}) {
  const admin = (cachedAdmin ??= await loginAdmin());
  let teamId = null;
  let locationId = null;
  const locationName = `จุด Bot ${tag}`;
  if (team) {
    teamId = (await call('/api/v1/teams', { token: admin, method: 'POST', body: { team_name: `ทีม Bot ${tag}` } })).data.data.id;
    const loc = await call('/api/v1/locations', {
      token: admin,
      method: 'POST',
      body: { team_id: teamId, location_name: locationName, latitude: 18.8, longitude: 99.0 }
    });
    locationId = loc.data.data.id;
  }
  const user = await mkUser(`bot-${tag}@example.org`);
  if (team) await call(`/api/v1/users/${user.id}`, { token: admin, method: 'PATCH', body: { team_id: teamId } });
  const lineUserId = `U-${tag}`;
  assert.equal((await link(`token-${lineUserId}`, user.email)).status, 200);
  if (select && team) {
    const put = await lcall('/api/v1/line/location', {
      idToken: `token-${lineUserId}`,
      method: 'PUT',
      body: { location_id: locationId }
    });
    assert.equal(put.status, 200);
  }
  return { admin, user, teamId, locationId, locationName, lineUserId };
}
const imageRows = () => many(`SELECT * FROM images`);
// Names of the photo files of a location that still exist on disk (found through the images rows)
const filesIn = async (locationId) => {
  const names = [];
  for (const { file_path: filePath } of await many(`SELECT file_path FROM images WHERE location_id = $1 AND file_path IS NOT NULL`, [locationId])) {
    try {
      await fsp.access(nodePath.join(config.uploadDir, filePath));
      names.push(nodePath.basename(filePath));
    } catch {
      // already gone
    }
  }
  return names;
};
const allReplyText = () => bot.replies.map((r) => r.texts.join('\n')).join('\n');
const silenceErrors = (t) => t.mock.method(console, 'error', () => {});

test('webhook: missing or wrong signature -> 401, nothing happens', async () => {
  resetBot();
  const raw = JSON.stringify({ events: [imageEvent('U-nobody')] });
  assert.equal((await postWebhook(raw, null)).status, 401);
  assert.equal((await postWebhook(raw, sign(raw, 'wrong-secret'))).status, 401);
  assert.equal(bot.replies.length, 0);
  assert.equal(bot.downloads.length, 0);
  assert.equal((await imageRows()).length, 0);
});

test('webhook: re-serialised body with the original signature -> 401', async () => {
  resetBot();
  const original = JSON.stringify({ events: [imageEvent('U-nobody')] });
  const sig = sign(original, 'test-line-secret');
  const reserialised = JSON.stringify(JSON.parse(original), null, 2);
  assert.equal((await postWebhook(reserialised, sig)).status, 401);
  assert.equal(bot.replies.length, 0);
});

test('webhook: malformed JSON with a valid signature -> 400', async () => {
  const raw = '{not json';
  assert.equal((await postWebhook(raw)).status, 400);
});

test('bot: unlinked sender gets link instructions, no download, no row', async () => {
  resetBot();
  const { res } = await postImageEvent('U-unlinked');
  assert.equal(res.status, 200);
  const text = allReplyText();
  assert.ok(text.includes('ยังไม่ได้ผูกบัญชี'));
  assert.ok(text.includes(line.liffUrl()));
  assert.ok(text.includes('แล้วส่งรูปใหม่อีกครั้ง'));
  assert.equal(bot.downloads.length, 0);
  assert.equal((await imageRows()).length, 0);
});

test('bot: linked member without a team is told to contact the admin', async () => {
  resetBot();
  const s = await setupLinked('noteam', { team: false });
  const { row } = await postImageEvent(s.lineUserId);
  const text = allReplyText();
  assert.ok(text.includes('ยังไม่ถูกกำหนดทีม') && text.includes('ติดต่อผู้ดูแลระบบ'));
  assert.equal(row, null);
  assert.equal(bot.downloads.length, 0);
});

test('bot: no selected location -> asked to choose one', async () => {
  resetBot();
  const s = await setupLinked('noloc', { select: false });
  const { row } = await postImageEvent(s.lineUserId);
  const text = allReplyText();
  assert.ok(text.includes('ยังไม่ได้เลือกจุดตรวจวัด') && text.includes(line.liffUrl()));
  assert.equal(row, null);
  assert.equal(bot.downloads.length, 0);
});

test('bot: happy path stores the file and the row', async () => {
  resetBot();
  const s = await setupLinked('happy');
  const { res, row, messageId } = await postImageEvent(s.lineUserId);
  assert.equal(res.status, 200);
  assert.ok(row);
  assert.equal(row.location_id, s.locationId);
  assert.equal(row.user_id, s.user.id);
  assert.equal(row.line_user_id, s.lineUserId);
  assert.equal(row.line_message_id, messageId);
  assert.equal(row.status, 'received');
  const hours = (new Date(row.expires_at) - new Date(row.received_at)) / 3600000;
  assert.ok(hours > 23.9 && hours < 24.1, `hours=${hours}`);
  const files = await filesIn(s.locationId);
  assert.equal(files.length, 1);
  assert.match(files[0], UUID_PNG);
  // TOR 1.3.2: line-images/<member id>/<Thai date>/<uuid>.png
  assert.equal(row.file_path, nodePath.join('line-images', s.user.id, dayFolder(new Date(row.received_at)), files[0]));
  assert.ok(allReplyText().includes(`บันทึกรูปที่จุด ${s.locationName} แล้ว`));
});

test('bot: the same event delivered twice -> one row, one file', async () => {
  resetBot();
  const s = await setupLinked('dupe');
  const first = await postImageEvent(s.lineUserId, 'dupe-msg');
  const second = await postImageEvent(s.lineUserId, 'dupe-msg');
  assert.equal(first.res.status, 200);
  assert.equal(second.res.status, 200);
  assert.equal((await many(`SELECT id FROM images WHERE line_message_id = 'dupe-msg'`)).length, 1);
  assert.equal((await filesIn(s.locationId)).length, 1);
  assert.equal(bot.downloads.length, 1);
});

test('bot: concurrent duplicate deliveries leave one row and one file', async () => {
  resetBot();
  const s = await setupLinked('race');
  const ev = imageEvent(s.lineUserId, 'race-msg');
  await Promise.all([postEvents([ev]), postEvents([ev])]);
  assert.equal((await many(`SELECT id FROM images WHERE line_message_id = 'race-msg'`)).length, 1);
  assert.equal((await filesIn(s.locationId)).length, 1);
});

test('bot: rights are re-checked on every photo', async () => {
  resetBot();
  const s = await setupLinked('rights');
  const other = await setupLinked('rights-other');
  // team changed so the remembered location is no longer theirs
  await call(`/api/v1/users/${s.user.id}`, { token: s.admin, method: 'PATCH', body: { team_id: other.teamId } });
  let r = await postImageEvent(s.lineUserId);
  assert.equal(r.row, null);
  assert.ok(allReplyText().includes('ยังไม่ได้เลือกจุดตรวจวัด'));

  // restore, then deactivate
  await call(`/api/v1/users/${s.user.id}`, { token: s.admin, method: 'PATCH', body: { team_id: s.teamId } });
  assert.ok((await postImageEvent(s.lineUserId)).row);
  resetBot();
  await call(`/api/v1/users/${s.user.id}`, { token: s.admin, method: 'PATCH', body: { is_active: false } });
  r = await postImageEvent(s.lineUserId);
  assert.equal(r.row, null);
  assert.ok(allReplyText().includes('บัญชีถูกระงับ'));
  assert.equal(bot.downloads.length, 0);
});

test('bot: bad content stores nothing and the webhook still answers 200', async (t) => {
  silenceErrors(t);
  resetBot();
  const s = await setupLinked('badcontent');

  bot.content = async () => Buffer.from('this is plain text, definitely not an image');
  let r = await postImageEvent(s.lineUserId);
  assert.equal(r.res.status, 200);
  assert.equal(r.row, null);
  assert.ok(allReplyText().includes('บันทึกรูปไม่สำเร็จ'));

  resetBot();
  bot.content = async () => {
    throw new Error('download failed');
  };
  r = await postImageEvent(s.lineUserId);
  assert.equal(r.res.status, 200);
  assert.equal(r.row, null);
  assert.ok(allReplyText().includes('บันทึกรูปไม่สำเร็จ'));

  resetBot();
  bot.content = async () => Buffer.concat([PNG_BYTES, Buffer.alloc(config.maxUploadBytes)]);
  r = await postImageEvent(s.lineUserId);
  assert.equal(r.row, null);
  assert.ok(allReplyText().includes('บันทึกรูปไม่สำเร็จ'));

  assert.deepEqual(await filesIn(s.locationId), []);
});

test('bot: a failing reply call does not break processing', async (t) => {
  silenceErrors(t);
  resetBot();
  const s = await setupLinked('replyfail');
  const prev = bot.replies;
  line.setLineApi({
    ...botApi,
    replyMessage: async () => {
      throw new Error('reply down');
    },
  });
  const { res, row } = await postImageEvent(s.lineUserId);
  assert.equal(res.status, 200);
  assert.ok(row);
  assert.equal(prev.length, 0);
  line.setLineApi(botApi);
});

test('bot: text messages and non-user sources', async () => {
  resetBot();
  const s = await setupLinked('text');
  await postEvents([textEvent(s.lineUserId, ' เปลี่ยนจุด ')]);
  assert.ok(allReplyText().includes('เลือกจุดตรวจวัดที่นี่') && allReplyText().includes(line.liffUrl()));

  resetBot();
  await postEvents([textEvent(s.lineUserId, 'สวัสดี')]);
  assert.ok(allReplyText().includes('ส่งรูปได้เลย') && allReplyText().includes(s.locationName));

  resetBot();
  await postEvents([textEvent('U-stranger', 'สวัสดี')]);
  assert.ok(allReplyText().includes(line.liffUrl()));

  resetBot();
  const before = (await imageRows()).length;
  await postEvents([
    { ...imageEvent(s.lineUserId, 'group-msg'), source: { type: 'group', groupId: 'G1', userId: s.lineUserId } }
  ]);
  assert.equal(bot.replies.length, 0);
  assert.equal(bot.downloads.length, 0);
  assert.equal((await imageRows()).length, before);
});

// ---- Task 6: image list and file routes ----
test('image list: newest first, uploaded_by, paging, no line_user_id, authz', async () => {
  const s = await setupLinked('imglist');
  const a = (await postImageEvent(s.lineUserId)).row;
  const b = (await postImageEvent(s.lineUserId)).row;
  const c = (await postImageEvent(s.lineUserId)).row;
  // force a deterministic order and a deleted row
  await one(`UPDATE images SET received_at = now() - interval '3 hours' WHERE id = $1 RETURNING id`, [a.id]);
  await one(`UPDATE images SET received_at = now() - interval '1 hours' WHERE id = $1 RETURNING id`, [b.id]);
  await one(`UPDATE images SET status = 'deleted', file_path = NULL, received_at = now() - interval '4 hours' WHERE id = $1 RETURNING id`, [c.id]);
  // an image with no user attached
  await one(`UPDATE images SET user_id = NULL, received_at = now() - interval '2 hours' WHERE id = $1 RETURNING id`, [a.id]);

  const member = (await call('/api/v1/auth/login', { method: 'POST', body: { email: s.user.email, password: PASSWORD } })).data.data.token;
  const res = await call(`/api/v1/locations/${s.locationId}/images`, { token: member });
  assert.equal(res.status, 200);
  // the deleted photo stays in the list (its AI results are still worth seeing), without a file
  assert.deepEqual(res.data.data.map((i) => i.id), [b.id, a.id, c.id]);
  assert.equal(res.data.data[2].status, 'deleted');
  assert.equal(res.data.data[2].file_url, null);
  assert.deepEqual(res.data.data[0].uploaded_by, { first_name: 'สุชาดา', last_name: 'อินทร' });
  assert.equal(res.data.data[1].uploaded_by, null);
  assert.equal(res.data.data[0].file_url, `/api/v1/images/${b.id}/file`);
  assert.deepEqual(res.data.meta, { page: 1, limit: 20, total: 3, ai_enabled: false });
  assert.ok(!JSON.stringify(res.data).includes('line_user_id'));
  assert.ok(!JSON.stringify(res.data).includes(s.lineUserId));

  const page2 = await call(`/api/v1/locations/${s.locationId}/images?page=2&limit=1`, { token: member });
  assert.deepEqual(page2.data.data.map((i) => i.id), [a.id]);

  const outsider = await mkUser('img-outsider@example.org');
  assert.equal((await call(`/api/v1/locations/${s.locationId}/images`, { token: outsider.token })).status, 403);
  assert.equal((await call(`/api/v1/locations/${s.locationId}/images`, { token: s.admin })).status, 200);
  assert.equal((await call(`/api/v1/locations/${crypto.randomUUID()}/images`, { token: s.admin })).status, 404);
  assert.equal((await call(`/api/v1/locations/${s.locationId}/images`)).status, 401);
});

test('image file: bytes for editor, 403 outsider, 410 gone, 404, 401', async () => {
  const s = await setupLinked('imgfile');
  const { row } = await postImageEvent(s.lineUserId);
  const member = (await call('/api/v1/auth/login', { method: 'POST', body: { email: s.user.email, password: PASSWORD } })).data.data.token;
  const get = (id, token) =>
    fetch(`${base}/api/v1/images/${id}/file`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

  const ok = await get(row.id, member);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('content-type'), /^image\/png/);
  assert.deepEqual(Buffer.from(await ok.arrayBuffer()), PNG_BYTES);
  assert.equal((await get(row.id, s.admin)).status, 200);

  const outsider = await mkUser('img-outsider2@example.org');
  assert.equal((await get(row.id, outsider.token)).status, 403);
  assert.equal((await get(row.id)).status, 401);
  assert.equal((await get(crypto.randomUUID(), member)).status, 404);

  await one(`UPDATE images SET file_path = NULL, status = 'deleted' WHERE id = $1 RETURNING id`, [row.id]);
  const gone = await get(row.id, member);
  assert.equal(gone.status, 410);
  const body = await gone.json();
  assert.equal(body.error.code, 'GONE');
  assert.equal(body.error.message, 'รูปนี้ถูกลบตามนโยบายเก็บรักษาแล้ว');
});

test('deleting a location removes its LINE photo directory', async () => {
  resetBot();
  const s = await setupLinked('delloc');
  const r = await postImageEvent(s.lineUserId);
  assert.ok(r.row);
  assert.equal((await filesIn(s.locationId)).length, 1);
  const photoPath = nodePath.join(config.uploadDir, (await many(`SELECT file_path FROM images WHERE location_id = $1`, [s.locationId]))[0].file_path);
  await fsp.access(photoPath);
  const del = await call(`/api/v1/locations/${s.locationId}`, { token: s.admin, method: 'DELETE' });
  assert.equal(del.status, 204);
  await assert.rejects(fsp.access(photoPath));
  assert.equal((await imageRows()).filter((i) => i.location_id === s.locationId).length, 0);
});

test('verifyIdToken: LINE 4xx is an invalid token, outages are 502 LINE_API_ERROR', async (t) => {
  silenceErrors(t);
  const realFetch = globalThis.fetch;
  const prevLoginChannel = config.line.loginChannelId;
  config.line.loginChannelId = 'test-login-channel';
  line.setLineApi(null);
  t.after(() => {
    globalThis.fetch = realFetch;
    config.line.loginChannelId = prevLoginChannel;
    line.setLineApi(botApi);
  });
  const fails = async (stub, status, code) => {
    globalThis.fetch = stub;
    await assert.rejects(line.verifyIdToken('some-token'), (e) => e.status === status && e.code === code);
  };
  await fails(async () => new Response('{}', { status: 500 }), 502, 'LINE_API_ERROR');
  await fails(async () => new Response('{}', { status: 400 }), 401, 'LINE_TOKEN_INVALID');
  await fails(async () => { throw new DOMException('timed out', 'TimeoutError'); }, 502, 'LINE_API_ERROR');
  await fails(async () => { throw new TypeError('fetch failed'); }, 502, 'LINE_API_ERROR');
});

// ---------- AI interpretation: reply text, list result, retry ----------
const { setInterpreter } = await import('../src/lib/ai/index.js');
const interpretation = await import('../src/lib/interpretation.js');
const loginMember = async (s) =>
  (await call('/api/v1/auth/login', { method: 'POST', body: { email: s.user.email, password: PASSWORD } })).data.data.token;
const fakeStrip = (obj) => ({
  provider: 'fake',
  model: 'fake-1',
  interpret: async () => ({ text: JSON.stringify(obj) })
});

test('bot: stored photo reply mentions interpretation only when AI is on', async (t) => {
  t.after(() => setInterpreter(null));
  resetBot();
  const s = await setupLinked('interp-reply');
  setInterpreter(fakeStrip({ is_test_strip: false, brand_guess: null, readings: [], notes: '' }));
  await postImageEvent(s.lineUserId);
  assert.equal(bot.replies.at(-1).texts[0], `บันทึกรูปที่จุด ${s.locationName} แล้ว ระบบกำลังแปลผล`);
  setInterpreter(null);
  await postImageEvent(s.lineUserId);
  assert.equal(bot.replies.at(-1).texts[0], `บันทึกรูปที่จุด ${s.locationName} แล้ว`);
});

test('image list: ai_result null before interpretation, filled after', async (t) => {
  t.after(() => setInterpreter(null));
  const s = await setupLinked('interp-list');
  const { row } = await postImageEvent(s.lineUserId);
  const member = await loginMember(s);
  const list = () => call(`/api/v1/locations/${s.locationId}/images`, { token: member });
  assert.equal((await list()).data.data[0].ai_result, null);

  setInterpreter(
    fakeStrip({
      is_test_strip: true,
      brand_guess: 'AcmeStrip',
      readings: [{ parameter: 'pH', value: 7.2, value_text: '7.2', unit: null, confidence: 0.9 }],
      notes: ''
    })
  );
  assert.equal(await interpretation.processImage(row.id), 'processed');
  const item = (await list()).data.data[0];
  assert.equal(item.status, 'processed');
  assert.equal(item.ai_result.status, 'success');
  assert.equal(typeof item.ai_result.confidence, 'number');
  assert.equal(item.ai_result.reason, null);
  assert.equal(item.ai_result.brand_guess, 'AcmeStrip');
  assert.equal(item.ai_result.readings[0].parameter, 'pH');
  assert.ok(item.ai_result.created_at);
  assert.ok(!('raw_response' in item));
  assert.ok(!('raw_response' in item.ai_result));
});

test('image list: failed result exposes reason, not raw text', async (t) => {
  t.after(() => setInterpreter(null));
  const s = await setupLinked('interp-fail');
  const { row } = await postImageEvent(s.lineUserId);
  setInterpreter(fakeStrip({ is_test_strip: false, brand_guess: null, readings: [], notes: 'SECRET-NOTE' }));
  assert.equal(await interpretation.processImage(row.id), 'failed');
  const member = await loginMember(s);
  const item = (await call(`/api/v1/locations/${s.locationId}/images`, { token: member })).data.data[0];
  assert.equal(item.status, 'failed');
  assert.equal(item.ai_result.status, 'failed');
  assert.equal(item.ai_result.reason, 'not_a_strip');
  assert.deepEqual(item.ai_result.readings, []);
  assert.equal(item.ai_result.brand_guess, null);
  assert.ok(!JSON.stringify(item).includes('SECRET-NOTE'));
  assert.ok(!('raw_response' in item.ai_result));
});

test('image list: provider text never reaches the client; meta says whether AI is on', async (t) => {
  t.after(() => setInterpreter(null));
  const s = await setupLinked('interp-sanitize');
  const { row } = await postImageEvent(s.lineUserId);
  await one(`UPDATE images SET status = 'failed' WHERE id = $1 RETURNING id`, [row.id]);
  await one(
    `INSERT INTO ai_image_results (image_id, ai_provider, status, raw_response) VALUES ($1, 'fake:m', 'failed', $2) RETURNING id`,
    [row.id, JSON.stringify({ error: 'Gemini request failed: key=SECRET-KEY' })]
  );
  const member = await loginMember(s);
  const list = (await call(`/api/v1/locations/${s.locationId}/images`, { token: member })).data;
  assert.equal(list.data[0].ai_result.reason, 'provider_error');
  assert.ok(!JSON.stringify(list).includes('SECRET-KEY'));
  assert.equal(list.meta.ai_enabled, false);
  setInterpreter(fakeStrip({ is_test_strip: true, brand_guess: null, readings: [], notes: '' }));
  const on = (await call(`/api/v1/locations/${s.locationId}/images`, { token: member })).data;
  assert.equal(on.meta.ai_enabled, true);
});

test('retry: failed -> received, 409 for processed, 410 when file gone, 403 outsider, 404 unknown', async () => {
  const s = await setupLinked('interp-retry');
  const member = await loginMember(s);
  const retry = (id, token = member) => call(`/api/v1/images/${id}/retry`, { token, method: 'POST' });
  const mk = async (status) => {
    const { row } = await postImageEvent(s.lineUserId);
    await one(`UPDATE images SET status = $2 WHERE id = $1 RETURNING id`, [row.id, status]);
    return row.id;
  };

  const failedId = await mk('failed');
  const outsider = await mkUser('retry-outsider@example.org');
  assert.equal((await retry(failedId, outsider.token)).status, 403);
  assert.equal((await retry(failedId)).status, 403); // a team member is refused too
  assert.equal((await one(`SELECT status FROM images WHERE id = $1`, [failedId])).status, 'failed');
  assert.equal((await call(`/api/v1/images/${failedId}/retry`, { method: 'POST' })).status, 401);

  const ok = await retry(failedId, s.admin);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data.data, { id: failedId, status: 'received' });
  assert.equal((await one(`SELECT status FROM images WHERE id = $1`, [failedId])).status, 'received');

  const again = await retry(failedId, s.admin);
  assert.equal(again.status, 409);
  assert.equal(again.data.error.code, 'NOT_RETRYABLE');
  assert.equal(again.data.error.message, 'รูปนี้ไม่อยู่ในสถานะที่แปลผลใหม่ได้');
  assert.equal((await retry(await mk('processed'), s.admin)).status, 409);

  const goneId = await mk('failed');
  await one(`UPDATE images SET file_path = NULL WHERE id = $1 RETURNING id`, [goneId]);
  const gone = await retry(goneId, s.admin);
  assert.equal(gone.status, 410);
  assert.equal(gone.data.error.code, 'GONE');

  assert.equal((await retry(crypto.randomUUID(), s.admin)).status, 404);
  assert.equal((await retry(failedId, s.admin)).status, 409);
});

test('admin deletes a photo: file removed, row and AI results kept; others are refused', async () => {
  const s = await setupLinked('admin-del');
  const member = await loginMember(s);
  const { row } = await postImageEvent(s.lineUserId);
  await one(
    `INSERT INTO ai_image_results (image_id, ai_provider, status, raw_response) VALUES ($1, 'fake:m', 'success', $2) RETURNING id`,
    [row.id, JSON.stringify({ output: { readings: [] } })]
  );
  const del = (id, token) => call(`/api/v1/images/${id}`, { token, method: 'DELETE' });
  const filePath = (await import("node:path")).resolve(process.env.UPLOAD_DIR, (await one(`SELECT file_path FROM images WHERE id = $1`, [row.id])).file_path);

  assert.equal((await del(row.id)).status, 401);
  assert.equal((await del(row.id, member)).status, 403); // members cannot delete, even in their own team
  assert.equal((await del(crypto.randomUUID(), s.admin)).status, 404);

  await one(`UPDATE images SET status = 'processing' WHERE id = $1 RETURNING id`, [row.id]);
  assert.equal((await del(row.id, s.admin)).status, 409);
  await one(`UPDATE images SET status = 'processed' WHERE id = $1 RETURNING id`, [row.id]);

  const res = await del(row.id, s.admin);
  assert.equal(res.status, 200);
  assert.equal(res.data.data.status, 'deleted');
  const after = await one(`SELECT status, file_path, deleted_at FROM images WHERE id = $1`, [row.id]);
  assert.equal(after.status, 'deleted');
  assert.equal(after.file_path, null);
  assert.ok(after.deleted_at);
  await assert.rejects(fsp.access(filePath));
  assert.equal((await one(`SELECT count(*)::int AS n FROM ai_image_results WHERE image_id = $1`, [row.id])).n, 1);
  assert.equal((await del(row.id, s.admin)).status, 410);

  const list = (await call(`/api/v1/locations/${s.locationId}/images`, { token: member })).data.data;
  assert.equal(list.find((i) => i.id === row.id).ai_result.status, 'success');
});

test('dayFolder uses Thai time, so late-evening UTC lands on the next day', async () => {
  assert.equal(dayFolder(new Date('2026-12-06T16:59:00Z')), '2026-12-06'); // 23:59 in Bangkok
  assert.equal(dayFolder(new Date('2026-12-06T17:00:00Z')), '2026-12-07'); // 00:00 in Bangkok
});

test('photos of different members and days go to separate folders', async () => {
  resetBot();
  const a = await setupLinked('folders-a');
  const b = await setupLinked('folders-b');
  const pa = await postImageEvent(a.lineUserId);
  const pb = await postImageEvent(b.lineUserId);
  const dirA = nodePath.dirname(pa.row.file_path);
  const dirB = nodePath.dirname(pb.row.file_path);
  assert.notEqual(dirA, dirB);
  assert.ok(dirA.startsWith(nodePath.join('line-images', a.user.id) + nodePath.sep));
  assert.ok(dirB.startsWith(nodePath.join('line-images', b.user.id) + nodePath.sep));
});

test('LINE push tells the sender how interpretation ended', async (t) => {
  t.after(() => setInterpreter(null));
  resetBot();
  const s = await setupLinked('interp-push');
  const strip = (conf) => ({
    is_test_strip: true,
    brand_guess: null,
    readings: [
      { parameter: 'pH', value: 8.4, value_text: '8.4', unit: null, confidence: conf },
      { parameter: 'Nitrate', value: 10, value_text: '10', unit: 'mg/L', confidence: conf }
    ],
    notes: ''
  });

  setInterpreter(fakeStrip(strip(0.9)));
  const ok = (await postImageEvent(s.lineUserId)).row;
  assert.equal(await interpretation.processImage(ok.id), 'processed');
  assert.equal(bot.pushes.length, 1);
  assert.equal(bot.pushes[0].to, s.lineUserId);
  const text = bot.pushes[0].texts[0];
  assert.ok(text.includes(s.locationName) && text.includes('อ่านได้ 2 ค่า'));
  assert.ok(text.includes('• pH: 8.4') && text.includes('• Nitrate: 10 mg/L'));

  setInterpreter(fakeStrip(strip(0.2)));
  const low = (await postImageEvent(s.lineUserId)).row;
  await interpretation.processImage(low.id);
  assert.ok(bot.pushes[1].texts[0].includes('ความมั่นใจต่ำ'));

  setInterpreter(fakeStrip({ is_test_strip: false, brand_guess: null, readings: [], notes: '' }));
  const bad = (await postImageEvent(s.lineUserId)).row;
  assert.equal(await interpretation.processImage(bad.id), 'failed');
  assert.ok(bot.pushes[2].texts[0].includes('ไม่พบแถบวัด'));

  setInterpreter({ provider: 'fake', model: 'm', interpret: async () => { throw new Error('boom SECRET'); } });
  const err = (await postImageEvent(s.lineUserId)).row;
  await interpretation.processImage(err.id);
  assert.ok(bot.pushes[3].texts[0].includes('ไม่สำเร็จ'));
  assert.ok(!bot.pushes.some((p) => p.texts.join('').includes('SECRET'))); // provider text never reaches LINE
});

test('a failing LINE push does not change the stored result', async (t) => {
  t.after(() => {
    setInterpreter(null);
    line.setLineApi(botApi);
  });
  resetBot();
  const s = await setupLinked('interp-push-fail');
  const logged = console.error;
  console.error = () => {};
  line.setLineApi({ ...botApi, pushMessage: async () => { throw new Error('LINE down'); } });
  setInterpreter(fakeStrip({ is_test_strip: true, brand_guess: null, readings: [{ parameter: 'pH', value: 7, value_text: '7', unit: null, confidence: 0.9 }], notes: '' }));
  const { row } = await postImageEvent(s.lineUserId);
  try {
    assert.equal(await interpretation.processImage(row.id), 'processed');
  } finally {
    console.error = logged;
  }
  assert.equal((await one(`SELECT status FROM images WHERE id = $1`, [row.id])).status, 'processed');
});

test('admin uploads a photo for interpretation without LINE', async (t) => {
  t.after(() => setInterpreter(null));
  resetBot();
  const s = await setupLinked('web-upload');
  const member = await loginMember(s);
  const url = `/api/v1/locations/${s.locationId}/images`;
  const upload = (token, bytes = PNG_BYTES, name = 'strip.png') => {
    const form = new FormData();
    form.append('image', new Blob([bytes], { type: 'image/png' }), name);
    return fetch(`${base}${url}`, { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: form });
  };

  setInterpreter(null);
  assert.equal((await upload(s.admin)).status, 409); // no AI configured: nothing would process it
  setInterpreter(fakeStrip({ is_test_strip: true, brand_guess: null, readings: [{ parameter: 'pH', value: 7, value_text: '7', unit: null, confidence: 0.9 }], notes: '' }));

  assert.equal((await upload(null)).status, 401);
  assert.equal((await upload(member)).status, 403); // members cannot, even in their own team
  assert.equal((await upload(s.admin, Buffer.from('not an image at all'))).status, 400);
  const missing = await fetch(`${base}/api/v1/locations/${crypto.randomUUID()}/images`, { method: 'POST', headers: { authorization: `Bearer ${s.admin}` }, body: (() => { const f = new FormData(); f.append('image', new Blob([PNG_BYTES]), 'a.png'); return f; })() });
  assert.equal(missing.status, 404);

  const res = await upload(s.admin);
  assert.equal(res.status, 201);
  const { id, status } = (await res.json()).data;
  assert.equal(status, 'received');
  const row = await one(`SELECT user_id, line_user_id, file_path, location_id FROM images WHERE id = $1`, [id]);
  assert.equal(row.line_user_id, null);
  assert.equal(row.location_id, s.locationId);
  assert.match(row.file_path, /^admin-uploads\//);
  assert.ok(!row.file_path.includes('strip.png')); // the client filename is never used

  assert.equal(await interpretation.processImage(id), 'processed');
  assert.equal(bot.pushes.length, 0); // no LINE sender, nobody to notify
  const item = (await call(url, { token: member })).data.data.find((i) => i.id === id);
  assert.equal(item.ai_result.status, 'success');
});

test('admin can read every AI response of a photo; members cannot', async (t) => {
  t.after(() => setInterpreter(null));
  const s = await setupLinked('ai-responses');
  const member = await loginMember(s);
  const { row } = await postImageEvent(s.lineUserId);
  setInterpreter({ provider: 'fake', model: 'm', interpret: async () => { throw new Error('upstream 503 SECRET'); } });
  await interpretation.processImage(row.id);
  await one(`UPDATE images SET status = 'received' WHERE id = $1 RETURNING id`, [row.id]);
  const text = JSON.stringify({ is_test_strip: true, brand_guess: null, readings: [{ parameter: 'pH', value: 7, value_text: '7', unit: null, confidence: 0.9 }], notes: '' });
  setInterpreter({ provider: 'fake', model: 'm', interpret: async () => ({ text }) });
  await interpretation.processImage(row.id);

  const get = (id, token) => call(`/api/v1/images/${id}/ai-responses`, { token });
  assert.equal((await get(row.id)).status, 401);
  assert.equal((await get(row.id, member)).status, 403);
  assert.equal((await get(crypto.randomUUID(), s.admin)).status, 404);
  const res = await get(row.id, s.admin);
  assert.equal(res.status, 200);
  // newest first; spread the two rows apart so a same-millisecond tie cannot decide the order
  assert.equal(new Set(res.data.data.map((a) => a.status)).size, 2);
  const ok = res.data.data.find((a) => a.status === 'success');
  const bad = res.data.data.find((a) => a.status === 'failed');
  assert.equal(ok.response.text, text); // the provider's answer as received
  assert.equal(bad.response.detail, 'upstream 503 SECRET');
  assert.equal(ok.provider, 'fake:m');
});

test('GET /images/:id/ai-result: latest result for the team and admin, null before any, 403/401/404 otherwise', async (t) => {
  t.after(() => setInterpreter(null));
  const s = await setupLinked('ai-result');
  const member = await loginMember(s);
  const { row } = await postImageEvent(s.lineUserId);
  const get = (id, token) => call(`/api/v1/images/${id}/ai-result`, { token });
  assert.equal((await get(row.id)).status, 401);
  assert.equal((await get(crypto.randomUUID(), member)).status, 404);
  assert.equal((await get(row.id, (await mkUser('ai-result-outsider@example.org')).token)).status, 403);
  assert.equal((await get(row.id, member)).data.data, null);
  const text = JSON.stringify({ is_test_strip: true, brand_guess: 'X', readings: [{ parameter: 'pH', value: 7, value_text: '7', unit: null, confidence: 0.9 }], notes: '' });
  setInterpreter({ provider: 'fake', model: 'm', interpret: async () => ({ text }) });
  await interpretation.processImage(row.id);
  for (const token of [member, s.admin]) {
    const res = await get(row.id, token);
    assert.equal(res.status, 200);
    assert.equal(res.data.data.status, 'success');
    assert.equal(res.data.data.brand_guess, 'X');
    assert.equal(res.data.data.readings[0].parameter, 'pH');
    assert.equal(res.data.data.raw_response, undefined);
  }
});
