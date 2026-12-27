// The one place that creates boards, lists and cards. The HTTP routes and the
// AI tools both call these functions, so they share the same access checks and rules.
const { recordActivity } = require('./activity-history');
const { roster, validAssignees } = require('./assignments');
const { validChecklist } = require('./checklist');
const { validLabels, saveCard } = require('./labels');
const { visibleBoards } = require('./members');
const { saveRepeat } = require('./repeats');
const { PRIORITIES, savePriority } = require('./tasks');

// An expected failure whose message is safe to show.
class ActionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function findBoard(db, user, id) {
  const board = db.prepare(visibleBoards + ' AND b.id = :id').get({ user, id });
  if (!board) throw new ActionError(404, 'Board unavailable.');
  return board;
}

function requireWriter(board) {
  if (board.role === 'viewer') throw new ActionError(403, 'This board is read-only.');
}

function cleanTitle(title) {
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 80 || title.includes('\0')) {
    throw new ActionError(400, 'Enter a name between 1 and 80 characters.');
  }
  return title.trim();
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function checkDetails(db, board, { assignees, description, due_date, labels, checklist, priority }) {
  if (assignees !== undefined && !validAssignees(assignees, roster(db, board.id))) {
    throw new ActionError(400, 'Choose current board members. Refresh if membership changed.');
  }
  if (checklist !== undefined && !validChecklist(checklist)) {
    throw new ActionError(400, 'Use up to 30 checklist items with 1–120 characters each.');
  }
  if (labels !== undefined && !validLabels(labels)) {
    throw new ActionError(400, 'Use up to 8 distinct labels with a color and a name of 1–32 characters.');
  }
  if (due_date !== undefined && due_date !== null && !validDate(due_date)) {
    throw new ActionError(400, 'Choose a valid calendar date.');
  }
  if (description !== undefined &&
      (typeof description !== 'string' || description.length > 2000 || description.includes('\0'))) {
    throw new ActionError(400, 'Use up to 2,000 characters of plain text.');
  }
  if (priority !== undefined && !PRIORITIES.includes(priority)) {
    throw new ActionError(400, 'Choose a valid priority.');
  }
}

function createBoard(db, user, title) {
  const board = db.prepare('INSERT INTO boards (owner_id, title) VALUES (?, ?) RETURNING id, title')
    .get(user, cleanTitle(title));
  recordActivity(db, board.id, user, 'Created board', board.title);
  return { ...board, role: 'owner' };
}

function createList(db, user, boardId, title) {
  const board = findBoard(db, user, boardId);
  requireWriter(board);
  const list = db.prepare(`
    INSERT INTO lists (board_id, title, position)
    SELECT ?, ?, COALESCE(MAX(position), -1) + 1 FROM lists WHERE board_id = ?
    RETURNING id, title
  `).get(board.id, cleanTitle(title), board.id);
  recordActivity(db, board.id, user, 'Created list', list.title);
  return list;
}

function createCard(db, user, boardId, listId, details) {
  const board = findBoard(db, user, boardId);
  requireWriter(board);
  const title = cleanTitle(details.title);
  checkDetails(db, board, details);
  const card = saveCard(db, details, user, () => saveRepeat(db, savePriority(db, db.prepare(`
    INSERT INTO cards (list_id, title, description, due_date, position)
    SELECT lists.id, ?, ?, ?, COALESCE(MAX(cards.position), -1) + 1
    FROM lists LEFT JOIN cards ON lists.id = cards.list_id
    WHERE lists.board_id = ? AND lists.id = ?
    GROUP BY lists.id
    RETURNING id, list_id, title, description, due_date
  `).get(title, details.description ?? '', details.due_date ?? null, board.id, listId), details.priority), details.repeat));
  if (!card) throw new ActionError(404, 'List unavailable.');
  recordActivity(db, board.id, user, 'Created card', card.title);
  return card;
}

module.exports = {
  ActionError, findBoard, requireWriter, cleanTitle, validDate, checkDetails, createBoard, createList, createCard,
};
