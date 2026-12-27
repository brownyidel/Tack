const { active, loadPriority, savePriority, taskRoutes } = require('./tasks');
const { loadRepeat, saveRepeat, validateRepeat } = require('./repeats');
const { roster } = require('./assignments');
const { visibleBoards, ownerOnly, teamRoutes } = require('./members');
const { checklistItem } = require('./checklist');
const { saveCard } = require('./labels');
const {
  ActionError, findBoard, requireWriter, cleanTitle, validDate, checkDetails, createBoard, createList, createCard,
} = require('./board-actions');
const router = require('express').Router();
const { recordActivity, activityRoutes } = require('./activity-history');

function validateTitle(req, res, next) {
  req.title = cleanTitle(req.body?.title);
  next();
}

router.get('/', (req, res) => {
  const db = req.app.locals.db;
  res.json(db.prepare(`
    SELECT v.*,
      (SELECT count(*) FROM lists WHERE board_id = v.id) AS list_count,
      (SELECT count(*) FROM cards c JOIN lists l ON c.list_id = l.id WHERE l.board_id = v.id AND ${active('c')}) AS card_count
    FROM (${visibleBoards}) v ORDER BY v.id DESC
  `)
    .all({ user: req.user.id }));
});

router.post('/', (req, res) => {
  res.status(201).json(createBoard(req.app.locals.db, req.user.id, req.body?.title));
});

router.param('id', (req, res, next, id) => {
  req.board = findBoard(req.app.locals.db, req.user.id, id);
  if (!['GET', 'HEAD'].includes(req.method)) requireWriter(req.board);
  next();
});

teamRoutes(router);
require('./comments').commentRoutes(router);
activityRoutes(router);
require('./attachments').attachmentRoutes(router);

taskRoutes(router);

router.get('/:id', (req, res) => res.json(req.board));

router.patch('/:id', ownerOnly, validateTitle, (req, res) => {
  req.app.locals.db.prepare('UPDATE boards SET title = ? WHERE id = ? AND owner_id = ?')
    .run(req.title, req.board.id, req.user.id);
  if (req.board.title !== req.title) recordActivity(req.app.locals.db, req.board.id, req.user.id, 'Renamed board', req.title);
  res.json({ id: req.board.id, title: req.title });
});

router.delete('/:id', ownerOnly, (req, res) => {
  req.app.locals.db.prepare('DELETE FROM boards WHERE id = ? AND owner_id = ?')
    .run(req.board.id, req.user.id);
  res.sendStatus(204);
});

// The :id parameter above checks board access before any list query.
router.get('/:id/lists', (req, res) => {
  const db = req.app.locals.db;
  res.json(db.prepare('SELECT id, title FROM lists WHERE board_id = ? ORDER BY position, id')
    .all(req.board.id));
});

router.post('/:id/lists', (req, res) => {
  res.status(201).json(createList(req.app.locals.db, req.user.id, req.board.id, req.body?.title));
});

router.patch('/:id/lists/:listId', validateTitle, (req, res) => {
  const db = req.app.locals.db;
  const list = db.prepare(`
    UPDATE lists SET title = ? WHERE board_id = ? AND id = ? RETURNING id, title
  `).get(req.title, req.board.id, req.params.listId);
  if (!list) return res.status(404).json({ error: 'List unavailable.' });
  recordActivity(db, req.board.id, req.user.id, 'Renamed list', list.title);
  res.json(list);
});

router.delete('/:id/lists/:listId', (req, res) => {
  const db = req.app.locals.db;
  const result = db.prepare('DELETE FROM lists WHERE board_id = ? AND id = ? RETURNING title')
    .get(req.board.id, req.params.listId);
  if (!result) return res.status(404).json({ error: 'List unavailable.' });
  recordActivity(db, req.board.id, req.user.id, 'Deleted list', result.title);
  res.sendStatus(204);
});

router.get('/:id/roster', (req, res) => {
  res.json(roster(req.app.locals.db, req.board.id));
});

router.get('/:id/cards', (req, res) => {
  const db = req.app.locals.db;
  const cards = db.prepare(`
    SELECT cards.id, cards.list_id, cards.title, cards.description, cards.due_date
    FROM cards JOIN lists ON lists.id = cards.list_id
    WHERE lists.board_id = ? AND ${active('cards')}
    ORDER BY cards.list_id, cards.position, cards.id
  `).all(req.board.id);
  const labels = db.prepare(`
    SELECT labels.card_id, labels.name, labels.color FROM labels
    JOIN cards ON cards.id = labels.card_id JOIN lists ON lists.id = cards.list_id
    WHERE lists.board_id = ? ORDER BY labels.id
  `).all(req.board.id);
  const byId = new Map(cards.map(card => [card.id, card]));
  for (const card of cards) { card.labels = []; loadPriority(db, card); loadRepeat(db, card); }
  for (const { card_id, name, color } of labels) byId.get(card_id)?.labels.push({ name, color });
  const items = db.prepare(`
    SELECT i.card_id, i.title, i.completed FROM checklist_items i
    JOIN cards ON cards.id = i.card_id JOIN lists ON lists.id = cards.list_id
    WHERE lists.board_id = ? ORDER BY i.card_id, i.position, i.id
  `).all(req.board.id);
  for (const card of cards) card.checklist = [];
  for (const item of items) byId.get(item.card_id)?.checklist.push(checklistItem(item));
  const assignments = db.prepare(`
    SELECT a.card_id, a.user_id FROM card_assignments a
    JOIN cards c ON c.id = a.card_id JOIN lists l ON l.id = c.list_id
    WHERE l.board_id = ? ORDER BY a.user_id
  `).all(req.board.id);
  for (const card of cards) card.assignees = [];
  for (const row of assignments) byId.get(row.card_id)?.assignees.push(row.user_id);
  res.json(cards);
});

