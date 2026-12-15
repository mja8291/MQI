import { expect, test } from '@playwright/test';
import { PASSWORD, addRoof, devState, installAndSignIn, lastSurveyId, reviewAndSubmit, rowsOf, startSurvey } from './helpers';

/**
 * W136 (2026-12-15): the Safety result table splits Unsafe into Critically Unsafe (HOCO verified / to be
 * verified) and Partially Unsafe, and everyone outside HOCO review gets slicers on the campus list.
 */
test('W136: Unsafe by level in the table; a Reviewer filters the campus list', async ({ browser }) => {
  test.setTimeout(240_000);
  // One survey on the server first, so the list has a campus to filter.
  const surveyor = await browser.newPage();
  await installAndSignIn(surveyor);
  await startSurvey(surveyor, /^OGS Trust Campus South West/);
  await addRoof(surveyor);
  await reviewAndSubmit(surveyor);
  const id = await lastSurveyId(surveyor);
  await expect.poll(async () => rowsOf(await devState(), id).length, { timeout: 60_000 }).toBe(1);
  await surveyor.close();

  const page = await browser.newPage();
  await page.setViewportSize({ width: 380, height: 820 });
  await page.goto('/');
  await page.getByPlaceholder('you@example.com').fill('reviewer@tcf.test');
  await page.getByPlaceholder('Your password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'View dashboard' }).click();

  const matrix = page.getByRole('region', { name: 'Safety result' });
  await expect(matrix).toBeVisible({ timeout: 20_000 });
  for (const label of ['Critically Unsafe (HOCO verified)', 'Critically Unsafe (to be verified)', 'Partially Unsafe']) await expect(matrix).toContainText(label);
  // The level rows add up to the Unsafe row, column by column.
  const nums = async (sel: string) => (await page.locator(sel).locator('td').allInnerTexts()).map((t) => Number(t.replace(/,/g, '')));
  const unsafe = await nums('tr:has(th:text-is("Unsafe"))');
  const parts = await Promise.all(['criticalVerified', 'criticalUnverified', 'partial', 'unrecorded'].map(async (k) => ((await page.getByTestId(`unsafe-${k}`).count()) ? nums(`[data-testid="unsafe-${k}"]`) : [0, 0, 0])));
  expect([0, 1, 2].map((i) => parts.reduce((a, p) => a + p[i]!, 0))).toEqual(unsafe);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(380);

  const filters = page.getByTestId('campus-filters');
  await expect(filters).toBeVisible();
  await expect(page.getByTestId('hoco-review')).toHaveCount(0);
  const rows = page.getByTestId('campus-list').getByTestId('review-row');
  await expect(rows.first()).toBeVisible();
  const all = await rows.count();
  expect(all).toBeGreaterThan(0);
  await filters.getByLabel('Safety status').selectOption('safe');
  for (const b of await page.getByTestId('campus-list').getByTestId('safety-badge').allInnerTexts()) expect(b).toMatch(/^Safe/);
  await filters.getByLabel('Safety status').selectOption('unsafe');
  for (const b of await page.getByTestId('campus-list').getByTestId('safety-badge').allInnerTexts()) expect(b).toMatch(/Unsafe/);
  await filters.getByRole('button', { name: 'Clear filters' }).click();
  await expect(rows).toHaveCount(all);
  const who = (await filters.getByLabel('Surveyor').locator('option').allInnerTexts())[1]!;
  await filters.getByLabel('Surveyor').selectOption(who);
  const n = await rows.count();
  expect(n).toBeGreaterThan(0);
  expect(n).toBeLessThanOrEqual(all);
  await filters.getByRole('button', { name: 'Clear filters' }).click();
  await expect(rows).toHaveCount(all);
});
