const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const WebSocket = require('ws');
const app = require('./server');
const openDatabase = require('./database');
const { attachLive } = require('./live');
const { sessionKey } = require('./auth');

let server, base;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port + '/api/';
});
after(() => server.close());

// Board 1: 1 owns, 2 edits, 3 views, 5 is only invited. Board 2 belongs to 4.
function fixture(t) {
  const db = openDatabase(':memory:');
  app.locals.db = db;
  t.after(() => { delete app.locals.publish; db.close(); });
  for (const id of [1, 2, 3, 4, 5]) {
    db.prepare('INSERT INTO users VALUES (?, ?, ?)').run(id, id + '@test.org', 'hash');
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sessionKey({ headers: { cookie: 'tack=' + id } }), id, Date.now() + 60000);
  }
  db.exec(`INSERT INTO boards VALUES (1,1,'Demo'), (2,4,'Private');
    INSERT INTO board_members(board_id,user_id,role,accepted) VALUES (1,2,'editor',1),(1,3,'viewer',1),(1,5,'editor',0)`);
  const request = (user, route, method = 'GET', body) => fetch(base + route, {
    method, headers: { cookie: 'tack=' + user, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  });
  let sent = 0;
  const post = (user, body, client_id = 'client-id-' + ++sent, board = 1) =>
    request(user, 'chat/' + board + '/messages', 'POST', { body, client_id });
  const read = async (user, route) => (await request(user, route)).json();
  const unread = async user => (await read(user, 'chat/unread')).find(row => row.board === 1)?.unread ?? 0;
  // Bypass the send limit when a test needs a long history.
  const history = (count, author = 1) => {
    const insert = db.prepare("INSERT INTO chat_messages (board_id, author_id, client_id, body, created_at) VALUES (1, ?, ?, ?, '2026-01-01T00:00:00.000Z')");
    for (let i = 1; i <= count; i++) insert.run(author, 'history-' + i, 'Message ' + i);
  };
  return { db, request, post, read, unread, history };
}

test('chat follows board access and roles', async t => {
  const { request, post, read } = fixture(t);
  assert.equal((await request(0, 'chat/1/messages')).status, 401);
  for (const user of [4, 5]) {
    assert.equal((await request(user, 'chat/1/messages')).status, 404);
    assert.equal((await post(user, 'Hi')).status, 404);
    assert.equal((await request(user, 'chat/1/read', 'POST', { last: 1 })).status, 404);
  }
  const saved = await post(2, '  Hello  ');
  assert.equal(saved.status, 201);
  const message = await saved.json();
  assert.equal(message.body, 'Hello');
  assert.equal((await post(3, 'Hi')).status, 403);
  const viewer = await read(3, 'chat/1/messages');
  assert.equal(viewer.can_post, false);
  assert.equal(viewer.messages[0].author, '2@test.org');
  assert.equal(viewer.messages[0].mine, false);
  assert.equal(Object.hasOwn(viewer.messages[0], 'client_id'), false);
  for (const body of ['', '   ', 'x'.repeat(2001), 'a\0b', 5]) assert.equal((await post(1, body)).status, 400);
  assert.equal((await post(1, 'Hi', 'bad id!')).status, 400);
  // Only the author can delete, and only through the message's own board.
  assert.equal((await request(1, 'chat/1/messages/' + message.id, 'DELETE')).status, 404);
  assert.equal((await request(4, 'chat/2/messages/' + message.id, 'DELETE')).status, 404);
  assert.equal((await request(2, 'chat/1/messages/' + message.id, 'DELETE')).status, 204);
  assert.equal((await read(1, 'chat/1/messages')).messages.length, 0);
});

