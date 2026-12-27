const { test, expect } = require('@playwright/test');

test('a visitor can open and refresh the Tack homepage', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Tack');
  const heading = page.getByRole('heading', { name: 'Tack', level: 1 });
  await expect(heading).toBeVisible();
  await page.reload();
  await expect(heading).toBeVisible();
});

test('registers once and reports a duplicate after reload', async ({ page }) => {
  await page.goto('/');
  async function submit() {
    await page.getByLabel('First name', { exact: true }).fill('Test');
    await page.getByLabel('Last name', { exact: true }).fill('Visitor');
    await page.getByLabel('Email').fill('visitor@example.org');
    await page.getByLabel('Password', { exact: true }).fill('only for testing');
    await page.getByLabel('Confirm password', { exact: true }).fill('only for testing');
    await page.getByRole('button', { name: 'Create account' }).click();
  }
  await submit();
  await expect(page.getByRole('status')).toContainText('Account created');
  await page.reload();
  await submit();
  await expect(page.getByRole('status')).toContainText('already registered');
});

test('sign in, revisit the dashboard and log out', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByText('Create an account').click();
  const email = 'member@example.org';
  async function submit(password) {
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    if (await page.getByLabel('First name', { exact: true }).isVisible()) {
      await page.getByLabel('First name', { exact: true }).fill('Test');
      await page.getByLabel('Last name', { exact: true }).fill('Member');
      await page.getByLabel('Confirm password', { exact: true }).fill(password);
      await page.getByRole('button', { name: 'Create account' }).click();
    } else {
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    }
  }
  await submit('my test password');
  await expect(page.getByRole('status')).toContainText('Account created');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await submit('wrong');
  await expect(page.getByRole('status')).toContainText('Incorrect');
  await submit('my test password');
  await expect(page.locator('#identity')).toHaveText('Test Member');
  await expect(page.locator('#workspace-greeting')).toHaveText('Hello, Test!');
  await page.reload();
  await expect(page.locator('#identity')).toHaveText('Test Member');
  await expect(page.locator('#workspace-greeting')).toHaveText('Hello, Test!');
  await page.getByText('Log out').click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login$/);
});

