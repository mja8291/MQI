import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** W107/W109: the public Minor defects page — no sign-in, three columns, filters, photos open/browse/download. */
const PNG = readFileSync(fileURLToPath(new URL('../public/icons/icon-512.png', import.meta.url))).toString('base64');
const d = (place: string, item: string, vp = false) => ({ place, item, rating: vp ? 'Very Poor' : 'Poor', level: vp ? 'veryPoor' : 'poor' });
const ph = (id: string, place: string, item: string, rating = 'Poor', note?: string) => ({ id, place, item, rating, ...(note ? { note } : {}) });
const DATA = {
  generatedAt: '2026-11-29T08:00:00.000Z',
  campuses: [
    {
      campusId: '1', campus: 'Alpha Campus', region: 'South', area: 'Korangi', location: 'Korangi, Karachi', surveyId: 's1', date: '2026-11-20', minorScore: 58,
      defects: [
        d('KG A (Ground)', 'Furniture Condition', true), d('Class 1 (Ground)', 'Furniture Condition'), d('Class 2 (Ground)', 'Furniture Condition'),
        d('Boys Toilet (Ground)', 'Flush Tanks', true), d('Class 1 (Ground)', 'Electrical Fixtures + Switch/Dimmer Sheet'),
        { place: 'Roof', item: 'Roof unclean (dirt/vegetation)', rating: 'Poor', level: 'poor' },
      ],
      photos: [
        ph('p1', 'KG A (Ground)', 'Furniture Condition', 'Very Poor', 'Broken benches'), ph('p2', 'Class 1 (Ground)', 'Furniture Condition'),
        ph('p3', 'Boys Toilet (Ground)', 'Flush Tanks', 'Very Poor'), ph('p4', 'Class 1 (Ground)', 'Electrical Fixtures + Switch/Dimmer Sheet'),
        ph('p5', 'Roof', 'Roof unclean (dirt/vegetation)'), ph('p6', 'Class 2 (Ground)', 'Furniture Condition'),
        ph('p7', 'Class 2 (Ground)', 'Furniture Condition'), ph('p8', 'Class 2 (Ground)', 'Furniture Condition'),
      ],
    },
    {
      campusId: '2', campus: 'Beta Campus', region: 'North', area: 'Lahore I', location: 'Lahore Cantt, Lahore', surveyId: 's2', date: '2026-11-21', minorScore: 80,
      defects: [d('Roof 1', 'Access to roof area /tanks', true)],
      photos: [],
    },
    {
      campusId: '3', campus: 'Gamma Campus', region: 'South', area: 'Kolachi', location: 'Kemari, Karachi', surveyId: 's3', date: '2026-11-25', minorScore: 71,
      defects: [d('Guardroom', 'Door/Windows/Ventilators'), d('Corridor 1 (First)', 'Distribution Board')],
      photos: [ph('p9', 'Guardroom', 'Door/Windows/Ventilators')],
    },
  ],
};

