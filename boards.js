const { active, loadPriority, savePriority, validatePriority, taskRoutes } = require('./tasks');
const { loadRepeat, saveRepeat, validateRepeat } = require('./repeats');
const { roster, validAssignees } = require('./assignments');
const { visibleBoards, ownerOnly, teamRoutes } = require('./members');
const { validChecklist, checklistItem } = require('./checklist');
const { validLabels, saveCard } = require('./labels');
const router = require('express').Router();
const { recordActivity, activityRoutes } = require('./activity-history');

function validateTitle(req, res, next) {
  const title = req.body?.title;
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 80 || title.includes('\0')) {
    return res.status(400).json({ error: 'Enter a name between 1 and 80 characters.' });
  }
  req.title = title.trim();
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

router.post('/', validateTitle, (req, res) => {
  const db = req.app.locals.db;
  const board = db.prepare('INSERT INTO boards (owner_id, title) VALUES (?, ?) RETURNING id, title')
    .get(req.user.id, req.title);
  recordActivity(db, board.id, req.user.id, 'Created board', board.title);
  res.status(201).json({ ...board, role: 'owner' });
});

router.param('id', (req, res, next, id) => {
  const db = req.app.locals.db;
  req.board = db.prepare(visibleBoards + ' AND b.id = :id')
    .get({ user: req.user.id, id });
  if (!req.board) return res.status(404).json({ error: 'Board unavailable.' });
  if (req.board.role === 'viewer' && !['GET', 'HEAD'].includes(req.method)) {
    return res.status(403).json({ error: 'This board is read-only.' });
  }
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

router.post('/:id/lists', validateTitle, (req, res) => {
  const db = req.app.locals.db;
  const list = db.prepare(`
    INSERT INTO lists (board_id, title, position)
    SELECT ?, ?, COALESCE(MAX(position), -1) + 1 FROM lists WHERE board_id = ?
    RETURNING id, title
  `).get(req.board.id, req.title, req.board.id);
  recordActivity(db, req.board.id, req.user.id, 'Created list', list.title);
  res.status(201).json(list);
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

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validateDetails(req, res, next) {
  const { assignees } = req.body;
  if (assignees !== undefined && !validAssignees(assignees, roster(req.app.locals.db, req.board.id))) {
    return res.status(400).json({ error: 'Choose current board members. Refresh if membership changed.' });
  }
  const { description, due_date, labels, checklist } = req.body;
  if (checklist !== undefined && !validChecklist(checklist)) {
    return res.status(400).json({ error: 'Use up to 30 checklist items with 1–120 characters each.' });
  }
  if (labels !== undefined && !validLabels(labels)) {
    return res.status(400).json({ error: 'Use up to 8 distinct labels with a color and a name of 1–32 characters.' });
  }
  if (due_date !== undefined && due_date !== null && !validDate(due_date)) {
    return res.status(400).json({ error: 'Choose a valid calendar date.' });
  }
  if (description !== undefined &&
      (typeof description !== 'string' || description.length > 2000 || description.includes('\0'))) {
    return res.status(400).json({ error: 'Use up to 2,000 characters of plain text.' });
  }
  next();
}

router.post(cardPath, validateTitle, validateDetails, validatePriority, validateRepeat, (req, res) => {
  const db = req.app.locals.db;
  const card = saveCard(db, req.body, req.user.id, () => saveRepeat(db, savePriority(db, db.prepare(`
    INSERT INTO cards (list_id, title, description, due_date, position)
    SELECT lists.id, ?, ?, ?, COALESCE(MAX(cards.position), -1) + 1
    FROM lists LEFT JOIN cards ON lists.id = cards.list_id
    WHERE lists.board_id = ? AND lists.id = ?
    GROUP BY lists.id
    RETURNING id, list_id, title, description, due_date
  `).get(req.title, req.body.description ?? '', req.body.due_date ?? null, req.board.id, req.params.listId), req.body.priority), req.body.repeat));
  if (!card) return res.status(404).json({ error: 'List unavailable.' });
  recordActivity(db, req.board.id, req.user.id, 'Created card', card.title);
  res.status(201).json(card);
});

const cardFilter = `WHERE id = ? AND list_id = ?
  AND list_id IN (SELECT id FROM lists WHERE board_id = ?)`;

router.patch(cardPath + '/:cardId', validateTitle, validateDetails, validatePriority, validateRepeat, (req, res) => {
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

module.exports = router;
