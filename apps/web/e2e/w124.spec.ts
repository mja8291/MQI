import { expect, test } from '@playwright/test';
import { addRoof, devState, faults, installAndSignIn, lastSurveyId, reviewAndSubmit, rowsOf, startSurvey } from './helpers';

/**
 * W124 (2026-12-05): a report being made shows a progress bar under the Online tag. Tapping the same
 * button again while it is made is ignored (one file); a different button makes its own report with its
 * own bar, at the same time.
 */
test('W124: one progress bar per report; repeated taps ignored; two reports at once', async ({ page }) => {
  test.setTimeout(180_000);
  await installAndSignIn(page);
  await startSurvey(page, /^OGS Trust Campus South West/);
  await addRoof(page);
  await reviewAndSubmit(page);
  const id = await lastSurveyId(page);
  await expect.poll(async () => rowsOf(await devState(), id).length, { timeout: 60_000 }).toBe(1);

  await page.goto('/dashboard');
  const row = page.getByTestId('score-stack').first().locator('xpath=..');
  const pdf = row.getByRole('button', { name: /as PDF$/ });
  const xls = row.getByRole('button', { name: /as Excel$/ });
  await expect(pdf).toHaveText('PDF', { timeout: 20_000 });

  const files: string[] = [];
  page.on('download', (d) => files.push(d.suggestedFilename()));
  // The server answers slowly, so both reports are still being made while we look.
  await faults({ delayMs: 3000, actions: ['surveys.get'] });
  try {
    await pdf.click();
    await pdf.click();
    await pdf.click();
    await xls.click();
    const bars = page.getByTestId('download-job');
    await expect(bars).toHaveCount(2);
    await expect(bars.nth(0)).toContainText(/^PDF · OGS Trust Campus/);
    await expect(bars.nth(1)).toContainText(/^Excel · OGS Trust Campus/);
    await expect(pdf).toHaveText('…');
    await expect(pdf).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByTestId('download-progress').getByRole('progressbar')).toHaveCount(2);
  } finally {
    await faults({});
  }
  await expect.poll(() => files.length, { timeout: 60_000 }).toBe(2);
  expect(files.filter((f) => f.endsWith('.pdf'))).toHaveLength(1);
  expect(files.filter((f) => f.endsWith('.xlsx'))).toHaveLength(1);
  await expect(page.getByTestId('download-job').first()).toContainText('Ready');
  await expect(page.getByTestId('download-job')).toHaveCount(0, { timeout: 10_000 });
  await expect(pdf).toHaveText('PDF');
});
