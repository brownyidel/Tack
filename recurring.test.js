const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const { readFileSync, mkdtempSync, rmSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const app = require('./server');
const openDatabase = require('./database');
const { sessionKey } = require('./auth');
const { returnDueCards, startRepeats } = require('./repeats');

let server;
let url;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + server.address().port + '/api/boards/1';
});
after(() => server.close());

// User 1 owns board 1, 2 edits, 3 views and 4 is a stranger with their own board.
function fixture(t) {
  const db = openDatabase(':memory:');
  app.locals.db = db;
  t.after(() => db.close());
  for (const id of [1, 2, 3, 4]) {
    db.prepare('INSERT INTO users VALUES (?,?,?)').run(id, `repeat${id}@example.org`, 'fake');
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(sessionKey({ headers: { cookie: 'tack=' + id } }), id, Date.now() + 60000);
  }
  db.exec(`INSERT INTO boards VALUES (1,1,'Home'),(2,4,'Private');
    INSERT INTO lists VALUES (1,1,'To do',0),(2,1,'Done',1),(3,2,'Private',0);
    INSERT INTO board_members(board_id,user_id,role,accepted) VALUES (1,2,'editor',1),(1,3,'viewer',1)`);
  return db;
}
const request = (user, route, method = 'GET', body) => fetch(url + route, {
  method, headers: { cookie: 'tack=' + user, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
});
const sundays = { frequency: 'weekly', day: 0, list_id: 1, time_zone: 'UTC' };
async function repeating(fields) {
  const response = await request(1, '/lists/1/cards', 'POST', { title: 'Water plants', due_date: '2026-12-20',
    checklist: [{ title: 'Kitchen', completed: true }], labels: [{ name: 'Home', color: 'green' }], assignees: [1, 2],
    repeat: sundays, ...fields });
  assert.equal(response.status, 201);
  return response.json();
}
const schedule = (db, id, date) => db.prepare('UPDATE card_repeats SET next_date = ? WHERE card_id = ?').run(date, id);
const cards = async () => (await request(1, '/cards')).json();

test('an archived card returns to the end of its list on the day, once', async t => {
  const db = fixture(t);
  const card = await repeating();
  await request(1, `/lists/1/cards/${card.id}/archive`, 'PATCH', { archived: true });
  await request(1, '/lists/1/cards', 'POST', { title: 'Other' });
  schedule(db, card.id, '2027-01-03');
  assert.deepEqual([...returnDueCards(db, new Date('2027-01-02T23:59:00Z'))], []);
  assert.equal((await cards()).length, 1);
  assert.deepEqual([...returnDueCards(db, new Date('2027-01-03T00:00:00Z'))], [1]);
  assert.deepEqual([...returnDueCards(db, new Date('2027-01-03T00:01:00Z'))], []);
  const [other, back] = await cards();
  assert.equal(other.title, 'Other');
  assert.equal(back.id, card.id);
  assert.equal(back.due_date, '2027-01-03');
  assert.deepEqual(back.checklist, [{ title: 'Kitchen', completed: false }]);
  assert.deepEqual(back.labels, [{ name: 'Home', color: 'green' }]);
  assert.deepEqual(back.assignees, [1, 2]);
  assert.deepEqual(back.repeat, { frequency: 'weekly', day: 0, list_id: 1, next_date: '2027-01-10' });
  const [event] = await (await request(3, '/activity')).json();
  assert.deepEqual([event.actor, event.action, event.subject], ['Tack', 'Returned card', 'Water plants']);
});

test('a card returns from another list after missed weeks without gaining a due date', async t => {
  const db = fixture(t);
  const card = await repeating({ due_date: null });
  assert.equal((await request(2, `/lists/1/cards/${card.id}/move`, 'POST', { destination: 2, before: null })).status, 204);
  schedule(db, card.id, '2027-01-03');
  assert.equal(returnDueCards(db, new Date('2027-01-19T12:00:00Z')).size, 1);
  const [back] = await cards();
  assert.equal(back.list_id, 1);
  assert.equal(back.due_date, null);
  assert.equal(back.repeat.next_date, '2027-01-24');
  assert.equal(db.prepare("SELECT count(*) n FROM board_activity WHERE action = 'Returned card'").get().n, 1);
});

test('late returns use the latest missed day, and a deleted return list falls back to the current list', async t => {
  const db = fixture(t);
  const card = await repeating();
  await request(1, `/lists/1/cards/${card.id}/move`, 'POST', { destination: 2, before: null });
  assert.equal((await request(1, '/lists/1', 'DELETE')).status, 204);
  schedule(db, card.id, '2027-01-03');
  returnDueCards(db, new Date('2027-01-19T12:00:00Z'));
  const [back] = await cards();
  assert.equal(back.list_id, 2);
  assert.equal(back.due_date, '2027-01-17');
});

test('each card returns when the day starts in its own time zone', async t => {
  const db = fixture(t);
  const east = await repeating({ repeat: { ...sundays, time_zone: 'Asia/Tokyo' } });
  const west = await repeating({ repeat: { ...sundays, time_zone: 'America/Los_Angeles' } });
  for (const { id } of [east, west]) schedule(db, id, '2027-01-03');
  const next = () => db.prepare('SELECT next_date FROM card_repeats ORDER BY card_id').all().map(row => row.next_date);
  returnDueCards(db, new Date('2027-01-02T15:00:00Z'));
  assert.deepEqual(next(), ['2027-01-10', '2027-01-03']);
  returnDueCards(db, new Date('2027-01-03T08:00:00Z'));
  assert.deepEqual(next(), ['2027-01-10', '2027-01-10']);
});

test('saving keeps, changes or stops the repeat; copies do not repeat; permissions hold', async t => {
  const db = fixture(t);
  const card = await repeating();
  const route = `/lists/1/cards/${card.id}`;
  const saved = () => db.prepare('SELECT * FROM card_repeats WHERE card_id = ?').get(card.id);
  const patch = (user, repeat) => request(user, route, 'PATCH', { title: 'Water plants', repeat });
  schedule(db, card.id, '2027-06-06');
  assert.equal((await request(2, route, 'PATCH', { title: 'Renamed' })).status, 200);
  assert.equal((await patch(2, { ...sundays, list_id: 2, time_zone: 'Asia/Tokyo' })).status, 200);
  assert.deepEqual({ ...saved() }, { card_id: card.id, frequency: 'weekly', day: 0, list_id: 2, time_zone: 'UTC', next_date: '2027-06-06' });
  assert.equal((await patch(2, { frequency: 'monthly', day: 31, time_zone: 'Asia/Tokyo' })).status, 200);
  assert.equal(saved().time_zone, 'Asia/Tokyo');
  assert.notEqual(saved().next_date, '2027-06-06');
  assert.equal((await patch(3, null)).status, 403);
  assert.equal((await patch(4, null)).status, 404);
  assert.equal((await patch(1, { ...sundays, list_id: 3 })).status, 400);
  assert.equal((await patch(1, { ...sundays, day: 9 })).status, 400);
  assert.equal((await (await request(3, '/cards')).json())[0].repeat.frequency, 'monthly');
  const copy = await (await request(1, route + '/duplicate', 'POST', {})).json();
  assert.equal((await request(1, '/duplicate', 'POST', {})).status, 201);
  assert.equal(copy.repeat, undefined);
  assert.equal(db.prepare('SELECT count(*) n FROM card_repeats').get().n, 1);
  assert.equal((await patch(1, null)).status, 200);
  assert.equal(saved(), undefined);
});

test('one failing card is rolled back without stopping the others', async t => {
  const db = fixture(t);
  const bad = await repeating({ title: 'Bad' });
  const good = await repeating({ title: 'Good' });
  for (const { id } of [bad, good]) schedule(db, id, '2027-01-03');
  db.exec(`CREATE TRIGGER fail BEFORE INSERT ON board_activity WHEN NEW.subject = 'Bad' BEGIN SELECT RAISE(ABORT, 'test'); END`);
  t.mock.method(console, 'error', () => {});
  returnDueCards(db, new Date('2027-01-03T12:00:00Z'));
  const [first, second] = await cards();
  assert.deepEqual([first.title, first.due_date, first.checklist[0].completed], ['Bad', '2026-12-20', true]);
  assert.deepEqual([second.title, second.due_date], ['Good', '2027-01-03']);
});

test('the timer checks at startup and again later, then stops', async t => {
  const db = fixture(t);
  const card = await repeating();
  schedule(db, card.id, '2020-01-05');
  t.mock.timers.enable({ apis: ['setInterval'] });
  const returned = [];
  const stop = startRepeats(db, board => returned.push(board));
  assert.deepEqual(returned, [1]);
  schedule(db, card.id, '2020-01-05');
  t.mock.timers.tick(60000);
  assert.deepEqual(returned, [1, 1]);
  stop();
  schedule(db, card.id, '2020-01-05');
  t.mock.timers.tick(60000);
  assert.equal(returned.length, 2);
});

test('an older database gains repeats without changing its cards', t => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'tack-repeat-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const file = path.join(folder, 'old.sqlite');
  const old = new DatabaseSync(file);
  old.exec(readFileSync(path.join(__dirname, 'schema.sql'), 'utf8').split('-- Recurring cards.')[0]);
  old.exec("INSERT INTO users VALUES(1,'old@example.org','hash'); INSERT INTO boards VALUES(1,1,'Old'); INSERT INTO lists VALUES(1,1,'Now',0); INSERT INTO cards(id,list_id,title,position) VALUES(7,1,'Keep',3)");
  old.close();
  const db = openDatabase(file);
  assert.deepEqual({ ...db.prepare('SELECT id, title, position FROM cards').get() }, { id: 7, title: 'Keep', position: 3 });
  assert.equal(db.prepare('SELECT count(*) n FROM card_repeats').get().n, 0);
  db.close();
});