test('create, revisit, rename and delete private boards', async ({ page }) => {
  const account = { email: 'boards@example.org', password: 'sample test password' };
  await page.request.post('/api/register', { data: account });
  await page.request.post('/api/login', { data: account });
  await page.goto('/dashboard');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  for (const name of ['Lab', 'Home']) {
    await click('+ New board');
    await page.getByLabel('Board name').fill(name);
    await click('Create');
    await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
  }
  await page.reload();
  await page.getByText('Lab', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Lab' })).toBeVisible();
  await page.getByText('← My boards').click();
  const lab = page.locator('article').filter({ hasText: 'Lab' });
  await lab.getByText('Rename').click();
  await page.getByLabel('Board name').fill('Lab 2');
  await page.locator('#save').click();
  await expect(page.getByText('Lab 2')).toBeVisible();
  await lab.getByText('Delete').click();
  await click('Cancel');
  await lab.getByText('Delete').click();
  await page.locator('#save').click();
  await expect(lab).toHaveCount(0);
  await expect(page.getByText('Home', { exact: true })).toBeVisible();
});

test('manage ordered lists and confirm deletion', async ({ page }) => {
  const data = { email: 'lists@example.org', password: 'sample test password' };
  await page.request.post('/api/register', { data });
  await page.request.post('/api/login', { data });
  const response = await page.request.post('/api/boards', { data: { title: 'School' } });
  const board = await response.json();
  await page.goto('/dashboard?board=' + board.id);
  const titles = page.locator('article h2');
  for (const name of ['To do', 'Doing', 'Done']) {
    await page.getByText('+ Add list').click();
    await page.getByLabel('List name').fill(name);
    await page.locator('#save').click();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  }
  await page.locator('article').nth(1).getByText('Rename').click();
  await page.getByLabel('List name').fill('In progress');
  await page.locator('#save').click();
  await expect(titles).toHaveText(['To do', 'In progress', 'Done']);
  await page.reload();
  await expect(titles).toHaveText(['To do', 'In progress', 'Done']);
  const remove = page.locator('article').first().getByText('Delete');
  await remove.click();
  await page.getByText('Cancel').click();
  await expect(titles).toHaveCount(3);
  await remove.click();
  await page.locator('#save').click();
  await expect(titles).toHaveText(['In progress', 'Done']);
});

test('create, edit and delete cards without disturbing neighboring cards', async ({ page }) => {
  const data = { email: 'cards@example.org', password: 'sample test password' };
  await page.request.post('/api/register', { data });
  await page.request.post('/api/login', { data });
  const post = async (path, title) => {
    const response = await page.request.post(path, { data: { title } });
    return response.json();
  };
  const board = await post('/api/boards', 'Projects');
  const path = '/api/boards/' + board.id + '/lists';
  await post(path, 'Today');
  await post(path, 'Later');
  await page.goto('/dashboard?board=' + board.id);
  const today = page.locator('article').first();
  const later = page.locator('article').last();
  const save = async title => {
    await page.getByLabel('Card title').fill(title);
    await page.locator('#save').click();
    await expect(today.getByText(title, { exact: true })).toBeVisible();
  };
  for (const name of ['Write draft', 'Review']) {
    await today.getByText('+ Add card').click();
    await save(name);
  }
  await today.getByText('Write draft').click();
  await save('Write report');
  await page.reload();
  await expect(today.locator('.stack button:first-child')).toHaveText(['Write report', 'Review']);
  await expect(later.locator('.stack')).toBeEmpty();
  const remove = today.getByRole('button', { name: 'Delete card Review' });
  await remove.click();
  await page.getByText('Cancel').click();
  await remove.click();
  await page.locator('#save').click();
  await expect(today.locator('.stack button:first-child')).toHaveText(['Write report']);
});

test('drag cards within a list and into an empty list, then reload', async ({ page }) => {
  const data = { email: 'moves@example.org', password: 'sample test password' };
  await page.request.post('/api/register', { data });
  await page.request.post('/api/login', { data });
  const post = async (path, title) => {
    const response = await page.request.post(path, { data: { title } });
    return response.json();
  };
  const board = await post('/api/boards', 'Moving');
  const path = '/api/boards/' + board.id + '/lists';
  const first = await post(path, 'Now');
  await post(path, 'Next');
  for (const name of ['Alpha', 'Beta', 'Gamma']) {
    await post(path + '/' + first.id + '/cards', name);
  }
  await page.goto('/dashboard?board=' + board.id);
  const left = page.locator('article').first();
  const right = page.locator('article').last();
  const titles = column => column.locator('.stack button:first-child');
  await left.getByText('Gamma').dragTo(left.getByText('Alpha'), { targetPosition: { x: 15, y: 5 } });
  await expect(titles(left)).toHaveText(['Gamma', 'Alpha', 'Beta']);
  await left.getByText('Alpha').dragTo(right.getByText('+ Add card'));
  await expect(titles(right)).toHaveText(['Alpha']);
  await page.reload();
  await expect(titles(left)).toHaveText(['Gamma', 'Beta']);
  await expect(titles(right)).toHaveText(['Alpha']);
  await right.getByText('Alpha').press('Alt+ArrowLeft');
  await expect(titles(left)).toHaveText(['Gamma', 'Beta', 'Alpha']);
  await left.getByText('Alpha').press('Alt+ArrowUp');
  await expect(titles(left)).toHaveText(['Gamma', 'Alpha', 'Beta']);
});

test('descriptions survive edits, moving lists and refresh, and can be cleared', async ({ page }) => {
  const data = { email: 'notes@example.org', password: 'sample test password' };
  await page.request.post('/api/register', { data });
  await page.request.post('/api/login', { data });
  const post = async (path, title) => {
    const response = await page.request.post(path, { data: { title } });
    return response.json();
  };
  const board = await post('/api/boards', 'Notes');
  const path = '/api/boards/' + board.id + '/lists';
  await post(path, 'First');
  await post(path, 'Second');
  await page.goto('/dashboard?board=' + board.id);
  await page.getByText('+ Add card').first().click();
  await page.getByLabel('Card title').fill('Read');
  const field = page.getByLabel(/Description/);
  const save = page.locator('#save');
  const preview = page.locator('.description-preview');
  await field.fill('Chapter 1');
  await save.click();
  await expect(preview).toHaveText('Chapter 1');
  await preview.click();
  const text = 'Chapter 2\n<b>Take notes</b>';
  await field.fill(text);
  await save.click();
  await expect(preview).toHaveText(text);
  const right = page.locator('article').last();
  await preview.dragTo(right.getByText('+ Add card'));
  await expect(right.locator('.description-preview')).toHaveText(text);
  await page.reload();
  await right.locator('.description-preview').click();
  await expect(field).toHaveValue(text);
  await field.fill('');
  await save.click();
  await expect(right.getByText('Read', { exact: true })).toBeVisible();
  await page.reload();
  await expect(right.getByText('Read', { exact: true })).toBeVisible();
  await expect(preview).toHaveCount(0);
});

test('due dates keep their calendar day across time zones and can be cleared', async ({ browser, baseURL }) => {
  const data = { email: 'dates@example.org', password: 'sample test password' };
  const west = await browser.newContext({ baseURL, timezoneId: 'America/Los_Angeles' });
  const page = await west.newPage();
  const instant = new Date('2028-03-01T02:00:00Z');
  await page.clock.setFixedTime(instant);
  const post = async (path, body) => {
    const response = await page.request.post(path, { data: body });
    return response.json();
  };
  await post('/api/register', data);
  await post('/api/login', data);
  const board = await post('/api/boards', { title: 'Calendar' });
  await post('/api/boards/' + board.id + '/lists', { title: 'Work' });
  const path = '/dashboard?board=' + board.id;
  await page.goto(path);
  await page.getByText('+ Add card').click();
  await page.getByLabel('Card title').fill('Submit');
  await page.locator('#due').fill('2028-02-29');
  await page.locator('#save').click();
  await expect(page.locator('time')).toHaveText('Due today · Feb 29, 2028');

  const east = await browser.newContext({ baseURL, timezoneId: 'Asia/Tokyo', storageState: await west.storageState() });
  await west.close();
  const tokyo = await east.newPage();
  await tokyo.clock.setFixedTime(instant);
  await tokyo.goto(path);
  const badge = tokyo.locator('time');
  await expect(badge).toHaveText('Overdue · Feb 29, 2028');
  await badge.click();
  await expect(tokyo.locator('#due')).toHaveValue('2028-02-29');
  await tokyo.locator('#due').fill('2028-03-04');
  await tokyo.locator('#save').click();
  await expect(badge).toHaveText('Due soon · Mar 4, 2028');
  await badge.click();
  await tokyo.getByText('Clear date').click();
  await tokyo.locator('#save').click();
  await expect(tokyo.getByText('Submit', { exact: true })).toBeVisible();
  await tokyo.reload();
  await expect(tokyo.getByText('Submit', { exact: true })).toBeVisible();
  await expect(badge).toHaveCount(0);
  await east.close();
});

test('colored labels survive a move, refresh and selective removal', async ({ page }) => {
  const data = { email: 'labels@example.org', password: 'sample test password' };
  await page.request.post('/api/register', { data });
  await page.request.post('/api/login', { data });
  const post = async (path, title) => {
    const response = await page.request.post(path, { data: { title } });
    return response.json();
  };
  const board = await post('/api/boards', 'Labels');
  const path = '/api/boards/' + board.id + '/lists';
  await post(path, 'First');
  await post(path, 'Next');
  await page.goto('/dashboard?board=' + board.id);
  await page.getByText('+ Add card').first().click();
  await page.getByLabel('Card title').fill('Report');
  for (const [name, color] of [['Lab', 'blue'], ['Urgent', 'red']]) {
    await page.getByText('+ Add label').click();
    await page.getByLabel('Label name').last().fill(name);
    await page.getByLabel('Label color').last().selectOption(color);
  }
  await page.locator('#save').click();
  const tags = page.locator('.tags span');
  await expect(tags).toHaveText(['Lab', 'Urgent']);
  await tags.first().dragTo(page.getByText('+ Add card').last());
  await expect(page.locator('article').last().locator('.tags span')).toHaveCount(2);
  await page.reload();
  await expect(tags.first()).toHaveAttribute('data-color', 'blue');
  await tags.first().click();
  await page.getByLabel('Remove label').first().click();
  await page.locator('#save').click();
  await expect(tags).toHaveText(['Urgent']);
  await page.reload();
  await expect(tags).toHaveText(['Urgent']);
  await expect(tags.first()).toHaveAttribute('data-color', 'red');
});

test('checklist progress persists through moves, edits and removal', async ({ page }) => {
  const data = { email: 'items@example.org', password: 'sample test password' };
  await page.request.post('/api/register', { data });
  await page.request.post('/api/login', { data });
  const post = async (path, title) => {
    const response = await page.request.post(path, { data: { title } });
    return response.json();
  };
  const board = await post('/api/boards', 'Tasks');
  const path = '/api/boards/' + board.id + '/lists';
  await post(path, 'First');
  await post(path, 'Second');
  await page.goto('/dashboard?board=' + board.id);
  await page.getByText('+ Add card').first().click();
  await page.getByLabel('Card title').fill('Essay');
  for (const name of ['Read', 'Write']) {
    await page.getByText('+ Add item').click();
    await page.getByLabel('Checklist item', { exact: true }).last().fill(name);
  }
  await page.getByLabel('Complete Read').check();
  await expect(page.locator('#count')).toHaveText('1 of 2 done');
  const save = page.locator('#save');
  const summary = page.locator('.completion');
  await save.click();
  await expect(summary).toHaveText('1 of 2 done');
  await summary.dragTo(page.getByText('+ Add card').last());
  await expect(page.locator('article').last().locator('.completion')).toBeVisible();
  await page.reload();
  await summary.click();
  await expect(page.getByLabel('Complete Read')).toBeChecked();
  await page.getByLabel('Remove Read').click();
  await page.getByLabel('Checklist item', { exact: true }).fill('Publish');
  await page.getByLabel('Complete Publish').check();
  await save.click();
  await expect(summary).toHaveText('1 of 1 done');
  await page.reload();
  await summary.click();
  await expect(page.getByLabel('Complete Publish')).toBeChecked();
  await page.getByLabel('Remove Publish').click();
  await save.click();
  await expect(page.getByText('Essay', { exact: true })).toBeVisible();
  await expect(summary).toHaveCount(0);
});

test('phone layout keeps card controls and long checklists inside the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const data = { email: 'mobile@example.org', password: 'sample test password' };
  await page.request.post('/api/register', { data });
  await page.request.post('/api/login', { data });
  const board = await (await page.request.post('/api/boards', { data: { title: 'School' } })).json();
  for (const title of ['Today', 'Tomorrow']) {
    await page.request.post('/api/boards/' + board.id + '/lists', { data: { title } });
  }
  await page.goto('/dashboard?board=' + board.id);
  await page.getByText('+ Add card').first().click();
  await page.getByLabel('Card title').fill('A'.repeat(80));
  for (let n = 1; n <= 8; n++) {
    await page.getByText('+ Add item').click();
    await page.getByLabel('Checklist item', { exact: true }).last().fill('Task ' + n);
  }
  await expect(page.locator('#save')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#cancel')).toBeInViewport({ ratio: 1 });
  await page.locator('#save').click();
  await expect(page.locator('.completion')).toHaveText('0 of 8 done');
  await expect(page.locator('article small').first()).toHaveText('1');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await expect(page.locator('.stack button').last()).toBeInViewport({ ratio: 1 });
});
