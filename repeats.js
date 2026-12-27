const { recordActivity } = require('./activity-history');

// Calendar days are YYYY-MM-DD strings, calculated in UTC so daylight saving cannot shift them.
const dayString = date => date.toISOString().slice(0, 10);

function today(timeZone, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// The first matching day strictly after the given one.
function nextDate({ frequency, day }, after) {
  const date = new Date(after + 'T00:00:00Z');
  if (frequency === 'daily') date.setUTCDate(date.getUTCDate() + 1);
  if (frequency === 'weekly') date.setUTCDate(date.getUTCDate() + ((day - date.getUTCDay() + 7) % 7 || 7));
  if (frequency === 'monthly') {
    const inMonth = offset => {
      const year = date.getUTCFullYear();
      const month = date.getUTCMonth() + offset;
      const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
      return dayString(new Date(Date.UTC(year, month, Math.min(day, last))));
    };
    const current = inMonth(0);
    return current > after ? current : inMonth(1);
  }
  return dayString(date);
}

function validTimeZone(value) {
  if (typeof value !== 'string' || !value || value.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; }
  catch { return false; }
}

function validRepeat(repeat) {
  if (repeat === null) return true;
  if (typeof repeat !== 'object' || !validTimeZone(repeat.time_zone)) return false;
  const { frequency, day } = repeat;
  if (frequency === 'daily') return day === undefined || day === null;
  if (!Number.isInteger(day)) return false;
  return frequency === 'weekly' ? day >= 0 && day <= 6 : frequency === 'monthly' && day >= 1 && day <= 31;
}

function validateRepeat(req, res, next) {
  const repeat = req.body?.repeat;
  if (repeat === undefined) return next();
  if (!validRepeat(repeat)) return res.status(400).json({ error: 'Choose a valid repeat.' });
  const list = repeat?.list_id;
  if (list !== undefined && list !== null && (!Number.isSafeInteger(list) ||
      !req.app.locals.db.prepare('SELECT 1 FROM lists WHERE id = ? AND board_id = ?').get(list, req.board.id))) {
    return res.status(400).json({ error: 'Choose a return list on this board.' });
  }
  next();
}

function loadRepeat(db, card) {
  const repeat = db.prepare('SELECT frequency, day, list_id, next_date FROM card_repeats WHERE card_id = ?').get(card.id);
  if (repeat) card.repeat = repeat;
  return card;
}

// Runs inside the card save transaction. An omitted repeat stays as it is; null turns it off.
function saveRepeat(db, card, repeat, now = new Date()) {
  if (!card) return card;
  if (repeat === null) db.prepare('DELETE FROM card_repeats WHERE card_id = ?').run(card.id);
  else if (repeat) {
    const { frequency, day = null, time_zone } = repeat;
    const list = repeat.list_id ?? card.list_id;
    const saved = db.prepare('SELECT frequency, day FROM card_repeats WHERE card_id = ?').get(card.id);
    if (saved && saved.frequency === frequency && saved.day === day) {
      // Other edits, perhaps from another time zone, must not reschedule the card.
      db.prepare('UPDATE card_repeats SET list_id = ? WHERE card_id = ?').run(list, card.id);
    } else {
      db.prepare(`INSERT INTO card_repeats(card_id, frequency, day, list_id, time_zone, next_date)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(card_id) DO UPDATE SET frequency = excluded.frequency,
        day = excluded.day, list_id = excluded.list_id, time_zone = excluded.time_zone, next_date = excluded.next_date`)
        .run(card.id, frequency, day, list, time_zone, nextDate(repeat, today(time_zone, now)));
    }
  }
  return loadRepeat(db, card);
}

function returnCard(db, rule, current) {
  // After downtime, use the latest missed day and return only once.
  let day = rule.next_date;
  let next = nextDate(rule, day);
  while (next <= current) { day = next; next = nextDate(rule, day); }
  db.exec('BEGIN');
  try {
    db.prepare(`UPDATE cards SET list_id = :list,
      position = (SELECT COALESCE(MAX(position), -1) + 1 FROM cards WHERE list_id = :list AND id <> :card),
      due_date = CASE WHEN due_date IS NULL THEN NULL ELSE :day END WHERE id = :card`)
      .run({ list: rule.return_list, card: rule.card_id, day });
    db.prepare('UPDATE card_task_details SET archived = 0 WHERE card_id = ?').run(rule.card_id);
    db.prepare('UPDATE checklist_items SET completed = 0 WHERE card_id = ?').run(rule.card_id);
    db.prepare('UPDATE card_repeats SET next_date = ? WHERE card_id = ?').run(next, rule.card_id);
    recordActivity(db, rule.board_id, null, 'Returned card', rule.title);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Returns the ids of the boards that changed.
function returnDueCards(db, now = new Date()) {
  const boards = new Set();
  // No time zone is more than 14 hours ahead of UTC, so later dates cannot be due yet.
  const latest = dayString(new Date(now.getTime() + 14 * 3600000));
  const rules = db.prepare(`SELECT r.*, COALESCE(r.list_id, c.list_id) AS return_list, c.title, l.board_id
    FROM card_repeats r JOIN cards c ON c.id = r.card_id JOIN lists l ON l.id = c.list_id
    WHERE r.next_date <= ? ORDER BY r.next_date, r.card_id`).all(latest);
  for (const rule of rules) {
    try {
      const current = today(rule.time_zone, now);
      if (rule.next_date > current) continue;
      returnCard(db, rule, current);
      boards.add(rule.board_id);
    } catch (error) {
      // One bad card must not stop the others or the server.
      console.error(`Could not return card ${rule.card_id}:`, error);
    }
  }
  return boards;
}

function startRepeats(db, onReturn, interval = 60000) {
  const check = () => {
    try { for (const board of returnDueCards(db)) onReturn(board); }
    catch (error) { console.error('Could not check recurring cards:', error); }
  };
  check();
  const timer = setInterval(check, interval);
  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { today, nextDate, validRepeat, validateRepeat, loadRepeat, saveRepeat, returnDueCards, startRepeats };
