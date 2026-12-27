const { randomBytes, createHash } = require('node:crypto');
const { parseCookie } = require('cookie');
const bcrypt = require('bcryptjs');
const path = require('node:path');

const week = 7 * 24 * 60 * 60 * 1000;
const options = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' };
const dummyHash = bcrypt.hashSync(randomBytes(32).toString('hex'), 12);

function digest(token) {
  return createHash('sha256').update(token).digest('hex');
}

function sessionKey(req) {
  return digest(parseCookie(req.headers.cookie || '').tack || '');
}

async function login(req, res) {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string' || bcrypt.truncates(password)) {
    return res.status(400).json({ error: 'Check your email and password.' });
  }
  const db = req.app.locals.db;
  const user = db.prepare('SELECT id, password_hash FROM users WHERE email = ?')
    .get(email.trim().toLowerCase());
  const matches = await bcrypt.compare(password, user?.password_hash || dummyHash);
  // A password change during the bcrypt check must not recreate a revoked session.
  const current = user && db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
  if (!user || !matches || current?.password_hash !== user.password_hash) {
    return res.status(401).json({ error: 'Incorrect email or password.' });
  }

  const token = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessions WHERE expires_at <= ? OR token_hash = ?')
    .run(Date.now(), sessionKey(req));
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(digest(token), user.id, Date.now() + week);
  res.cookie('tack', token, { ...options, maxAge: week }).json({ ok: true });
}

function sessionUser(db, key) {
  return db.prepare(`
    SELECT users.id, users.email FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE token_hash = ? AND expires_at > ?
  `).get(key, Date.now());
}

function requireUser(req, res, next) {
  res.set('Cache-Control', 'no-store');
  req.user = sessionUser(req.app.locals.db, sessionKey(req));
  if (req.user) return next();
  if (req.path === '/dashboard' || req.path === '/account') return res.redirect('/login');
  res.sendStatus(401);
}

function clearSessionCookie(res) {
  return res.clearCookie('tack', options);
}

function logout(req, res) {
  req.app.locals.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sessionKey(req));
  clearSessionCookie(res).redirect(303, '/login');
}

function routes(app) {
  app.post('/api/login', login);
  app.post('/logout', logout);
  app.get('/api/me', requireUser, (req, res) => res.json(req.user));
  app.get('/dashboard', requireUser, (req, res) => res.sendFile(path.join(__dirname, 'dashboard.html')));
  app.get('/login', (req, res) => res.sendFile(path.join(__dirname, 'public/index.html')));
  require('./account').routes(app);
}

module.exports = { routes, sessionKey, sessionUser, requireUser, clearSessionCookie };
