const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { DatabaseSync } = require('node:sqlite');
const app = require('./server');
const openDatabase = require('./database');
const { sessionKey } = require('./auth');

let server, url;
const oldPassword = 'fixture old password';
const newPassword = 'fixture new password';
const hash = bcrypt.hashSync(oldPassword, 4);

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + server.address().port;
});
after(() => server.close());

function fixture(t, db = openDatabase(':memory:'), seed = true) {
  app.locals.db = db;
  t.after(() => db.close());
  if (seed) db.prepare('INSERT INTO users VALUES (?, ?, ?)').run(1, 'alice@example.org', hash);
  db.prepare('INSERT INTO users VALUES (?, ?, ?)').run(2, 'bob@example.org', hash);
  for (const [user, token] of [[1, 'alice-1'], [1, 'alice-2'], [2, 'bob-1']]) {
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sessionKey({ headers: { cookie: 'tack=' + token } }), user, Date.now() + 60000);
  }
  return db;
}
async function api(route, body, cookie = 'alice-1', method = 'POST') {
  const response = await fetch(url + route, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie: 'tack=' + cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  return { response, status: response.status, data: await response.json().catch(() => ({})) };
}
const generate = (password = oldPassword, cookie = 'alice-1') => api('/api/account/recovery', { current_password: password }, cookie);
const reset = (code, email = 'alice@example.org', new_password = newPassword) => api('/api/account/recovery/reset', { code, email, new_password }, '');
const me = cookie => api('/api/me', undefined, cookie, 'GET');

test('old users migrate safely; profiles are optional, private and validated', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tack-profile-test-'));
  const file = path.join(dir, 'tack.sqlite');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE UNIQUE, password_hash TEXT NOT NULL) STRICT');
  old.prepare('INSERT INTO users VALUES (?, ?, ?)').run(1, 'alice@example.org', hash);
  old.close();
  const db = fixture(t, openDatabase(file), false);
  t.after(() => rmSync(dir, { recursive: true }));
  const route = '/api/account/profile';
  const read = cookie => api(route, undefined, cookie, 'GET');
  assert.equal((await read('')).status, 401);
  assert.equal((await fetch(url + '/account', { redirect: 'manual' })).headers.get('location'), '/login');
  assert.deepEqual((await read('alice-1')).data, { email: 'alice@example.org', first_name: '', last_name: '', phone: '', display_name: '', avatar_color: 'blue', recovery_enabled: false });
  assert.equal((await api(route, { user_id: 2, display_name: ' Alice 🐱 ', avatar_color: 'teal' }, 'alice-1', 'PATCH')).status, 200);
  assert.equal((await read('alice-2')).data.display_name, 'Alice 🐱');
  assert.equal((await read('bob-1')).data.display_name, '');
  assert.equal((await api(route, { display_name: 'x'.repeat(41), avatar_color: 'teal' }, 'alice-1', 'PATCH')).status, 400);
  assert.equal((await api(route, { display_name: 'bad\nname', avatar_color: 'teal' }, 'alice-1', 'PATCH')).status, 400);
  assert.equal((await api(route, { display_name: '', avatar_color: 'url(evil)' }, 'alice-1', 'PATCH')).status, 400);
  assert.deepEqual((await me('alice-1')).data, { id: 1, email: 'alice@example.org' });
  assert.equal(db.prepare('SELECT password_hash FROM users WHERE id = 1').get().password_hash, hash);
});

test('recovery is opt-in, stored only as a hash, and concurrent reset consumes the code once', async t => {
  const db = fixture(t);
  assert.equal((await generate(oldPassword, '')).status, 401);
  assert.equal((await generate('wrong')).status, 401);
  const first = await generate();
  const second = await generate();
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.match(first.data.code, /^[A-Za-z0-9_-]{32}$/);
  assert.notEqual(first.data.code, second.data.code);
  assert.equal(first.response.headers.get('cache-control'), 'no-store');
  const stored = db.prepare('SELECT code_hash FROM account_recovery WHERE user_id = 1').get().code_hash;
  assert.equal(stored, createHash('sha256').update(second.data.code).digest('hex'));
  assert.equal((await reset(first.data.code)).status, 401);
  assert.equal((await reset(second.data.code, 'unknown@example.org')).status, 401);
  const results = await Promise.all([reset(second.data.code), reset(second.data.code)]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 401]);
  assert.equal((await reset(second.data.code)).status, 401);
  assert.equal(db.prepare('SELECT count(*) AS n FROM account_recovery').get().n, 0);
  assert.equal((await me('alice-1')).status, 401);
  assert.equal((await me('alice-2')).status, 401);
  assert.equal((await me('bob-1')).status, 200);
  assert.equal((await api('/api/login', { email: 'alice@example.org', password: oldPassword }, '')).status, 401);
  const login = await api('/api/login', { email: 'alice@example.org', password: newPassword }, '');
  assert.equal(login.status, 200);
  assert.ok(await bcrypt.compare(newPassword, db.prepare('SELECT password_hash FROM users WHERE id = 1').get().password_hash));
});