const cardPath = '/:id/lists/:listId/cards';

function validateDetails(req, res, next) {
  checkDetails(req.app.locals.db, req.board, req.body);
  next();
}

router.post(cardPath, validateRepeat, (req, res) => {
  res.status(201).json(createCard(req.app.locals.db, req.user.id, req.board.id, req.params.listId, req.body || {}));
});

const cardFilter = `WHERE id = ? AND list_id = ?
  AND list_id IN (SELECT id FROM lists WHERE board_id = ?)`;

router.patch(cardPath + '/:cardId', validateTitle, validateDetails, validateRepeat, (req, res) => {
  const db = req.app.locals.db;
  const card = saveCard(db, req.body, req.user.id, () => saveRepeat(db, savePriority(db, db.prepare(`
    UPDATE cards SET title = ?, description = COALESCE(?, description),
      due_date = CASE WHEN ? THEN ? ELSE due_date END
    ${cardFilter} AND ${active('cards')} RETURNING id, list_id, title, description, due_date
  `).get(req.title, req.body.description ?? null, Number(Object.hasOwn(req.body, 'due_date')),
    req.body.due_date ?? null, req.params.cardId, req.params.listId, req.board.id), req.body.priority), req.body.repeat));
  if (!card) return res.status(404).json({ error: 'Card unavailable.' });
  recordActivity(db, req.board.id, req.user.id, 'Updated card', card.title);
  res.json(card);
});

// Change only the date, so a stale calendar cannot overwrite a newer title or details.
router.patch(cardPath + '/:cardId/due-date', (req, res) => {
  const date = req.body?.due_date;
  if (!validDate(date)) return res.status(400).json({ error: 'Choose a valid calendar date.' });
  const db = req.app.locals.db;
  const card = db.prepare(`UPDATE cards SET due_date = ? ${cardFilter} AND ${active('cards')} RETURNING id, title, due_date`)
    .get(date, req.params.cardId, req.params.listId, req.board.id);
  if (!card) return res.status(404).json({ error: 'Card unavailable.' });
  recordActivity(db, req.board.id, req.user.id, 'Changed due date', card.title + ' → ' + date);
  res.json(card);
});

router.delete(cardPath + '/:cardId', (req, res) => {
  const db = req.app.locals.db;
  const result = db.prepare('DELETE FROM cards ' + cardFilter + ' RETURNING title')
    .get(req.params.cardId, req.params.listId, req.board.id);
  if (!result) return res.status(404).json({ error: 'Card unavailable.' });
  recordActivity(db, req.board.id, req.user.id, 'Deleted card', result.title);
  res.sendStatus(204);
});

router.post(cardPath + '/:cardId/move', (req, res) => {
  const { destination, before } = req.body || {};
  const validId = id => Number.isSafeInteger(id) && id > 0;
  if (!validId(destination) || (before !== null && !validId(before))) {
    return res.status(400).json({ error: 'Choose a list and a position.' });
  }

  const db = req.app.locals.db;
  const source = Number(req.params.listId);
  const id = Number(req.params.cardId);
  const ownsList = db.prepare('SELECT id FROM lists WHERE id = ? AND board_id = ?');
  if (!ownsList.get(source, req.board.id) || !ownsList.get(destination, req.board.id)) {
    return res.status(404).json({ error: 'List unavailable.' });
  }

  const ordered = db.prepare(`SELECT id FROM cards WHERE list_id = ? AND ${active('cards')} ORDER BY position, id`);
  const from = ordered.all(source).map(row => row.id);
  const oldIndex = from.indexOf(id);
  if (oldIndex < 0) return res.status(404).json({ error: 'Card unavailable.' });
  from.splice(oldIndex, 1);
  const to = source === destination ? from : ordered.all(destination).map(row => row.id);
  const index = before === null ? to.length : to.indexOf(before);
  if (index < 0) return res.status(409).json({ error: 'The target card moved. Refresh and retry.' });
  to.splice(index, 0, id);

  const update = db.prepare('UPDATE cards SET list_id = ?, position = ? WHERE id = ?');
  db.exec('BEGIN');
  try {
    if (source !== destination) from.forEach((card, i) => update.run(source, i, card));
    to.forEach((card, i) => update.run(destination, i, card));
    const card = db.prepare('SELECT title FROM cards WHERE id = ?').get(id);
    const list = db.prepare('SELECT title FROM lists WHERE id = ?').get(destination);
    recordActivity(db, req.board.id, req.user.id, 'Moved card', card.title + ' → ' + list.title);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  res.sendStatus(204);
});

router.use((err, req, res, next) => {
  if (err instanceof ActionError) return res.status(err.status).json({ error: err.message });
  next(err);
});

module.exports = router;
