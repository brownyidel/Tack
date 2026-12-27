const { test, expect } = require('@playwright/test');

async function team(browser, baseURL, name, { viewport, helper = false } = {}) {
  const pages = {};
  for (const role of ['owner', 'editor', 'viewer', ...(helper ? ['helper'] : [])]) {
    const page = await browser.newPage({ baseURL, viewport });
    const data = { email: name + '-' + role + '@example.org', password: 'sample test password' };
    await page.request.post('/api/register', { data });
    await page.request.post('/api/login', { data });
    pages[role] = page;
  }
  const post = async (path, data) => (await pages.owner.request.post(path, { data })).json();
  const board = await post('/api/boards', { title: name + ' board' });
  for (const role of Object.keys(pages).slice(1)) {
    const invitation = await post('/api/boards/' + board.id + '/members', {
      email: name + '-' + role + '@example.org', role: role === 'viewer' ? 'viewer' : 'editor',
    });
    await pages[role].request.post('/api/boards/invitations/' + invitation.id, { data: { decision: 'accept' } });
  }
  const open = async page => {
    await page.goto('/dashboard?board=' + board.id);
    await expect(page.locator('#live-state')).toHaveText('Live');
    await expect(page.locator('#open-chat')).toBeVisible();
  };
  let sent = 0;
  const say = (page, body) => page.request.post('/api/chat/' + board.id + '/messages', { data: { body, client_id: 'e2e-client-' + ++sent } });
  const close = async () => { for (const page of Object.values(pages)) await page.close(); };
  return { ...pages, board, open, say, close };
}

test('live messages, typing, mentions and unread counts work across accounts', async ({ browser, baseURL }) => {
  const { owner, editor, viewer, board, open, close } = await team(browser, baseURL, 'chat');
  for (const page of [owner, editor]) await open(page);
  await viewer.goto('/dashboard');
  await expect(viewer.locator('#live-state')).toHaveText('Live');
  await owner.locator('#open-chat').click();
  await expect(owner.locator('#chat-empty')).toBeVisible();
  await expect(owner.locator('#chat-message')).toBeFocused();
  await editor.locator('#open-chat').click();
  await expect(editor.locator('#chat-message')).toBeFocused();

  await owner.keyboard.type('Hello');
  await expect(editor.locator('#chat-typing')).toHaveText('chat-owner@example.org is typing…');
  await expect(owner.locator('#chat-typing')).toHaveText('');
  await owner.keyboard.press('Shift+Enter');
  await owner.keyboard.type('<b>team</b>');
  await owner.keyboard.press('Enter');
  await expect(editor.locator('.chat-message p')).toHaveText('Hello\n<b>team</b>');
  await expect(editor.locator('#chat-typing')).toHaveText('');
  await expect(owner.locator('.chat-message')).toHaveCount(1);
  await expect(owner.locator('.chat-delivery')).toHaveCount(0);
  await expect(viewer.locator('.cover .chat-count')).toHaveText('1 unread');

  // A closed drawer counts unread messages; mentions also ring the bell.
  await editor.keyboard.press('Escape');
  await expect(editor.locator('#chat')).toBeHidden();
  await expect(editor.locator('#open-chat')).toBeFocused();
  await owner.keyboard.type('Please look @edi');
  await expect(owner.locator('#chat-picker li')).toHaveText(['chat-editor@example.org']);
  await owner.keyboard.press('Enter');
  await expect(owner.locator('#chat-message')).toHaveValue('Please look @[chat-editor@example.org] ');
  await owner.keyboard.press('Enter');
  await expect(editor.locator('#chat-badge')).toHaveText('1');
  await expect(editor.locator('#unread')).toHaveText('1');
  await expect(viewer.locator('.cover .chat-count')).toHaveText('2 unread');
  await expect(viewer.locator('#unread')).toBeHidden();
  await editor.locator('#bell').click();
  await editor.getByRole('link', { name: 'chat-owner@example.org mentioned you in the “chat board” chat' }).click();
  await expect(editor.locator('.linked .chat-mention')).toHaveText('@chat-editor@example.org');
  await expect(editor).toHaveURL(new RegExp('board=' + board.id + '$'));
  await expect(editor.locator('#unread')).toBeHidden();
  await expect(editor.locator('#chat-badge')).toBeHidden();

  // Viewers read but do not write, and reading clears their count.
  await open(viewer);
  await expect(viewer.locator('#chat-badge')).toHaveText('2');
  await viewer.locator('#open-chat').click();
  await expect(viewer.locator('.chat-divider')).toHaveText('New messages');
  await expect(viewer.locator('#chat-viewer')).toBeVisible();
  await expect(viewer.locator('#chat-form')).toBeHidden();
  await expect(viewer.locator('#chat-badge')).toBeHidden();

  owner.once('dialog', dialog => dialog.accept());
  await owner.locator('.chat-message').first().hover();
  await owner.locator('.chat-delete').first().click();
  for (const page of [owner, editor, viewer]) await expect(page.locator('.chat-message')).toHaveCount(1);
  await close();
});

