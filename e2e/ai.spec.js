const { test, expect } = require('@playwright/test');

async function signIn(page, email) {
  const data = { email, password: 'sample test password' };
  await page.request.post('/api/register', { data });
  await page.request.post('/api/login', { data });
}

test('asking for a birthday party builds the board', async ({ page }) => {
  await signIn(page, 'ai-owner@example.org');
  await page.goto('/dashboard');
  await expect(page.locator('#live-state')).toHaveText('Live');
  await page.getByRole('button', { name: 'Ask AI' }).click();
  await expect(page.locator('#ai-send')).toBeDisabled();
  await page.locator('#ai-message').fill('plan a birthday party');
  await page.locator('#ai-message').press('Enter');
  const reply = page.locator('.ai-turn.assistant');
  // Markup from the model is shown as text.
  await expect(reply).toContainText('<b>Enjoy!</b>');
  await expect(page.locator('#grid')).toContainText('Birthday party');
  await reply.getByRole('link', { name: 'Open board: Birthday party' }).click();

  await expect(page.getByRole('heading', { name: 'Birthday party', level: 1 })).toBeVisible();
  for (const card of [/^Send invitations 0 of 2 done/, /^Book a venue High priority/, /^Order the cake .*Jan 10, 2027/]) {
    await expect(page.getByRole('button', { name: card })).toBeVisible();
  }
  // The conversation follows the tab, and logging out clears it.
  await page.getByRole('button', { name: 'Ask AI' }).click();
  await expect(page.locator('.ai-turn')).toHaveCount(2);
  // Chat and the assistant share one side of the screen.
  await page.locator('#close-ai').click();
  await page.locator('#open-chat').click();
  await expect(page.locator('#chat')).toBeVisible();
  await page.locator('#open-ai').evaluate(button => button.click());
  await expect(page.locator('#ai')).toBeVisible();
  await expect(page.locator('#chat')).toBeHidden();
  await page.locator('#close-ai').click();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => sessionStorage.getItem('tack.ai'))).toBe(null);
});

test('the panel explains when AI is off and fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, 'ai-off@example.org');
  await page.route('**/api/ai', route => route.fulfill({ json: { enabled: false } }));
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Ask AI' }).click();
  await expect(page.locator('#ai-status')).toContainText('AI is not set up');
  await expect(page.locator('#ai-message')).toBeDisabled();
  expect((await page.locator('#ai').boundingBox()).width).toBe(390);
});
