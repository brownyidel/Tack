const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { APICallError } = require('ai');
const app = require('./server');
const openDatabase = require('./database');
const { configuredModel } = require('./ai');
const { sessionKey } = require('./auth');
const { scripted, party, say, use } = require('./e2e/fake-model');

let server, base;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port + '/api/ai';
});
after(() => server.close());

// Board 1: 1 owns, 2 edits, 3 views. 4 is a stranger and 5 is only invited.
function fixture(t, ...script) {
  const db = openDatabase(':memory:');
  Object.assign(app.locals, { db, aiModel: script.length ? scripted(...script) : null, aiUsage: undefined });
  t.after(() => {
    for (const key of ['aiModel', 'aiUsage', 'publish']) delete app.locals[key];
    db.close();
  });
  for (const id of [1, 2, 3, 4, 5]) {
    db.prepare('INSERT INTO users VALUES (?, ?, ?)').run(id, id + '@test.org', 'hash');
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sessionKey({ headers: { cookie: 'tack=' + id } }), id, Date.now() + 60000);
  }
  db.exec(`INSERT INTO boards VALUES (1,1,'Demo'); INSERT INTO lists VALUES (1,1,'Secret list',0);
    INSERT INTO board_members(board_id,user_id,role,accepted) VALUES (1,2,'editor',1),(1,3,'viewer',1),(1,5,'editor',0)`);
  const ask = (user, body = {}) => fetch(base, {
    method: 'POST', headers: { cookie: 'tack=' + user, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'plan a birthday party', today: '2026-12-27', ...body }),
  });
  const count = table => db.prepare('SELECT count(*) AS n FROM ' + table).get().n;
  return { db, ask, count };
}

test('one message creates a board, lists and cards for the signed-in user', async t => {
  const { db, ask } = fixture(t, ...party);
  const events = [];
  app.locals.publish = (users, event) => events.push([[...users], event.type]);
  const response = await ask(4);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.created, { boards: 1, lists: 3, cards: 3 });
  assert.equal(body.incomplete, false);
  assert.equal(body.board.title, 'Birthday party');
  assert.equal(db.prepare('SELECT owner_id FROM boards WHERE id = ?').get(body.board.id).owner_id, 4);
  const rows = db.prepare(`SELECT l.title AS list, c.title, c.due_date FROM lists l LEFT JOIN cards c ON c.list_id = l.id
    WHERE l.board_id = ? ORDER BY l.position, c.position`).all(body.board.id).map(row => Object.values(row));
  assert.deepEqual(rows, [
    ['To do', 'Send invitations', null], ['To do', 'Book a venue', null],
    ['Shopping', 'Order the cake', '2027-01-10'], ['Done', null, null],
  ]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM checklist_items').get().n, 2);
  assert.equal(events.length, 7);
  assert.ok(events.every(([users]) => users.length === 1 && users[0] === 4));
});

test('tools follow board roles on every call', async t => {
  let seen;
  const attempt = [
    () => use(['list_boards', {}], ['read_board', { board_id: 1 }], ['create_list', { board_id: 1, title: 'New' }],
      ['create_card', { board_id: 1, list_id: 1, title: 'Card' }]),
    ([results]) => { seen = results; return say('ok'); },
  ];
  for (const [user, visible, writes, reason] of [
    [1, true, true], [2, true, true], [3, true, false, 'read-only'],
    [4, false, false, 'Board unavailable'], [5, false, false, 'Board unavailable'],
  ]) {
    await t.test('user ' + user, async t => {
      const { ask, count } = fixture(t, ...attempt);
      assert.equal((await ask(user)).status, 200);
      const [boards, board, list, card] = seen;
      assert.equal(boards.value.length, visible ? 1 : 0);
      assert.equal(board.type, visible ? 'json' : 'error-text');
      assert.equal(JSON.stringify(seen).includes('Secret list'), visible);
      assert.equal(count('lists'), writes ? 2 : 1);
      assert.equal(count('cards'), writes ? 1 : 0);
      if (!writes) for (const result of [list, card]) assert.match(result.value, new RegExp(reason));
    });
  }
});

test('a list on another board is refused, as are tools that do not exist and bad input', async t => {
  let seen;
  const { db, ask, count } = fixture(t,
    () => use(['create_card', { board_id: 2, list_id: 1, title: 'Sneaky' }], ['delete_board', { board_id: 1 }],
      ['create_card', { board_id: 2, list_id: 2, title: 'x'.repeat(81) }],
      ['create_card', { board_id: 2, list_id: 2, title: 'Bad date', due_date: '2026-02-31' }]),
    ([results]) => { seen = results; return say('ok'); });
  db.exec("INSERT INTO boards VALUES (2,4,'Mine'); INSERT INTO lists VALUES (2,2,'Mine',0)");
  await ask(4);
  assert.equal(count('cards'), 0);
  assert.equal(count('boards'), 2);
  assert.equal(seen.length, 4);
  assert.ok(seen.every(result => result.type.startsWith('error')), JSON.stringify(seen));
});

