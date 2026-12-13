import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { PASSWORD } from './helpers';

/**
 * W125 (2026-12-13): the HOCO review's first step assigns a Structural Consultant: picked from a dropdown,
 * or a new one added straight away (it joins the dropdown at once). The review list filters by consultant.
 */
async function signIn(page: Page, email: string) {
  await page.goto('/');
  await page.getByPlaceholder('you@example.com').fill(email);
  await page.getByPlaceholder('Your password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('link', { name: 'View dashboard' })).toBeVisible();
}

test('W125: a Verifier adds a new Structural Consultant, assigns them, reuses them from the dropdown, filters by them', async ({ page }) => {
  test.setTimeout(180_000);
  const consultant = `Engr. Test Consultant ${Date.now() % 100000}`;
  await page.setViewportSize({ width: 380, height: 820 });
  await signIn(page, 'verifier@tcf.test');
  await page.getByRole('link', { name: 'View dashboard' }).click();
  const panel = page.getByTestId('hoco-review');
  const list = page.getByTestId('campus-list');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await panel.getByLabel('Review status').selectOption('all');

  // First campus: add a new consultant straight from the review.
  const first = list.getByTestId('review-row').first();
  const firstName = (await first.locator('.font-semibold').first().textContent())!.trim();
  await first.getByRole('button', { name: /Review|Change ruling/ }).click();
  const step = first.getByTestId('consultant-step');
  await expect(step).toContainText('Step 1 · Structural Consultant');
  await expect(first.getByTestId('ruling-form')).toContainText('Step 2 · HOCO ruling');
  await step.getByLabel('Structural Consultant').selectOption('__new__');
  await step.getByRole('button', { name: 'Add and assign' }).click();
  await expect(step.getByRole('alert')).toContainText("consultant's full name");
  await step.getByLabel('New consultant name').fill(consultant);
  await step.getByRole('button', { name: 'Add and assign' }).click();
  await expect(step.getByTestId('consultant-assigned')).toContainText(consultant, { timeout: 20_000 });

  // Second campus: the new consultant is already in the dropdown.
  const second = list.getByTestId('review-row').nth(1);
  await second.getByRole('button', { name: /Review|Change ruling/ }).click();
  const step2 = second.getByTestId('consultant-step');
  await step2.getByLabel('Structural Consultant').selectOption(consultant);
  await step2.getByRole('button', { name: 'Assign' }).click();
  await expect(step2.getByTestId('consultant-assigned')).toContainText(consultant, { timeout: 20_000 });
  await second.getByRole('button', { name: 'Cancel' }).click();

  // The list filters by consultant.
  await panel.getByLabel('Consultant filter').selectOption(consultant);
  await expect(list.getByTestId('review-row')).toHaveCount(2, { timeout: 20_000 });
  await expect(list.getByTestId('row-consultant').first()).toContainText(consultant);

  // Clean up: remove both assignments (the consultant stays in the list).
  for (let i = 0; i < 2; i++) {
    const row = list.getByTestId('review-row').first();
    // W129: a row keeps its form open in the one list; open it only when it is closed.
    if (!(await row.getByTestId('consultant-step').isVisible())) await row.getByRole('button', { name: /Review|Change ruling/ }).click();
    await row.getByTestId('consultant-step').getByRole('button', { name: 'Remove' }).click();
    await expect(list.getByTestId('review-row')).toHaveCount(1 - i, { timeout: 20_000 });
  }
  await panel.getByLabel('Consultant filter').selectOption('');
  await page.getByLabel('Search campuses').fill(firstName);
  await expect(list.getByTestId('review-row').first()).not.toContainText(consultant);
});