test('history pages back and catches up without gaps', async t => {
  const { request, read, history } = fixture(t);
  history(120);
  const latest = await read(2, 'chat/1/messages');
  assert.deepEqual([latest.messages.length, latest.messages[0].id, latest.messages.at(-1).id, latest.more], [50, 71, 120, true]);
  const oldest = await read(2, 'chat/1/messages?before=21');
  assert.deepEqual([oldest.messages.length, oldest.messages[0].id, oldest.more], [20, 1, false]);
  const next = await read(2, 'chat/1/messages?after=10');
  assert.deepEqual([next.messages[0].id, next.messages.at(-1).id, next.more], [11, 60, true]);
  for (const query of ['before=x', 'after=-1', 'before=5&after=1', 'after=1&after=2']) {
    assert.equal((await request(2, 'chat/1/messages?' + query)).status, 400);
  }
});

test('a retry never posts twice and bursts are limited', async t => {
  const { post, read } = fixture(t);
  const first = await (await post(1, 'Once', 'same-client-id')).json();
  const retry = await post(1, 'Once', 'same-client-id');
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).id, first.id);
  assert.equal((await post(2, 'Different author', 'same-client-id')).status, 201);
  for (let i = 0; i < 19; i++) assert.equal((await post(1, 'Burst')).status, 201);
  const limited = await post(1, 'Too many');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '10');
  assert.equal((await post(1, 'Once', 'same-client-id')).status, 200);
  assert.equal((await post(2, 'Others can still post')).status, 201);
  assert.equal((await read(1, 'chat/1/messages')).messages.length, 22);
});

test('unread counts skip your own messages, only move forward and include viewers', async t => {
  const { request, post, unread } = fixture(t);
  await post(1, 'One');
  await post(1, 'Two');
  await post(2, 'Three');
  assert.deepEqual([await unread(1), await unread(2), await unread(3), await unread(4)], [1, 2, 3, 0]);
  const mark = (user, last) => request(user, 'chat/1/read', 'POST', { last });
  assert.equal((await mark(3, 2)).status, 204);
  assert.equal(await unread(3), 1);
  await mark(3, 1);
  assert.equal(await unread(3), 1);
  await mark(3, 9999);
  assert.equal(await unread(3), 0);
  await post(1, 'Four');
  assert.equal(await unread(3), 1);
  for (const last of [-1, 1.5, '3', undefined]) assert.equal((await mark(1, last)).status, 400);
});

test('mentions reach the bell once and clear by reading the chat or the alert', async t => {
  const { request, post, read } = fixture(t);
  const bell = user => read(user, 'notifications');
  const message = await (await post(1, 'Hi @[2@TEST.org] @2@test.org @1@test.org @4@test.org @5@test.org')).json();
  const alert = await bell(2);
  assert.equal(alert.unread, 1);
  assert.deepEqual([alert.items[0].id, alert.items[0].kind, alert.items[0].actor, alert.items[0].board],
    ['chat-' + message.id, 'chat-mention', '1@test.org', 'Demo']);
  assert.equal((await read(2, 'chat/1/messages')).messages[0].mentions_me, true);
  for (const user of [1, 3, 4]) assert.equal((await bell(user)).unread, 0);
  assert.equal((await bell(5)).items.some(item => item.kind === 'chat-mention'), false);
  assert.equal((await request(3, 'notifications/chat-' + message.id + '/read', 'PATCH')).status, 404);
  assert.equal((await request(2, 'notifications/chat-' + message.id + '/read', 'PATCH')).status, 204);
  assert.equal((await bell(2)).unread, 0);
  await post(1, 'Again @2@test.org');
  await request(2, 'notifications/all/read', 'PATCH');
  assert.equal((await bell(2)).unread, 0);
  const last = await (await post(1, 'Third @2@test.org')).json();
  assert.equal((await bell(2)).unread, 1);
  await request(2, 'chat/1/read', 'POST', { last: last.id });
  assert.equal((await bell(2)).unread, 0);
  assert.equal((await bell(2)).items.length, 3);
  await request(1, 'chat/1/messages/' + last.id, 'DELETE');
  assert.equal((await bell(2)).items.length, 2);
});

