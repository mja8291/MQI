import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** W107 (2026-11-28): the public Minor defects page — no sign-in, Region/Area filters, photos open and download. */
const PNG = readFileSync(fileURLToPath(new URL('../public/icons/icon-192.png', import.meta.url))).toString('base64');
const DATA = {
  generatedAt: '2026-11-28T08:00:00.000Z',
  campuses: [
    {
      campusId: '1', campus: 'Alpha Campus', region: 'South', area: 'Korangi', surveyId: 's1', date: '2026-11-20', minorScore: 62,
      defects: [
        { place: 'KG A (Ground)', item: 'Furniture Condition', rating: 'Very Poor', level: 'veryPoor' },
        { place: 'Roof · upkeep', item: 'Roof clean of dirt and vegetation', rating: 'Not clean (dirt/vegetation)', level: 'poor' },
      ],
      photos: [{ id: 'p1', place: 'KG A (Ground)', item: 'Furniture Condition', rating: 'Very Poor', note: 'Broken benches' }],
    },
    {
      campusId: '2', campus: 'Beta Campus', region: 'North', area: 'Lahore I', surveyId: 's2', date: '2026-11-21', minorScore: 80,
      defects: [{ place: 'Roof 1', item: 'Access to roof area /tanks', rating: 'None', level: 'veryPoor' }],
      photos: [],
    },
  ],
};

test('minor defects page: open without sign-in, filter, open and download a photo', async ({ page }) => {
  const asked: string[] = [];
  await page.route('**/*', async (route) => {
    const body = route.request().postData() ?? '';
    const m = /"action":"(public\.[a-zA-Z]+)"/.exec(body);
    if (route.request().method() === 'POST' && m) {
      asked.push(m[1]!);
      const data = m[1] === 'public.photo' ? { mimeType: 'image/png', data: PNG } : DATA;
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, data }) });
    }
    return route.fallback();
  });

  await page.goto('/minor-defects');
  await expect(page).toHaveURL(/\/minor-defects/); // not sent to sign-in
  await expect(page.getByRole('heading', { name: 'Minor defects' })).toBeVisible();
  await expect(page.getByTestId('minor-summary')).toHaveText('2 campuses · 3 defects');

  await page.getByLabel('Region').selectOption('South');
  await expect(page.getByTestId('minor-summary')).toHaveText('1 campus · 2 defects');
  await expect(page.getByRole('heading', { name: 'Beta Campus' })).toHaveCount(0);
  await expect(page.getByLabel('Area').locator('option')).toHaveText(['All areas', 'Korangi']);
  await expect(page).toHaveURL(/region=South/); // the link carries the filter

  // A shared link opens with its filter.
  await page.goto('/minor-defects?region=North');
  await expect(page.getByRole('heading', { name: 'Beta Campus' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Alpha Campus' })).toHaveCount(0);
  await expect(page.getByText('No photos taken of these defects.')).toBeVisible();

  await page.goto('/minor-defects?region=South');
  await page.getByRole('button', { name: 'Show photos (1)' }).click();
  const thumb = page.getByRole('button', { name: 'Open photo: KG A (Ground) · Furniture Condition' });
  await expect(thumb).toBeVisible();
  await expect(page.getByText('“Broken benches”')).toBeVisible();
  if (process.env.W107_SHOT) {
    await page.setViewportSize({ width: 1100, height: 760 });
    await page.screenshot({ path: `${process.env.W107_SHOT}-desktop.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${process.env.W107_SHOT}-phone.png`, fullPage: true });
  }
  const card = page.getByRole('article', { name: 'Alpha Campus' });
  await expect(card.getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'Alpha Campus - KG A (Ground) - Furniture Condition.jpg');

  await thumb.click();
  const dialog = page.getByRole('dialog', { name: 'Photo' });
  await expect(dialog.locator('img')).toBeVisible();
  const download = page.waitForEvent('download');
  await dialog.getByRole('link', { name: 'Download' }).click();
  expect((await download).suggestedFilename()).toBe('Alpha Campus - KG A (Ground) - Furniture Condition.jpg');
  await dialog.getByRole('button', { name: 'Close photo' }).click();
  await expect(dialog).toHaveCount(0);
  expect(asked.filter((a) => a === 'public.photo')).toHaveLength(1);
});