test('minor defects page: three columns, filters, photos open, browse and download', async ({ page }) => {
  const asked: string[] = [];
  await page.route('**/*', async (route) => {
    const body = route.request().postData() ?? '';
    const m = /"action":"(public\.[a-zA-Z]+)"/.exec(body);
    if (route.request().method() === 'POST' && m) {
      const size = /"size":"(thumb|full)"/.exec(body)?.[1] ?? '';
      asked.push(`${m[1]}${size ? `:${size}` : ''}`);
      const data = m[1] === 'public.photo' ? { mimeType: 'image/png', data: PNG } : DATA;
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, data }) });
    }
    return route.fallback();
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/minor-defects');
  await expect(page).toHaveURL(/\/minor-defects/); // no sign-in
  await expect(page.getByTestId('minor-summary')).toHaveText('3 campuses · 9 defects');

  // Column 1: campus and location (area). Column 2: each item once with its counts, no places.
  const alpha = page.getByRole('article', { name: 'Alpha Campus' });
  await expect(alpha.getByText('Korangi, Karachi')).toBeVisible();
  await expect(alpha.getByText('(Korangi)')).toBeVisible();
  const items = alpha.getByRole('list', { name: 'Defects by item' }).getByRole('listitem');
  await expect(items).toHaveCount(4);
  // W110: the roof upkeep first, then Very Poor items; the new title and subtitle, no totals cards.
  await expect(items.first()).toHaveText(/Roof unclean \(dirt\/vegetation\)\s*1 Poor/);
  await expect(items.nth(1)).toHaveText(/Furniture Condition\s*1 Very Poor\s*2 Poor/);
  await expect(page.getByRole('heading', { name: 'Minor Defects Highlighted' })).toBeVisible();
  await expect(page.getByText('Minor Items highlighted in the MQI Drive to be maintained at School level.')).toBeVisible();
  await expect(page.getByLabel('Totals for this view')).toHaveCount(0);
  await expect(alpha.getByText('KG A (Ground)')).toHaveCount(0);
  // Column 3: six thumbnails, then "+2 more".
  await expect(alpha.getByRole('button', { name: /^Open photo:/ })).toHaveCount(5); // the 5th carries "+3 more photos"
  await expect(alpha.getByRole('button', { name: /\+3\s*more photos/ })).toBeVisible();
  if (process.env.W109_SHOT) await page.screenshot({ path: `${process.env.W109_SHOT}-desktop.png`, fullPage: true });
  await alpha.getByRole('button', { name: /\+3\s*more photos/ }).click();
  await expect(alpha.getByRole('button', { name: /^Open photo:/ })).toHaveCount(8);
  await expect(alpha.getByRole('button', { name: /more photos/ })).toHaveCount(0);
  // W115: the row folds back with Show less, and opens again with Show more.
  await alpha.getByRole('button', { name: 'Show less' }).click();
  await expect(alpha.getByRole('button', { name: /^Open photo:/ })).toHaveCount(5);
  await alpha.getByRole('button', { name: 'Show more (3 more photos)' }).click();
  await expect(alpha.getByRole('button', { name: /^Open photo:/ })).toHaveCount(8);
  await expect(alpha.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('article', { name: 'Beta Campus' }).getByRole('button', { name: /^Show (more|less)/ })).toHaveCount(0);
  await expect(alpha.locator('img').first()).toBeVisible();
  expect(asked.filter((a) => a === 'public.photo:full')).toHaveLength(0); // thumbnails only until a photo is opened

  // Viewer: opens the full photo, moves with the arrow keys, downloads with a clear name.
  await alpha.getByRole('button', { name: 'Open photo: Furniture Condition · Very Poor' }).click();
  const viewer = page.getByRole('dialog', { name: 'Photo' });
  await expect(viewer.getByText('1 / 8')).toBeVisible();
  await expect(viewer.getByText('“Broken benches”')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByText('2 / 8')).toBeVisible();
  const download = page.waitForEvent('download');
  await viewer.getByRole('link', { name: 'Download' }).click();
  expect((await download).suggestedFilename()).toBe('Alpha Campus - Class 1 (Ground) - Furniture Condition (2).jpg');
  if (process.env.W109_SHOT) await page.screenshot({ path: `${process.env.W109_SHOT}-viewer.png` });
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  // Filters: region, then a defect item; the address carries them, so the link can be shared.
  await page.getByLabel('Region').selectOption('South');
  await expect(page.getByTestId('minor-summary')).toHaveText('2 campuses · 8 defects');
  await page.getByLabel('Defect item').selectOption('Distribution Board');
  await expect(page.getByTestId('minor-summary')).toHaveText('1 campus · 2 defects');
  await expect(page.getByRole('article', { name: 'Gamma Campus' })).toBeVisible();
  await expect(page).toHaveURL(/region=South.*item=Distribution\+Board/);
  const csv = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV' }).click();
  expect((await csv).suggestedFilename()).toBe('Minor defects - South - Distribution Board.csv');

  await page.goto('/minor-defects?region=North');
  await expect(page.getByRole('article', { name: 'Beta Campus' })).toBeVisible();
  await expect(page.getByText('No photos taken of these defects')).toBeVisible();
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(page.getByTestId('minor-summary')).toHaveText('3 campuses · 9 defects');

  if (process.env.W109_SHOT) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${process.env.W109_SHOT}-phone.png`, fullPage: true });
  }
});
