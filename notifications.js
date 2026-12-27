const router = require('express').Router();

router.get('/', (req, res) => {
  const db = req.app.locals.db;
  const rows = db.prepare(`
    SELECT id, kind, created_at, unread, board_id, card_id, actor, board, card FROM (
    SELECT n.id, n.id AS position, CASE WHEN n.kind = 'comment' AND EXISTS (
        SELECT 1 FROM comment_mentions cm WHERE cm.comment_id = n.comment_id AND cm.recipient = n.recipient
      ) THEN 'mention' ELSE n.kind END AS kind, n.created_at, n.unread, n.board_id, n.card_id,
      u.email AS actor, b.title AS board, c.title AS card
    FROM notifications n
    JOIN boards b ON b.id = n.board_id
    LEFT JOIN users u ON u.id = n.actor
    LEFT JOIN cards c ON c.id = n.card_id
    WHERE n.recipient = :user
    UNION ALL
    SELECT 'chat-' || m.id, m.id, 'chat-mention', m.created_at, cm.unread, m.board_id, NULL,
      u.email, b.title, NULL
    FROM chat_mentions cm
    JOIN chat_messages m ON m.id = cm.message_id
    JOIN boards b ON b.id = m.board_id
    LEFT JOIN users u ON u.id = m.author_id
    WHERE cm.recipient = :user
    ) ORDER BY created_at DESC, position DESC LIMIT 50
  `).all({ user: req.user.id });
  const { unread } = db.prepare(`
    SELECT (SELECT count(*) FROM notifications WHERE recipient = :user AND unread = 1)
      + (SELECT count(*) FROM chat_mentions WHERE recipient = :user AND unread = 1) AS unread
  `).get({ user: req.user.id });
  res.set('Cache-Control', 'no-store').json({ unread, items: rows });
});

router.patch('/:id/read', (req, res) => {
  const db = req.app.locals.db;
  if (req.params.id === 'all') {
    db.prepare('UPDATE notifications SET unread = 0 WHERE recipient = ? AND unread = 1').run(req.user.id);
    db.prepare('UPDATE chat_mentions SET unread = 0 WHERE recipient = ? AND unread = 1').run(req.user.id);
  } else {
    const mention = /^chat-(\d{1,15})$/.exec(req.params.id);
    const result = mention
      ? db.prepare('UPDATE chat_mentions SET unread = 0 WHERE message_id = ? AND recipient = ?').run(mention[1], req.user.id)
      : db.prepare('UPDATE notifications SET unread = 0 WHERE id = ? AND recipient = ?').run(req.params.id, req.user.id);
    if (!result.changes) return res.status(404).json({ error: 'Notification unavailable.' });
  }
  req.app.locals.publish?.(new Set([req.user.id]), { type: 'notifications' }, req.get('X-Tack-Connection'));
  res.sendStatus(204);
});

module.exports = router;
