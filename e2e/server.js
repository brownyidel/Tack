// Starts Tack for browser tests with the fake model. It never reads .env.
const { start } = require('../server');
const { scripted, party } = require('./fake-model');

start(scripted(...party));
