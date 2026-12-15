import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { PASSWORD } from './helpers';

/**
 * W123 (2026-12-04): a Verifier (HOCO) reviews Unsafe campuses on the dashboard: the pending ones are
 * marked, the review list has its own filters, a ruling lowers or raises the status (the observation stays
 * on record, in a mild colour when ruled out), and a campus not surveyed can be marked Unsafe directly.
 * Admins get the same tools with "HOCO consultation" switched on; other roles see the rulings only.
 * Dev plan: Fazalillahi Campus-I is "Done without App" and Unsafe (no level), so it waits for review.
 */
async function signIn(page: Page, email: string) {
  await page.goto('/');
  await page.getByPlaceholder('you@example.com').fill(email);
  await page.getByPlaceholder('Your password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('link', { name: 'View dashboard' })).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('W123: a Verifier rules out an Unsafe campus and marks a campus not surveyed', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 380, height: 820 });
  await signIn(page, 'verifier@tcf.test');
  // W135: a Verifier may also survey.
  await expect(page.getByRole('link', { name: 'Start new survey' })).toBeVisible();
  await page.getByRole('link', { name: 'View dashboard' }).click();

  const panel = page.getByTestId('hoco-review');
  const list = page.getByTestId('campus-list');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  // W130: a Verifier has the tools on, and may switch Verifier mode off (and back on).
  const vsw = page.getByTestId('hoco-switch');
  await expect(vsw).toHaveText(/Verifier mode on/);
  await vsw.click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId('campus-list').getByRole('button', { name: 'Review' })).toHaveCount(0);
  await vsw.click();
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('pending-count')).toContainText(/[1-9]\d* Critically Unsafe pending review/);
  const row = list.getByTestId('review-row').filter({ hasText: 'Fazalillahi Campus-I' });
  await expect(row).toContainText('Done without App');
  await expect(row.getByTestId('pending-review')).toBeVisible();

  // Ruled out: Safe, with a remark.
  await row.getByRole('button', { name: 'Review' }).click();
  await row.getByLabel('Safe', { exact: true }).check();
  await row.getByRole('button', { name: 'Save ruling' }).click();
  await expect(row.getByRole('alert')).toContainText("Write HOCO's remark");
  await row.getByLabel('HOCO remark').fill('Structural engineer checked the slab: no risk');
  await row.getByRole('button', { name: 'Save ruling' }).click();
  await expect(list.getByTestId('review-row').filter({ hasText: 'Fazalillahi Campus-I' })).toHaveCount(0, { timeout: 20_000 }); // no longer pending

  await panel.getByLabel('Review status').selectOption('downgraded');
  const ruled = list.getByTestId('review-row').filter({ hasText: 'Fazalillahi Campus-I' });
  await expect(ruled.getByTestId('ruling-note')).toContainText('Ruled out by HOCO: Structural engineer checked the slab');
  await expect(ruled.getByTestId('safety-badge')).toHaveText('Safe · HOCO');
  await expect(ruled).toContainText('Checked before the App: Unsafe'); // the observation stays on record

  // A campus not surveyed, marked Critically Unsafe directly: listed for everyone as pending its MQI App survey.
  // W131: the one search box finds it; the button below it lists the campuses outside the list.
  await page.getByLabel('Search campuses').fill('GGPS Test Added');
  const add = page.getByTestId('add-campus');
  await add.getByRole('button', { name: 'Mark a campus not surveyed yet as Unsafe' }).click();
  await add.getByRole('button', { name: 'Mark Unsafe' }).click();
  await add.getByLabel('HOCO remark').fill('Roof slab cracked, reported by the Area Manager');
  await add.getByRole('button', { name: 'Save ruling' }).click();
  await panel.getByLabel('Review status').selectOption('added');
  // W129: in the one campus list, with HOCO's filters.
  await expect(list.getByTestId('review-row').filter({ hasText: 'GGPS Test Added' })).toContainText('MQI App survey pending', { timeout: 20_000 });
  await expect(list.getByTestId('review-row').filter({ hasText: 'GGPS Test Added' }).getByTestId('safety-badge')).toHaveText('Critically Unsafe · HOCO');
  // W128: the dashboard totals every campus HOCO verified Critically Unsafe, surveyed with the App or not.
  await expect(page.getByTestId('hoco-verified-total')).toContainText('1 Critically Unsafe verified by HOCO in all', { timeout: 20_000 });
  await expect(page.getByTestId('hoco-verified-total')).toContainText('1 not yet surveyed with the App');
  await panel.getByLabel('Unsafe type').selectOption('safe');
  await expect(list.getByTestId('review-row')).toHaveCount(0);
  await panel.getByLabel('Unsafe type').selectOption('all');
  await page.getByLabel('Search campuses').fill('');

});

test('W123: a Reviewer sees the rulings but no tools', async ({ page }) => {
  await signIn(page, 'reviewer@tcf.test');
  await page.getByRole('link', { name: 'View dashboard' }).click();
  // W129: everyone sees the campuses HOCO marked in the one campus list.
  await expect(page.getByTestId('campus-list').getByTestId('review-row').filter({ hasText: 'GGPS Test Added' })).toContainText('MQI App survey pending', { timeout: 20_000 });
  await expect(page.getByTestId('campus-list').getByRole('button', { name: 'Review' })).toHaveCount(0);
  await expect(page.getByTestId('hoco-review')).toHaveCount(0);
  await expect(page.getByTestId('hoco-switch')).toHaveCount(0);

});

test('W123: an Admin gets the tools with HOCO consultation on, and withdraws the rulings', async ({ page }) => {
  const panel = page.getByTestId('hoco-review');
  const list = page.getByTestId('campus-list');
  await signIn(page, 'admin@tcf.test');
  await page.getByRole('link', { name: 'View dashboard' }).click();
  const sw = page.getByTestId('hoco-switch');
  await expect(sw).toHaveAttribute('aria-checked', 'false', { timeout: 20_000 });
  await expect(page.getByTestId('hoco-review')).toHaveCount(0);
  await sw.click();
  await expect(panel).toBeVisible();
  await panel.getByLabel('Review status').selectOption('ruled');
  for (const name of ['Fazalillahi Campus-I', 'GGPS Test Added']) {
    const r = list.getByTestId('review-row').filter({ hasText: name });
    await r.getByRole('button', { name: 'Change ruling' }).click();
    await r.getByRole('button', { name: 'Withdraw ruling' }).click();
    await expect(list.getByTestId('review-row').filter({ hasText: name })).toHaveCount(0, { timeout: 20_000 });
  }
  await sw.click();
  await expect(page.getByTestId('campus-list')).not.toContainText('GGPS Test Added');
  await expect(panel).toHaveCount(0);
});
