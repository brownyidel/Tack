const { attachLive, watchChanges, boardAudience } = require('./live');
const { startRepeats } = require('./repeats');
const { register } = require('./register');
const openDatabase = require('./database');
const parsePort = require('./port');
const ai = require('./ai');
const express = require('express');
const path = require('node:path');

const app = express();
app.use(express.json({ limit: '48kb' }));
app.post('/api/register', register);
require('./auth').routes(app);
app.use('/api/tasks', require('./auth').requireUser, require('./tasks').explorer);
app.use('/api/notifications', require('./auth').requireUser, require('./notifications'));
app.use('/api/chat', require('./auth').requireUser, require('./chat'));
app.use('/api/ai', require('./auth').requireUser, ai.router);
app.use('/api/boards', require('./auth').requireUser, watchChanges, require('./boards'));
app.use((err, req, res, next) => {
  const status = err.status === 400 || err.status === 413 ? err.status : 500;
  res.status(status).json({ error: status === 500 ? 'Request failed.' : 'Invalid request.' });
});
app.use(express.static(path.join(__dirname, 'public')));

function start(aiModel) {
  const port = parsePort(process.env.PORT);
  const db = openDatabase(process.env.TACK_DB);
  app.locals.db = db;
  app.locals.aiModel = aiModel;
  const server = app.listen(port, '127.0.0.1', () => {
    console.log(`Tack is running at http://127.0.0.1:${port}`);
  });
  app.locals.publish = attachLive(server, db);
  const stopRepeats = startRepeats(db, board => {
    app.locals.publish(new Set(boardAudience(db, board)), { type: 'content', board });
  });
  server.on('close', () => { stopRepeats(); db.close(); });
}

if (require.main === module) {
  try {
    process.loadEnvFile(path.join(__dirname, '.env'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const model = ai.configuredModel();
  console.log(model ? 'AI assistant is on.' : 'AI assistant is off. Add ANTHROPIC_API_KEY to .env to turn it on.');
  start(model);
}

module.exports = app;
module.exports.start = start;