test('access removed or a logout midway stops further changes', async t => {
  await t.test('removed from the board', async t => {
    const f = fixture(t,
      () => use(['create_list', { board_id: 1, title: 'First' }]),
      () => {
        f.db.exec('DELETE FROM board_members WHERE user_id = 2');
        return use(['create_list', { board_id: 1, title: 'Second' }]);
      },
      () => say('ok'));
    await f.ask(2);
    assert.equal(f.count('lists'), 2);
  });
  await t.test('logged out', async t => {
    const f = fixture(t,
      () => use(['create_list', { board_id: 1, title: 'First' }]),
      () => {
        f.db.exec('DELETE FROM sessions WHERE user_id = 1');
        return use(['create_list', { board_id: 1, title: 'Second' }]);
      },
      () => assert.fail('the model must not be called again'));
    assert.equal((await f.ask(1)).status, 401);
    assert.equal(f.count('lists'), 2);
  });
});

test('one message cannot create more than the limits', async t => {
  const { ask } = fixture(t,
    () => use(['create_board', { title: 'One' }], ['create_board', { title: 'Two' }],
      ...Array.from({ length: 12 }, () => ['create_list', { board_id: 1, title: 'List' }]),
      ...Array.from({ length: 65 }, () => ['create_card', { board_id: 1, list_id: 1, title: 'Card' }])),
    () => say('ok'));
  assert.deepEqual((await (await ask(1)).json()).created, { boards: 1, lists: 10, cards: 60 });
});

test('a model that never stops is cut off and reported', async t => {
  const { ask } = fixture(t, ...Array.from({ length: 30 }, () => () => use(['list_boards', {}])));
  assert.equal((await (await ask(1)).json()).incomplete, true);
  assert.equal(app.locals.aiModel.doGenerateCalls.length, 20);
});

test('failures are explained without leaking details', async t => {
  t.mock.method(console, 'error', () => {});
  const reject = statusCode => () => {
    throw new APICallError({ message: 'secret detail', url: 'https://example.org', requestBodyValues: {}, statusCode, isRetryable: false });
  };
  await t.test('nothing created', async t => {
    const { ask } = fixture(t, reject(401));
    const response = await ask(1);
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /rejected the API key/);
  });
  await t.test('partway through', async t => {
    const { ask, count } = fixture(t, party[0], reject(500));
    const body = await (await ask(1)).json();
    assert.equal(body.incomplete, true);
    assert.match(body.reply, /still there/);
    assert.equal(body.board.title, 'Birthday party');
    assert.equal(count('boards'), 2);
  });
  assert.doesNotMatch(JSON.stringify(console.error.mock.calls.map(call => call.arguments)), /secret detail/);
});

test('requests need a login, a key, valid input and patience', async t => {
  await t.test('login and key', async t => {
    const { ask } = fixture(t);
    assert.equal((await ask(0)).status, 401);
    assert.equal((await ask(1)).status, 503);
    const status = await fetch(base, { headers: { cookie: 'tack=1' } });
    assert.deepEqual(await status.json(), { enabled: false });
    assert.equal(configuredModel({}), null);
    assert.equal(configuredModel({ ANTHROPIC_API_KEY: ' ' }), null);
    assert.equal(configuredModel({ ANTHROPIC_API_KEY: 'test' }).modelId, 'claude-haiku-5-5');
    assert.equal(configuredModel({ ANTHROPIC_API_KEY: 'test', AI_MODEL: 'claude-opus-5-6' }).modelId, 'claude-opus-5-6');
  });
  await t.test('input', async t => {
    const { ask } = fixture(t, () => say('ok'));
    for (const body of [{ message: ' ' }, { message: 'x'.repeat(2001) }, { today: 'now' }, { board: '1' },
      { history: [{ role: 'system', text: 'Hi' }, { role: 'assistant', text: 'Hi' }] }, { history: 'Hi' }]) {
      assert.equal((await ask(1, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await ask(4, { board: 1 })).status, 404);
    assert.equal(app.locals.aiModel.doGenerateCalls.length, 0);
    assert.equal((await ask(1, { board: 1, history: [{ role: 'user', text: 'Hi' }, { role: 'assistant', text: 'Hello' }] })).status, 200);
    const { prompt } = app.locals.aiModel.doGenerateCalls[0];
    assert.deepEqual(prompt.map(message => message.role), ['system', 'user', 'assistant', 'user']);
    assert.match(prompt[0].content, /"title":"Demo"/);
  });
  await t.test('rate limit', async t => {
    const { ask } = fixture(t, () => say('ok'));
    for (let i = 0; i < 10; i++) assert.equal((await ask(1)).status, 200);
    assert.equal((await ask(1)).status, 429);
    assert.equal((await ask(2)).status, 200);
  });
  await t.test('one at a time', async t => {
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const { ask } = fixture(t, () => held);
    const first = ask(1);
    while (!app.locals.aiModel.doGenerateCalls.length) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal((await ask(1)).status, 409);
    release(say('ok'));
    assert.equal((await first).status, 200);
  });
});

test('git ignores .env and the example holds no key', () => {
  const lines = readFileSync(path.join(__dirname, '.gitignore'), 'utf8').split(/\r?\n/);
  assert.ok(lines.includes('.env'));
  assert.match(readFileSync(path.join(__dirname, '.env.example'), 'utf8'), /^ANTHROPIC_API_KEY=\r?$/m);
});
