const { test, expect } = require('@playwright/test');

// Stands in for Chrome's recognizer, which needs a microphone and Google's servers.
function fakeRecognition() {
  window.webkitSpeechRecognition = window.SpeechRecognition = class {
    start() { window.voice = this; }
    abort() { this.onerror({ error: 'aborted' }); this.onend(); }
  };
  window.hear = (transcripts, isFinal = true) => {
    const result = Object.assign(transcripts.map(transcript => ({ transcript })), { isFinal });
    window.voice.onresult({ results: [result] });
  };
}

async function account(page, name) {
  const data = { email: name + '@example.org', password: 'sample test password' };
  await page.request.post('/api/register', { data });
  await page.request.post('/api/login', { data });
}

async function openBoard(page, name) {
  await page.addInitScript(fakeRecognition);
  await account(page, name);
  const board = await (await page.request.post('/api/boards', { data: { title: 'Voice board' } })).json();
  for (const title of ['To Do', 'Done']) {
    await page.request.post(`/api/boards/${board.id}/lists`, { data: { title } });
  }
  await page.goto('/dashboard?board=' + board.id);
  await expect(page.locator('#voice')).toBeVisible();
  return board;
}

async function speak(page, ...transcripts) {
  await page.locator('#voice').click();
  await expect(page.locator('#voice')).toHaveText('Stop listening');
  await page.evaluate(words => window.hear(words), transcripts);
}

test('a spoken command adds a card, and undo removes it even after a move', async ({ page }) => {
  const board = await openBoard(page, 'voice-add');
  const status = page.locator('#voice-status');
  const todo = page.locator('article').filter({ has: page.getByRole('heading', { name: 'To Do' }) });

  await page.locator('#voice').click();
  await page.evaluate(() => window.hear(['add mi'], false));
  await expect(status).toHaveText('Listening… add mi');
  await page.evaluate(() => window.hear(['add milk to to do']));
  await expect(status).toHaveText('Added “milk” to To Do.');
  await expect(todo.locator('.stack')).toContainText('milk');
  await expect(page.locator('#voice')).toHaveText('Voice');

  const path = `/api/boards/${board.id}`;
  const [card] = await (await page.request.get(path + '/cards')).json();
  const done = (await (await page.request.get(path + '/lists')).json())[1];
  await page.request.post(`${path}/lists/${card.list_id}/cards/${card.id}/move`, { data: { destination: done.id, before: null } });
  await page.locator('#voice-undo').click();
  await expect(status).toHaveText('Removed “milk”.');
  await expect(page.locator('#voice-undo')).toBeHidden();
  await expect(page.locator('.stack > div')).toHaveCount(0);

  await speak(page, 'at eggs to dun', 'add eggs to done');
  await expect(status).toHaveText('Added “eggs” to Done.');

  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});

test('voice explains problems without adding anything', async ({ page }) => {
  const board = await openBoard(page, 'voice-errors');
  const status = page.locator('#voice-status');
  await speak(page, 'add milk to groceries');
  await expect(status).toHaveText('Heard “add milk to groceries”. I couldn’t match a list. This board has: To Do, Done.');

  await page.locator('#voice').click();
  await page.evaluate(() => { window.voice.onerror({ error: 'not-allowed' }); window.voice.onend(); });
  await expect(status).toContainText('Microphone access is blocked.');

  await page.locator('#voice').click();
  await page.evaluate(() => window.voice.onend());
  await expect(status).toContainText('I didn’t hear anything.');

  await page.locator('#voice').click();
  await page.locator('#voice').click();
  await expect(status).toHaveText('Canceled.');
  await page.evaluate(() => window.hear(['add milk to done']));
  await expect(status).toHaveText('Canceled.');
  expect(await (await page.request.get(`/api/boards/${board.id}/cards`)).json()).toEqual([]);
});

test('voice is hidden from viewers, on My boards and without browser support', async ({ page, browser, baseURL }) => {
  const viewer = await browser.newPage({ baseURL });
  await viewer.addInitScript(fakeRecognition);
  await account(viewer, 'voice-viewer');
  const board = await openBoard(page, 'voice-owner');
  await page.request.post(`/api/boards/${board.id}/members`, { data: { email: 'voice-viewer@example.org', role: 'viewer' } });
  await viewer.goto('/dashboard');
  await viewer.getByText('Accept').click();
  await expect(viewer.getByRole('link', { name: 'Voice board' })).toBeVisible();
  await expect(viewer.locator('#voice')).toBeHidden();
  await viewer.goto('/dashboard?board=' + board.id);
  await expect(viewer.locator('#role')).toHaveText('viewer');
  await expect(viewer.getByRole('heading', { name: 'To Do' })).toBeVisible();
  await expect(viewer.locator('#voice')).toBeHidden();
  await viewer.close();

  await page.addInitScript(() => { window.SpeechRecognition = window.webkitSpeechRecognition = undefined; });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'To Do' })).toBeVisible();
  await expect(page.locator('#voice')).toBeHidden();
});