test('new members start read; leaving or deleting the board clears chat data', async t => {
  const { db, request, post, read, unread } = fixture(t);
  await post(1, 'Before joining');
  await request(5, 'boards/invitations/3', 'POST', { decision: 'accept' });
  assert.equal(await unread(5), 0);
  assert.equal((await read(5, 'chat/1/messages')).messages.length, 1);
  await post(1, 'Welcome @5@test.org');
  assert.equal(await unread(5), 1);
  assert.equal((await request(1, 'boards/1/members/3', 'DELETE')).status, 204);
  assert.equal((await request(5, 'chat/1/messages')).status, 404);
  assert.equal((await read(5, 'notifications')).unread, 0);
  assert.equal(await unread(5), 0);
  assert.equal((await request(1, 'boards/1', 'DELETE')).status, 204);
  for (const table of ['chat_messages', 'chat_mentions', 'chat_reads']) {
    assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
  }
});

test('an existing database gains chat without losing alerts', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tack-chat-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = path.join(dir, 'old.sqlite');
  openDatabase(file).close();
  const old = new DatabaseSync(file);
  old.exec(`DROP TRIGGER start_member_chat; DROP TRIGGER clear_member_chat;
    DROP TABLE chat_mentions; DROP TABLE chat_messages; DROP TABLE chat_reads;
    INSERT INTO users VALUES (1,'a@test.org','x'),(2,'b@test.org','x');
    INSERT INTO boards VALUES (1,1,'Old board');
    INSERT INTO board_members(board_id,user_id,role) VALUES (1,2,'editor')`);
  old.close();
  const db = openDatabase(file);
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM notifications').get().n, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM chat_messages').get().n, 0);
  } finally {
    db.close();
  }
});

test('sockets relay typing to other members only and reject anything else', async t => {
  const { db, post } = fixture(t);
  const liveServer = http.createServer();
  app.locals.publish = attachLive(liveServer, db);
  liveServer.listen(0, '127.0.0.1');
  await once(liveServer, 'listening');
  const host = '127.0.0.1:' + liveServer.address().port;
  const clients = {};
  t.after(() => { for (const { ws } of Object.values(clients)) ws.terminate(); liveServer.close(); });
  for (const user of [1, 2, 3, 4]) {
    const ws = new WebSocket('ws://' + host + '/live', { origin: 'http://' + host, headers: { cookie: 'tack=' + user } });
    const events = [];
    ws.on('message', data => events.push(JSON.parse(data)));
    clients[user] = { ws, events };
    await once(ws, 'message');
    events.length = 0;
  }
  // A ping answered after the frames before it proves they were processed.
  const settle = async () => {
    for (const { ws } of Object.values(clients)) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      ws.ping();
      await once(ws, 'pong');
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  };
  const typing = (user, board = 1) => clients[user].ws.send(JSON.stringify({ type: 'typing', board, active: true }));
  typing(1);
  typing(3); // Viewers cannot post, so they are never shown as typing.
  typing(4); // No access to this board.
  await settle();
  const signal = { type: 'typing', board: 1, person: '1@test.org', active: true };
  assert.deepEqual(clients[2].events, [signal]);
  assert.deepEqual(clients[3].events, [signal]);
  assert.deepEqual([clients[1].events, clients[4].events], [[], []]);

  await post(1, 'Hi @2@test.org');
  await settle();
  assert.deepEqual(clients[2].events.slice(1), [{ type: 'chat', board: 1 }, { type: 'notifications' }]);
  assert.deepEqual(clients[3].events.slice(1), [{ type: 'chat', board: 1 }]);
  assert.equal(clients[4].events.length, 0);

  clients[2].ws.send('{"type":"content","board":1}');
  assert.equal((await once(clients[2].ws, 'close'))[0], 1008);
  for (let i = 0; i < 41; i++) typing(1);
  assert.equal((await once(clients[1].ws, 'close'))[0], 1008);
});
