const router = require('express').Router();
const { roster } = require('./assignments');
const { commentText } = require('./comments');
const { boardAudience } = require('./live');
const { visibleBoards } = require('./members');
const { mentionedMembers } = require('./mentions');

const pageSize = 50;
const burst = { messages: 20, period: 10000 };

const messageColumns = `
  SELECT m.id, m.body, m.created_at, m.author_id, m.client_id, u.email AS author,
    EXISTS (SELECT 1 FROM chat_mentions cm WHERE cm.message_id = m.id AND cm.recipient = :user) AS mentions_me
  FROM chat_messages m LEFT JOIN users u ON u.id = m.author_id
`;

function present({ author_id, client_id, mentions_me, ...message }, user) {
  const mine = author_id === user;
  return { ...message, mine, mentions_me: !!mentions_me, ...(mine && { client_id }) };
}

function lastRead(db, board, user) {
  return db.prepare('SELECT last_read FROM chat_reads WHERE board_id = ? AND user_id = ?')
    .get(board, user)?.last_read ?? 0;
}

function publish(req, users, event) {
  req.app.locals.publish?.(new Set(users), event, req.get('X-Tack-Connection'));
}

function transaction(db, run) {
  db.exec('BEGIN');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function requireWriter(req, res, next) {
  if (req.board.role !== 'viewer') return next();
  res.status(403).json({ error: 'This board is read-only.' });
}

const cursor = value => typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : null;

// Your own messages never count as unread.
router.get('/unread', (req, res) => {
  res.json(req.app.locals.db.prepare(`
    SELECT v.id AS board, count(m.id) AS unread
    FROM (${visibleBoards}) v
    JOIN chat_messages m ON m.board_id = v.id AND m.author_id IS NOT :user
      AND m.id > COALESCE((SELECT last_read FROM chat_reads WHERE board_id = v.id AND user_id = :user), 0)
    GROUP BY v.id
  `).all({ user: req.user.id }));
});

router.param('id', (req, res, next, id) => {
  req.board = req.app.locals.db.prepare(visibleBoards + ' AND b.id = :id').get({ user: req.user.id, id });
  if (!req.board) return res.status(404).json({ error: 'Board unavailable.' });
  next();
});

// By default return the latest page. "before" pages back; "after" catches up.
router.get('/:id/messages', (req, res) => {
  const { before, after } = req.query;
  if ((before !== undefined && after !== undefined) ||
      [before, after].some(value => value !== undefined && cursor(value) === null)) {
    return res.status(400).json({ error: 'Invalid request.' });
  }
  const db = req.app.locals.db;
  const forward = after !== undefined;
  const rows = db.prepare(messageColumns + `
    WHERE m.board_id = :board AND m.id ${forward ? '>' : '<'} :from
    ORDER BY m.id ${forward ? 'ASC' : 'DESC'} LIMIT :limit
  `).all({
    user: req.user.id, board: req.board.id, limit: pageSize + 1,
    from: forward ? cursor(after) : cursor(before) ?? Number.MAX_SAFE_INTEGER,
  });
  const more = rows.length > pageSize;
  if (more) rows.pop();
  if (!forward) rows.reverse();
  res.json({
    can_post: req.board.role !== 'viewer',
    last_read: lastRead(db, req.board.id, req.user.id),
    more,
    messages: rows.map(row => present(row, req.user.id)),
  });
});

router.post('/:id/messages', requireWriter, (req, res) => {
  const body = commentText(req.body?.body);
  const clientId = req.body?.client_id;
  if (!body) return res.status(400).json({ error: 'Enter a message of 1–2,000 characters.' });
  if (typeof clientId !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(clientId)) {
    return res.status(400).json({ error: 'Invalid request.' });
  }
  const db = req.app.locals.db;
  const user = req.user.id;
  // A retry after a lost response returns the message that was already saved.
  const saved = db.prepare(messageColumns + 'WHERE m.author_id = :user AND m.board_id = :board AND m.client_id = :client')
    .get({ user, board: req.board.id, client: clientId });
  if (saved) return res.json(present(saved, user));

  const earlier = db.prepare('SELECT created_at FROM chat_messages WHERE author_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?')
    .get(user, burst.messages - 1);
  if (earlier && Date.now() - Date.parse(earlier.created_at) < burst.period) {
    res.set('Retry-After', String(burst.period / 1000));
    return res.status(429).json({ error: 'You are sending messages too quickly. Wait a few seconds.' });
  }

  const { message, mentioned } = transaction(db, () => {
    const message = db.prepare(`
      INSERT INTO chat_messages (board_id, author_id, client_id, body) VALUES (?, ?, ?, ?)
      RETURNING id, body, created_at, author_id, client_id
    `).get(req.board.id, user, clientId, body);
    const mentioned = mentionedMembers(body, roster(db, req.board.id), user);
    const insert = db.prepare('INSERT INTO chat_mentions (message_id, recipient) VALUES (?, ?)');
    for (const member of mentioned) insert.run(message.id, member);
    return { message, mentioned };
  });
  publish(req, boardAudience(db, req.board.id), { type: 'chat', board: req.board.id });
  if (mentioned.length) publish(req, mentioned, { type: 'notifications' });
  res.status(201).json(present({ ...message, author: req.user.email }, user));
});

router.delete('/:id/messages/:messageId', requireWriter, (req, res) => {
  const db = req.app.locals.db;
  const id = cursor(req.params.messageId);
  const mentioned = db.prepare('SELECT recipient FROM chat_mentions WHERE message_id = ?').all(id)
    .map(row => row.recipient);
  const result = db.prepare('DELETE FROM chat_messages WHERE id = ? AND board_id = ? AND author_id = ?')
    .run(id, req.board.id, req.user.id);
  if (!result.changes) return res.status(404).json({ error: 'Message unavailable.' });
  publish(req, boardAudience(db, req.board.id), { type: 'chat', board: req.board.id, deleted: id });
  if (mentioned.length) publish(req, mentioned, { type: 'notifications' });
  res.sendStatus(204);
});

// Viewers can mark messages read too. The position only moves forward.
router.post('/:id/read', (req, res) => {
  const last = req.body?.last;
  if (!Number.isSafeInteger(last) || last < 0) return res.status(400).json({ error: 'Invalid request.' });
  const db = req.app.locals.db;
  const user = req.user.id;
  transaction(db, () => {
    const { newest } = db.prepare('SELECT COALESCE(MAX(id), 0) AS newest FROM chat_messages WHERE board_id = ?')
      .get(req.board.id);
    db.prepare(`
      INSERT INTO chat_reads (board_id, user_id, last_read) VALUES (?, ?, ?)
      ON CONFLICT(board_id, user_id) DO UPDATE SET last_read = MAX(last_read, excluded.last_read)
    `).run(req.board.id, user, Math.min(last, newest));
    db.prepare(`
      UPDATE chat_mentions SET unread = 0 WHERE recipient = ? AND unread = 1 AND message_id <= ?
        AND message_id IN (SELECT id FROM chat_messages WHERE board_id = ?)
    `).run(user, last, req.board.id);
  });
  publish(req, [user], { type: 'chat-read', board: req.board.id, last: lastRead(db, req.board.id, user) });
  res.sendStatus(204);
});

module.exports = router;
