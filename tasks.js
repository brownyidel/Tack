const { visibleBoards, ownerOnly } = require('./members');
const { recordActivity } = require('./activity-history');
const { loadRepeat } = require('./repeats');
const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'];
const active = alias => `NOT EXISTS (SELECT 1 FROM card_task_details d WHERE d.card_id = ${alias}.id AND d.archived = 1)`;

function loadPriority(db, card) {
  const value = db.prepare('SELECT priority FROM card_task_details WHERE card_id = ?').get(card.id)?.priority;
  if (value && value !== 'none') card.priority = value;
  return card;
}

function savePriority(db, card, priority) {
  if (!card) return card;
  if (priority !== undefined) {
    db.prepare(`INSERT INTO card_task_details(card_id, priority) VALUES (?, ?)
      ON CONFLICT(card_id) DO UPDATE SET priority = excluded.priority`).run(card.id, priority);
  }
  return loadPriority(db, card);
}

function validatePriority(req, res, next) {
  if (req.body?.priority !== undefined && !PRIORITIES.includes(req.body.priority)) {
    return res.status(400).json({ error: 'Choose a valid priority.' });
  }
  next();
}

// Reads always start with the boards the current account is allowed to see.
const explorer = require('express').Router();
explorer.get('/', (req, res) => {
  const view = req.query.view || 'all';
  if (!['all','mine','calendar','archive'].includes(view)) return res.status(400).json({ error: 'Unknown task view.' });
  const db = req.app.locals.db;
  const cards = db.prepare(`SELECT c.id, c.list_id, c.title, c.description, c.due_date, v.id AS board_id,
    v.title AS board, v.role, l.title AS list, COALESCE(d.priority,'none') AS priority,
    COALESCE(d.archived,0) AS archived
    FROM (${visibleBoards}) v
    JOIN lists l ON l.board_id = v.id JOIN cards c ON c.list_id = l.id
    LEFT JOIN card_task_details d ON d.card_id = c.id
    WHERE COALESCE(d.archived,0) = :archived
    AND (:mine = 0 OR EXISTS (SELECT 1 FROM card_assignments a WHERE a.card_id=c.id AND a.user_id=:user))
    AND (:calendar = 0 OR c.due_date IS NOT NULL)
    ORDER BY c.due_date IS NULL, c.due_date, c.id DESC`)
      .all({ user: req.user.id, archived: Number(view === 'archive'), mine: Number(view === 'mine'), calendar: Number(view === 'calendar') });
  // Attach labels and assignees only from already-authorized card IDs.
  const labels = db.prepare('SELECT name, color FROM labels WHERE card_id = ? ORDER BY id');
  const assignees = db.prepare(`SELECT u.id, u.email FROM card_assignments a JOIN users u ON u.id=a.user_id
    WHERE a.card_id=? ORDER BY u.email`);
  for (const card of cards) {
    card.labels = labels.all(card.id);
    card.assignees = assignees.all(card.id);
    loadRepeat(db, card);
  }
  res.json(cards);
});

function copyTitle(title) { return title.slice(0, 73).trimEnd() + ' (copy)'; }
function copyCard(db, source, destinationList, title) {
  const card = db.prepare(`INSERT INTO cards(list_id,title,description,due_date,position)
    SELECT ?, ?, ?, ?, COALESCE(MAX(position),-1)+1 FROM cards WHERE list_id=?
    RETURNING id, list_id, title, description, due_date`)
    .get(destinationList, title, source.description, source.due_date, destinationList);
  db.prepare(`INSERT INTO labels(card_id,name,color) SELECT ?,name,color FROM labels WHERE card_id=? ORDER BY id`)
    .run(card.id,source.id);
  db.prepare(`INSERT INTO checklist_items(card_id,title,completed,position)
    SELECT ?,title,completed,position FROM checklist_items WHERE card_id=? ORDER BY position,id`)
    .run(card.id,source.id);
  db.prepare(`INSERT INTO card_task_details(card_id,priority) SELECT ?,priority FROM card_task_details WHERE card_id=?`)
    .run(card.id,source.id);
  return loadPriority(db, card);
}
function transaction(db, fn) {
  db.exec('BEGIN');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

function taskRoutes(router) {
  const path = '/:id/lists/:listId/cards/:cardId';
  function source(req) {
    return req.app.locals.db.prepare(`SELECT c.*,COALESCE(d.archived,0) AS archived
      FROM cards c JOIN lists l ON l.id=c.list_id LEFT JOIN card_task_details d ON d.card_id=c.id
      WHERE c.id=? AND c.list_id=? AND l.board_id=?`)
      .get(req.params.cardId, req.params.listId, req.board.id);
  }
  router.patch(path+'/archive', (req,res) => {
    if (typeof req.body?.archived !== 'boolean') return res.status(400).json({ error: 'Choose archive or restore.' });
    const card = source(req);
    if (!card) return res.status(404).json({ error: 'Card unavailable.' });
    const db = req.app.locals.db;
    transaction(db, () => {
      db.prepare(`INSERT INTO card_task_details(card_id,archived) VALUES (?,?)
        ON CONFLICT(card_id) DO UPDATE SET archived=excluded.archived`).run(card.id, Number(req.body.archived));
      if (card.archived && !req.body.archived) {
        // Other cards may have been rearranged since this one was archived.
        // Restore at the end of its original list without reordering active cards.
        db.prepare(`UPDATE cards SET position=(SELECT COALESCE(MAX(position),-1)+1 FROM cards
          WHERE list_id=? AND id<>?) WHERE id=?`).run(card.list_id,card.id,card.id);
      }
      if (Boolean(card.archived) !== req.body.archived) {
        recordActivity(db, req.board.id, req.user.id, req.body.archived ? 'Archived card' : 'Restored card', card.title);
      }
    });
    res.sendStatus(204);
  });
  router.post(path+'/duplicate', (req,res) => {
    const card = source(req);
    if (!card || card.archived) return res.status(404).json({ error: 'Card unavailable.' });
    const db = req.app.locals.db;
    res.status(201).json(transaction(db, () => {
      const copy = copyCard(db, card, card.list_id, copyTitle(card.title));
      recordActivity(db, req.board.id, req.user.id, 'Duplicated card', card.title);
      return copy;
    }));
  });
  router.post('/:id/duplicate', ownerOnly, (req,res) => {
    const db = req.app.locals.db;
    const board = transaction(db, () => {
      const newBoard = db.prepare(`INSERT INTO boards(owner_id,title) VALUES (?,?) RETURNING id,title`)
        .get(req.user.id,copyTitle(req.board.title));
      const lists = db.prepare('SELECT * FROM lists WHERE board_id=? ORDER BY position,id').all(req.board.id);
      const addList = db.prepare('INSERT INTO lists(board_id,title,position) VALUES (?,?,?) RETURNING id');
      const cards = db.prepare(`SELECT c.* FROM cards c WHERE c.list_id=? AND ${active('c')} ORDER BY position,id`);
      for (const list of lists) {
        const copy = addList.get(newBoard.id,list.title,list.position);
        for (const card of cards.all(list.id)) copyCard(db, card, copy.id, card.title);
      }
      recordActivity(db, newBoard.id, req.user.id, 'Created board from copy', req.board.title);
      recordActivity(db, req.board.id, req.user.id, 'Duplicated board', req.board.title);
      return { ...newBoard, role: 'owner' };
    });
    res.status(201).json(board);
  });
}

module.exports = { active, savePriority, loadPriority, validatePriority, explorer, taskRoutes };