test('password change requires current password and signs out every device and invalidates recovery', async t => {
  const db = fixture(t);
  const code = (await generate()).data.code;
  const change = (current_password, new_password, cookie = 'alice-1') => api('/api/account/password', { current_password, new_password }, cookie);
  assert.equal((await change(oldPassword, newPassword, '')).status, 401);
  assert.equal((await change('incorrect', newPassword)).status, 401);
  assert.equal((await change(oldPassword, 'short')).status, 400);
  assert.equal((await change(oldPassword, oldPassword)).status, 400);
  const result = await change(oldPassword, newPassword);
  assert.equal(result.status, 200);
  assert.match(result.response.headers.get('set-cookie'), /tack=;/);
  assert.equal((await me('alice-1')).status, 401);
  assert.equal((await me('alice-2')).status, 401);
  assert.equal((await me('bob-1')).status, 200);
  assert.equal(db.prepare('SELECT count(*) AS n FROM account_recovery').get().n, 0);
  assert.equal((await reset(code)).status, 401);
});

test('sensitive attempts are bounded across routes, expire, and do not block other accounts', async t => {
  const db = fixture(t);
  for (let index = 0; index < 5; index++) assert.equal((await generate('wrong')).status, 401);
  const blocked = await api('/api/account/password', { current_password: oldPassword, new_password: newPassword });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.response.headers.get('retry-after')) > 0);
  assert.equal((await generate(oldPassword, 'bob-1')).status, 200);
  const wrongCode = 'a'.repeat(32);
  for (let index = 0; index < 5; index++) assert.equal((await reset(wrongCode)).status, 401);
  assert.equal((await reset(wrongCode)).status, 429);
  assert.equal((await reset(wrongCode, 'absent@example.org')).status, 401);
  db.exec('UPDATE account_attempts SET expires_at = 0');
  assert.equal((await generate()).status, 200);
  assert.equal((await reset(wrongCode)).status, 401);
  assert.equal((await me('alice-1')).status, 200);
});


test('new registration stores private contact information atomically, rejects bad confirmation and keeps it out of other accounts', async t => {
  const db = fixture(t);
  const payload = { email: 'new@example.org', password: oldPassword, confirm_password: oldPassword,
    first_name: ' Taylor ', last_name: 'Reed', phone: '+1 (555) 010-1234' };
  const register = body => api('/api/register', body, '');
  for (const patch of [{ first_name: '' }, { last_name: 'x'.repeat(61) }, { phone: 'not-a-number' }, { confirm_password: 'wrong' }]) {
    assert.equal((await register({...payload,...patch})).status, 400);
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM users WHERE email='new@example.org'").get().n, 0);
  assert.equal((await register(payload)).status, 201);
  assert.equal((await register({...payload,phone:'+1 555 999 0000'})).status, 409);
  const login = await api('/api/login', { email: payload.email, password: oldPassword }, '');
  const cookie = login.response.headers.get('set-cookie').split(';')[0].slice('tack='.length);
  const route = '/api/account/profile';
  const profile = await api(route, undefined, cookie, 'GET');
  assert.equal(profile.response.headers.get('cache-control'), 'no-store');
  assert.equal(profile.data.first_name, 'Taylor');
  assert.equal(profile.data.last_name, 'Reed');
  assert.equal(profile.data.phone, payload.phone);
  assert.equal(profile.data.display_name, 'Taylor Reed');
  assert.equal((await api(route, undefined, 'bob-1', 'GET')).data.phone, '');
  assert.equal(Object.hasOwn((await me(cookie)).data, 'phone'), false);
  const update = await api(route, { first_name: 'Taylor', last_name: 'Reed', phone: '', display_name: 'Taylor', avatar_color: 'teal', user_id: 2 }, cookie, 'PATCH');
  assert.equal(update.status, 200);
  assert.equal(update.data.phone, '');
  assert.equal((await api(route, undefined, 'bob-1', 'GET')).data.display_name, '');
  assert.equal((await api(route, { phone: 'oops', display_name: 'Taylor', avatar_color: 'teal' }, cookie, 'PATCH')).status, 400);
});
