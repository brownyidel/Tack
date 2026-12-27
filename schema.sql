CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS boards (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS boards_by_owner ON boards(owner_id);

CREATE TABLE IF NOT EXISTS lists (
  id INTEGER PRIMARY KEY,
  board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0)
) STRICT;

CREATE INDEX IF NOT EXISTS lists_by_board ON lists(board_id, position);

CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY,
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  due_date TEXT,
  position INTEGER NOT NULL CHECK (position >= 0)
) STRICT;

CREATE INDEX IF NOT EXISTS cards_by_list ON cards(list_id, position);

CREATE TABLE IF NOT EXISTS labels (
  id INTEGER PRIMARY KEY,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  UNIQUE (card_id, name)
) STRICT;

CREATE TABLE IF NOT EXISTS checklist_items (
  id INTEGER PRIMARY KEY,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
  position INTEGER NOT NULL CHECK (position >= 0)
) STRICT;

CREATE INDEX IF NOT EXISTS items_by_card ON checklist_items(card_id, position);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS board_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('editor','viewer')),
  accepted INTEGER NOT NULL DEFAULT 0 CHECK (accepted IN (0,1)),
  UNIQUE(board_id, user_id)
) STRICT;
CREATE INDEX IF NOT EXISTS member_boards ON board_members(user_id, accepted);

CREATE TABLE IF NOT EXISTS card_assignments (
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (card_id, user_id)
) STRICT;

CREATE TRIGGER IF NOT EXISTS clear_member_assignments
AFTER DELETE ON board_members WHEN OLD.accepted = 1
BEGIN
  DELETE FROM card_assignments
  WHERE user_id = OLD.user_id AND card_id IN (
    SELECT c.id FROM cards c JOIN lists l ON l.id = c.list_id WHERE l.board_id = OLD.board_id
  );
END;

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX IF NOT EXISTS comments_by_card ON comments(card_id, id);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor INTEGER REFERENCES users(id) ON DELETE SET NULL,
  board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  card_id INTEGER REFERENCES cards(id) ON DELETE CASCADE,
  comment_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('invite','assignment','comment')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unread INTEGER NOT NULL DEFAULT 1 CHECK(unread IN (0,1))
) STRICT;
CREATE INDEX IF NOT EXISTS user_notifications ON notifications(recipient, id);

CREATE TRIGGER IF NOT EXISTS notify_invitee AFTER INSERT ON board_members
WHEN NEW.accepted = 0
BEGIN
  INSERT INTO notifications(recipient, actor, board_id, kind)
    SELECT NEW.user_id, owner_id, id, 'invite' FROM boards WHERE id = NEW.board_id;
END;

CREATE TRIGGER IF NOT EXISTS resolve_invitation AFTER UPDATE OF accepted ON board_members
WHEN NEW.accepted = 1
BEGIN
  DELETE FROM notifications WHERE recipient = NEW.user_id AND board_id = NEW.board_id AND kind = 'invite';
END;

CREATE TRIGGER IF NOT EXISTS remove_member_alerts AFTER DELETE ON board_members
BEGIN
  DELETE FROM notifications WHERE recipient = OLD.user_id AND board_id = OLD.board_id;
END;

CREATE TRIGGER IF NOT EXISTS notify_comment AFTER INSERT ON comments
BEGIN
  INSERT INTO notifications(recipient, actor, board_id, card_id, comment_id, kind)
    SELECT participants.user_id, NEW.author_id, l.board_id, NEW.card_id, NEW.id, 'comment'
    FROM cards c JOIN lists l ON l.id = c.list_id
    JOIN (
      SELECT id AS board_id, owner_id AS user_id FROM boards
      UNION ALL SELECT board_id, user_id FROM board_members WHERE accepted = 1
    ) participants ON participants.board_id = l.board_id
    WHERE c.id = NEW.card_id AND participants.user_id <> NEW.author_id;
END;

-- Include invitations already pending when notifications were introduced.
INSERT INTO notifications(recipient, actor, board_id, kind)
SELECT m.user_id, b.owner_id, m.board_id, 'invite'
FROM board_members m JOIN boards b ON b.id = m.board_id
WHERE m.accepted = 0 AND NOT EXISTS (
  SELECT 1 FROM notifications n WHERE n.recipient = m.user_id AND n.board_id = m.board_id AND n.kind = 'invite'
);

CREATE TABLE IF NOT EXISTS board_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  subject TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX IF NOT EXISTS board_activity_recent ON board_activity(board_id, id DESC);

CREATE TABLE IF NOT EXISTS card_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  uploader INTEGER REFERENCES users(id) ON DELETE SET NULL,
  filename TEXT NOT NULL CHECK(length(filename) BETWEEN 1 AND 180),
  content BLOB NOT NULL CHECK(length(content) BETWEEN 1 AND 5242880),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX IF NOT EXISTS attachments_by_card ON card_attachments(card_id, id);

-- A mention annotates the existing comment notification for that recipient.
-- The original notification kind stays 'comment', preserving old databases
-- and avoiding duplicate alert counts. Both tables cascade on deleted comments.
CREATE TABLE IF NOT EXISTS comment_mentions (
  comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  recipient INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (comment_id, recipient)
) STRICT;

