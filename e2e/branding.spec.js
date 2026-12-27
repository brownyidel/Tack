const { test, expect } = require('@playwright/test');

test('branding and board search work on desktop and mobile', async ({ page }) => {
  async function checkLogo() {
    const image = page.getByAltText('Yidel Brown');
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize().width);
  }
  await page.goto('/');
  await checkLogo();
  await page.goto('/login');
  await checkLogo();
  const data = { email: 'brand@example.org', password: 'sample test password' };
  await page.request.post('/api/register', { data });
  await page.request.post('/api/login', { data });
  for (const title of ['Photography', 'Web design', 'Lab notes']) {
    const board = await (await page.request.post('/api/boards', { data: { title } })).json();
    const list = await (await page.request.post('/api/boards/' + board.id + '/lists', { data: { title: 'Today' } })).json();
    await page.request.post('/api/boards/' + board.id + '/lists/' + list.id + '/cards', { data: { title: 'Task' } });
  }
  await page.goto('/dashboard');
  await expect(page.locator('.totals').first()).toHaveText('1 list · 1 card');
  await checkLogo();
  await page.setViewportSize({ width: 360, height: 740 });
  await checkLogo();
  await page.getByRole('searchbox').fill('lab');
  await expect(page.locator('article:visible')).toHaveCount(1);
  await page.getByText('Lab notes').click();
  await expect(page.getByText('Task', { exact: true })).toBeVisible();
  await checkLogo();
});
