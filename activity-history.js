// This is a board activity feed, not a tamper-proof audit log. Keep only
// non-sensitive event summaries and preserve the actor if they leave the board.
function recordActivity(db, boardId, actorId, action, subject) {
  db.prepare(`INSERT INTO board_activity (board_id, actor_id, action, subject)
    VALUES (?, ?, ?, ?)`).run(boardId, actorId, action, String(subject ?? '').slice(0, 500));
  // Retain the latest 200 events per board to keep the feed bounded.
  db.prepare(`DELETE FROM board_activity WHERE board_id = ? AND id <
    COALESCE((SELECT id FROM board_activity WHERE board_id = ? ORDER BY id DESC LIMIT 1 OFFSET 199), 0)`)
    .run(boardId, boardId);
}

function activityRoutes(router) {
  router.get('/:id/activity', (req, res) => {
    const rows = req.app.locals.db.prepare(`
      SELECT a.id, a.action, a.subject, a.created_at,
        CASE WHEN a.action = 'Returned card' THEN 'Tack' ELSE u.email END AS actor
      FROM board_activity a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.board_id = ? ORDER BY a.id DESC LIMIT 100
    `).all(req.board.id);
    res.json(rows);
  });
}

module.exports = { recordActivity, activityRoutes };
