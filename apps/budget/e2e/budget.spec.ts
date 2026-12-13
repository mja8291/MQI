import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const PASSWORD = 'mqi-dev-pass-1';

async function signIn(page: Page, email: string) {
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('R&M Budget: surveyors are turned away', async ({ page }) => {
  await signIn(page, 'surveyor@tcf.test');
  await expect(page.getByText("doesn't have access to the R&M Budget")).toBeVisible();
});

test('R&M Budget: import, cycle, two scenarios, compare and the budget book in three formats', async ({ page }) => {
  await signIn(page, 'costs@tcf.test');
  await page.getByTestId('import').click();
  await expect(page.getByTestId('import-summary')).toContainText('5 campuses loaded');

  // A cycle (the dev server may already have one from an earlier run).
  const existing = page.getByRole('link', { name: /^FY \d{4}-\d{2}$/ }).first();
  if (!(await existing.isVisible().catch(() => false))) await page.getByRole('button', { name: 'Create cycle' }).click();
  await page.getByRole('link', { name: /^FY \d{4}-\d{2}$/ }).first().click();
  await expect(page.getByTestId('cycle-summary')).toContainText('Campuses loaded');

  // Scenario A: rates entered, saved.
  await page.getByRole('button', { name: 'New scenario' }).click();
  await expect(page.getByTestId('campus-settings')).toBeVisible();
  await page.getByLabel('Last year cost of Critically unsafe').fill('6.5');
  await page.getByLabel('Last year cost of Poor').fill('2');
  await page.getByLabel('Count of Emergencies').fill('10');
  await page.getByLabel('Last year cost of Emergencies').fill('0.5');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await page.getByRole('tab', { name: 'Dashboard' }).click();
  await expect(page.getByTestId('total')).toHaveText('5.00');
  const scenarioUrl = page.url();

  // W117: Odoo-style views of the categories (list, cards, chart) and zones folding to their totals.
  const shot = process.env.W117_SHOT;
  if (shot) await page.screenshot({ path: `${shot}-dashboard.png`, fullPage: true });
  const catView = page.getByRole('group', { name: 'Category view' });
  await catView.getByRole('button', { name: 'Cards' }).click();
  await expect(page.getByTestId('category-cards').getByRole('article', { name: 'Critically unsafe' })).toBeVisible();
  if (shot) await page.screenshot({ path: `${shot}-cards.png`, fullPage: true });
  await catView.getByRole('button', { name: 'Chart' }).click();
  await expect(page.getByTestId('category-chart')).toBeVisible();
  if (shot) await page.screenshot({ path: `${shot}-chart.png`, fullPage: true });
  await catView.getByRole('button', { name: 'List' }).click();
  await expect(page.getByTestId('category-table')).toBeVisible();
  // Lines without a zone (here only the anticipated categories) stand alone; zones get a fold button.
  const regions = page.getByTestId('region-table');
  await expect(regions.getByRole('row', { name: /Anticipated \(no region\)/ })).toBeVisible();
  const collapse = page.getByRole('button', { name: 'Collapse all' });
  if (await collapse.isVisible()) {
    const rowsBefore = await regions.locator('tbody tr').count();
    await collapse.click();
    await expect.poll(() => regions.locator('tbody tr').count()).toBeLessThan(rowsBefore);
    await page.getByRole('button', { name: 'Expand all' }).click();
    await expect(regions.locator('tbody tr')).toHaveCount(rowsBefore);
  }
  // W119: the Settings section menu folds away and comes back.
  await page.getByRole('tab', { name: 'Settings' }).click();
  const menu = page.getByRole('navigation', { name: 'Settings sections' });
  await menu.getByRole('button', { name: 'Hide the section menu' }).click();
  await expect(menu.getByRole('link', { name: 'Main Stream' })).toHaveCount(0);
  if (shot) await page.screenshot({ path: `${shot}-menu-closed.png` });
  await menu.getByRole('button', { name: 'Show the section menu' }).click();
  await expect(menu.getByRole('link', { name: 'Main Stream' })).toBeVisible();
  // W120: the cut by an amount or down to the ceiling; its lines by Main Stream / sibling and band.
  await page.getByLabel('Cut by').selectOption('ceiling');
  await expect(page.getByTestId('cut-by-ceiling')).toHaveText('Set the overall ceiling');
  await page.getByLabel('Overall ceiling').fill('4');
  await expect(page.getByTestId('cut-by-ceiling')).toHaveText('Rs 1.00M over the ceiling');
  const cutSummary = page.getByTestId('cut-summary');
  await expect(cutSummary.getByText('Main Stream campuses — by MQI band')).toBeVisible();
  await expect(cutSummary.getByText('Sibling campuses — by their own MQI band')).toBeVisible();
  await expect(page.getByTestId('cut-toggle')).toBeDisabled(); // nothing in Main Stream to cut in this data
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByTestId('budget-cut')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Dashboard' }).click();
  if (shot) {
    await page.getByRole('tab', { name: 'Settings' }).click();
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'Sibling campuses' }).click();
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${shot}-settings.png` });
    await page.getByRole('tab', { name: 'Dashboard' }).click();
  }

  // Scenario B: a clone of A (found by its address, not its position: a retry may find earlier
  // scenarios on the same dev server) with a different emergency count.
  const sourcePath = new URL(scenarioUrl).pathname;
  await page.getByRole('link', { name: /^FY \d{4}-\d{2}$/ }).click();
  const rows = page.locator('tbody tr').filter({ has: page.getByRole('button', { name: 'Clone' }) });
  const sourceRow = rows.filter({ has: page.locator(`a[href="${sourcePath}"]`) });
  await expect(sourceRow).toHaveCount(1);
  const hrefs = async () => rows.locator('a').evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''));
  const known = new Set(await hrefs());
  await sourceRow.getByRole('button', { name: 'Clone' }).click();
  await expect.poll(async () => (await hrefs()).filter((h) => !known.has(h)).length).toBe(1);
  const clonePath = (await hrefs()).find((h) => !known.has(h))!;
  expect(clonePath).not.toBe(sourcePath);
  await page.locator(`a[href="${clonePath}"]`).click();
  await expect(page).toHaveURL(new RegExp(`${clonePath}$`));
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.getByLabel('Count of Emergencies').fill('20');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await page.getByRole('tab', { name: 'Dashboard' }).click();
  await expect(page.getByTestId('total')).toHaveText('10.00');
  // The source scenario is unchanged (read back from the server).
  await page.goto(scenarioUrl);
  await expect(page.getByTestId('total')).toHaveText('5.00');

  // Compare the two.
  await page.getByRole('link', { name: /^FY \d{4}-\d{2}$/ }).click();
  await sourceRow.getByRole('checkbox').check();
  await rows.filter({ has: page.locator(`a[href="${clonePath}"]`) }).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Compare' }).click();
  const compare = page.getByTestId('compare');
  await expect(compare.locator('tr[data-differs="yes"]').filter({ hasText: 'Emergencies' }).first()).toBeVisible();
  await expect(compare.locator('tr').filter({ hasText: 'Total (Rs M)' })).toContainText('10.00');

  // The budget book in all three formats.
  for (const [id, ext] of [['export-xlsx', '.xlsx'], ['export-pptx', '.pptx'], ['export-pdf', '.pdf']] as const) {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId(id).click()]);
    expect(download.suggestedFilename().startsWith('Budget-book-') && download.suggestedFilename().endsWith(ext)).toBe(true);
  }
});

test('W132 R&M Budget: Keep me signed in keeps the session on this computer; unticked, only until the browser closes', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByLabel('Keep me signed in')).toBeChecked();
  await page.getByLabel('Email').fill('costs@tcf.test');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  expect(await page.evaluate(() => Boolean(localStorage.getItem('mqi-budget-session')))).toBe(true);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByLabel('Keep me signed in').uncheck();
  await page.getByLabel('Email').fill('costs@tcf.test');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  expect(await page.evaluate(() => [Boolean(localStorage.getItem('mqi-budget-session')), Boolean(sessionStorage.getItem('mqi-budget-session'))])).toEqual([false, true]);
  await page.reload(); // the same tab: still signed in
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  // The choice is remembered for the next sign-in; tick it back for the other tests.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Keep me signed in')).not.toBeChecked();
});
