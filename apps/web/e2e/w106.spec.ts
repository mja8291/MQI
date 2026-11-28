import { expect, test } from '@playwright/test';

/** W106 (2026-11-28): "Photos waiting more than a day" can show one surveyor's list, ready to screenshot. */
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const STALLED = {
  surveys: [
    { surveyId: 's1-aaaaaaaa', campusName: 'Alpha Campus', surveyor: 'Surveyor One', waiting: 12, total: 40, since: day(3), lastReceived: day(2) },
    { surveyId: 's2-bbbbbbbb', campusName: 'Beta Campus', surveyor: 'Surveyor Two', waiting: 5, total: 20, since: day(2), lastReceived: '' },
    { surveyId: 's3-cccccccc', campusName: 'Gamma Campus', surveyor: 'Surveyor One', waiting: 3, total: 30, since: day(4), lastReceived: day(1) },
  ],
};

test('stalled photos: filter by surveyor', async ({ page }) => {
  // Answer only files.stalled with sample data; everything else goes to the dev API.
  await page.route('**/*', async (route) => {
    const req = route.request();
    if (req.method() === 'POST' && (req.postData() ?? '').includes('"action":"files.stalled"')) {
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, data: STALLED }) });
    }
    return route.fallback();
  });
  await page.goto('/signin');
  await page.getByPlaceholder('you@example.com').fill('admin@tcf.test');
  await page.getByPlaceholder('Your password').fill('mqi-dev-pass-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Manage users' }).click();

  const panel = page.getByRole('region', { name: 'Photos waiting more than a day' });
  await expect(panel.getByText('Alpha Campus')).toBeVisible();
  await expect(panel.getByText('Beta Campus')).toBeVisible();
  const pick = panel.getByLabel('Surveyor');
  await expect(pick.locator('option')).toHaveText(['All surveyors (3)', 'Surveyor One (2)', 'Surveyor Two (1)']);

  await pick.selectOption('Surveyor One');
  await expect(panel.getByTestId('stalled-summary')).toHaveText('Surveyor One: 2 surveys, 15 photos still on your phone.');
  await expect(panel.getByText('Alpha Campus')).toBeVisible();
  await expect(panel.getByText('Gamma Campus')).toBeVisible();
  await expect(panel.getByText('Beta Campus')).toHaveCount(0);
  await expect(panel.getByRole('button').first()).toContainText('2'); // the count is this surveyor's only
  await expect(panel.locator('ul').getByText('Surveyor')).toHaveCount(0); // names not repeated per row
  if (process.env.W106_SHOT) {
    await page.setViewportSize({ width: 390, height: 844 });
    await panel.screenshot({ path: process.env.W106_SHOT });
  }

  await pick.selectOption('');
  await expect(panel.getByText('Beta Campus')).toBeVisible();
  await expect(panel.getByTestId('stalled-summary')).toHaveCount(0);
});