test('history, reconnects, failed sends and lost access are handled', async ({ browser, baseURL }) => {
  const { owner, editor, viewer, helper, board, open, say, close } = await team(browser, baseURL, 'history', { helper: true });
  // Stay within the per-person send limit.
  for (const [page, count] of [[owner, 18], [helper, 19], [editor, 18]]) {
    for (let i = 1; i <= count; i++) expect((await say(page, 'Older ' + i)).status()).toBe(201);
  }
  await open(owner);
  await owner.locator('#open-chat').click();
  await expect(owner.locator('.chat-message')).toHaveCount(50);
  await expect(owner.locator('#chat-older')).toBeVisible();
  await owner.locator('#chat-scroll').evaluate(node => { node.scrollTop = 0; });
  await expect(owner.locator('.chat-message')).toHaveCount(55);
  await expect(owner.locator('#chat-older')).toBeHidden();

  // Scrolling to the end reads everything.
  await owner.locator('#chat-jump').click();
  await expect(owner.locator('#chat-badge')).toBeHidden();

  // Reading older messages is not interrupted by new ones.
  await owner.locator('#chat-scroll').evaluate(node => { node.scrollTop = 0; });
  await say(editor, 'While scrolled up');
  await expect(owner.locator('#chat-jump')).toHaveText('Jump to latest · 1 new');
  expect(await owner.locator('#chat-scroll').evaluate(node => node.scrollTop)).toBeLessThan(5);
  await owner.locator('#chat-jump').click();
  await expect(owner.locator('#chat-badge')).toBeHidden();
  await expect(owner.locator('.chat-message p').last()).toBeInViewport();

  // The first response is lost after the server saved the message.
  let lose = true;
  await owner.route('**/api/chat/*/messages', async route => {
    if (route.request().method() !== 'POST' || !lose) return route.fallback();
    lose = false;
    await route.fetch();
    await route.abort();
  });
  await owner.evaluate(() => { WebSocket.prototype.send = () => {}; });
  await owner.locator('#chat-message').fill('Only once');
  await owner.keyboard.press('Enter');
  await expect(owner.locator('.failed')).toContainText('Not sent. Check your connection.');
  await owner.getByRole('button', { name: 'Retry' }).click();
  await expect(owner.locator('.chat-delivery')).toHaveCount(0);
  await expect(owner.locator('.chat-message p', { hasText: 'Only once' })).toHaveCount(1);

  await owner.evaluate(() => liveSocket.close());
  await expect(owner.locator('#live-state')).toHaveText('Reconnecting');
  await say(editor, 'Sent while offline');
  await expect(owner.locator('.chat-message p').last()).toHaveText('Sent while offline');

  await open(viewer);
  await viewer.locator('#open-chat').click();
  await expect(viewer.locator('.chat-message').first()).toBeVisible();
  const members = await (await owner.request.get('/api/boards/' + board.id + '/members')).json();
  await owner.request.delete('/api/boards/' + board.id + '/members/' + members.find(member => member.role === 'viewer').id);
  await expect(viewer.locator('h1')).toHaveText('Board unavailable');
  await expect(viewer.locator('#chat')).toBeHidden();
  await expect(viewer.locator('.chat-message')).toHaveCount(0);
  await expect(viewer.locator('#open-chat')).toBeHidden();
  await close();
});

test('chat fills a phone screen without overflowing', async ({ browser, baseURL }) => {
  const viewport = { width: 390, height: 844 };
  const { owner, open, say, close } = await team(browser, baseURL, 'phone', { viewport });
  await say(owner, 'https://example.org/' + 'long'.repeat(60));
  await open(owner);
  await owner.locator('#open-chat').click();
  await expect(owner.locator('.chat-message')).toBeVisible();
  const box = await owner.locator('#chat').boundingBox();
  expect(box).toEqual({ x: 0, y: 0, ...viewport });
  expect(await owner.locator('#chat-scroll').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(owner.locator('#chat-send')).toBeInViewport();
  await owner.locator('#close-chat').click();
  await expect(owner.locator('#chat')).toBeHidden();
  await close();
});
