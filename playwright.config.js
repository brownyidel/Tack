const { defineConfig } = require('@playwright/test');

const baseURL = 'http://127.0.0.1:4173';

module.exports = defineConfig({
  testDir: './e2e',
  use: { baseURL, channel: 'chrome' },
  webServer: {
    command: 'node e2e/server.js',
    env: { PORT: '4173', TACK_DB: ':memory:' },
    url: baseURL,
    reuseExistingServer: false,
  },
});