CREATE TRIGGER IF NOT EXISTS remove_member_mentions AFTER DELETE ON board_members
BEGIN
  DELETE FROM comment_mentions WHERE recipient = OLD.user_id AND comment_id IN (
    SELECT cm.id FROM comments cm JOIN cards c ON c.id = cm.card_id
    JOIN lists l ON l.id = c.list_id WHERE l.board_id = OLD.board_id
  );
END;

-- Optional account details retain compatibility with existing users.
CREATE TABLE IF NOT EXISTS account_profiles (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL DEFAULT '' CHECK(length(display_name) <= 40),
  avatar_color TEXT NOT NULL DEFAULT 'blue' CHECK(avatar_color IN ('blue','violet','teal','rose','amber','slate'))
) STRICT;
CREATE TABLE IF NOT EXISTS account_recovery (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE
) STRICT;
CREATE TABLE IF NOT EXISTS account_attempts (
  attempt_key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS account_attempt_expiry ON account_attempts(expires_at);

-- Optional task attributes preserve old card rows on upgrade.
CREATE TABLE IF NOT EXISTS card_task_details (
  card_id INTEGER PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
  priority TEXT NOT NULL DEFAULT 'none' CHECK(priority IN ('none','low','medium','high','urgent')),
  archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))
) STRICT;
CREATE INDEX IF NOT EXISTS tasks_by_archive ON card_task_details(archived, card_id);
CREATE INDEX IF NOT EXISTS assignments_by_user ON card_assignments(user_id, card_id);

-- Private contact details extend accounts without rewriting older user rows.
CREATE TABLE IF NOT EXISTS account_contact_details (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  first_name TEXT NOT NULL DEFAULT '' CHECK(length(first_name) <= 60),
  last_name TEXT NOT NULL DEFAULT '' CHECK(length(last_name) <= 60),
  phone TEXT NOT NULL DEFAULT '' CHECK(length(phone) <= 32)
) STRICT;

-- Board chat. Ids never repeat, so they double as the live sync and read cursor.
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  client_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (author_id, board_id, client_id)
) STRICT;
CREATE INDEX IF NOT EXISTS chat_by_board ON chat_messages(board_id, id);
CREATE INDEX IF NOT EXISTS chat_by_author ON chat_messages(author_id, id);

-- Chat mentions keep their own unread flag because the notifications table
-- only permits card and invitation alerts. The bell combines both.
CREATE TABLE IF NOT EXISTS chat_mentions (
  message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  recipient INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  unread INTEGER NOT NULL DEFAULT 1 CHECK(unread IN (0,1)),
  PRIMARY KEY (message_id, recipient)
) STRICT;
CREATE INDEX IF NOT EXISTS chat_mentions_by_user ON chat_mentions(recipient, message_id);

CREATE TABLE IF NOT EXISTS chat_reads (
  board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read INTEGER NOT NULL,
  PRIMARY KEY (board_id, user_id)
) STRICT;

-- New members can read the history without starting with an unread backlog.
CREATE TRIGGER IF NOT EXISTS start_member_chat AFTER UPDATE OF accepted ON board_members
WHEN NEW.accepted = 1 AND OLD.accepted = 0
BEGIN
  DELETE FROM chat_reads WHERE board_id = NEW.board_id AND user_id = NEW.user_id;
  INSERT INTO chat_reads (board_id, user_id, last_read)
    SELECT NEW.board_id, NEW.user_id, COALESCE(MAX(id), 0) FROM chat_messages WHERE board_id = NEW.board_id;
END;

CREATE TRIGGER IF NOT EXISTS clear_member_chat AFTER DELETE ON board_members
BEGIN
  DELETE FROM chat_reads WHERE board_id = OLD.board_id AND user_id = OLD.user_id;
  DELETE FROM chat_mentions WHERE recipient = OLD.user_id
    AND message_id IN (SELECT id FROM chat_messages WHERE board_id = OLD.board_id);
END;

-- Recurring cards. next_date is a calendar day in time_zone. If the return list
-- is deleted, the card comes back in whichever list it is in.
CREATE TABLE IF NOT EXISTS card_repeats (
  card_id INTEGER PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
  frequency TEXT NOT NULL CHECK(frequency IN ('daily','weekly','monthly')),
  day INTEGER,
  list_id INTEGER REFERENCES lists(id) ON DELETE SET NULL,
  time_zone TEXT NOT NULL,
  next_date TEXT NOT NULL,
  CHECK(CASE frequency WHEN 'daily' THEN day IS NULL
    WHEN 'weekly' THEN day IS NOT NULL AND day BETWEEN 0 AND 6
    ELSE day IS NOT NULL AND day BETWEEN 1 AND 31 END)
) STRICT;
CREATE INDEX IF NOT EXISTS repeats_by_date ON card_repeats(next_date);
CREATE INDEX IF NOT EXISTS repeats_by_list ON card_repeats(list_id);
