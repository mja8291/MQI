import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { API_VERSION, defaultScenarioConfig } from '@mqi/shared';

/** W133 (2026-12-14): the Operations review of the R&M shortlist, end to end. */

const PASSWORD = 'mqi-dev-pass-1';
const API = 'http://localhost:8787/api';

async function call<T>(request: APIRequestContext, action: string, payload: unknown, session?: string): Promise<T> {
  const r = await request.post(API, { data: { action, apiVersion: API_VERSION, auth: session ? { session } : undefined, payload } });
  const body = (await r.json()) as { ok: boolean; data: T; error?: { message: string } };
  if (!body.ok) throw new Error(`${action}: ${body.error?.message}`);
  return body.data;
}

async function signIn(page: Page, email: string) {
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

const unit = (campusId: string, name: string, eCompoundNo: string, role: 'primary' | 'sibling' | 'pool', hostId = '') => ({
  campusId,
  name,
  region: 'South West',
  area: 'Gadap West I',
  eCompoundNo,
  band: 'Poor',
  score: 40,
  unsafe: '',
  role,
  categoryId: role === 'pool' ? '' : 'c-poor',
  categoryName: role === 'pool' ? '' : 'Poor',
  hostId,
});

test('W133: a region swaps a campus with its siblings, the zone approves, Engineering applies; no costs shown to Operations', async ({ page, request }) => {
  const costs = (await call<{ sessionToken: string }>(request, 'auth.login', { email: 'costs@tcf.test', password: PASSWORD })).sessionToken;
  const state = await call<{ cycles: { id: string }[] }>(request, 'budget.state', {}, costs);
  const cycleId = state.cycles[0]?.id ?? (await call<{ id: string }>(request, 'budget.cycle.save', { name: 'FY 2031-32', surveyFrom: '2030-07-01', surveyTo: '2031-06-30' }, costs)).id;
  const sc = await call<{ id: string }>(request, 'budget.scenario.save', { cycleId, name: `Ops review ${Date.now()}`, config: defaultScenarioConfig() }, costs);
  await call(request, 'budget.zones.save', { rows: [{ region: 'South West', zone: 'Southern' }, { region: 'North', zone: 'Northern' }] }, costs);
  const units = [unit('947', 'OGS Trust Campus', 'S/1/10', 'primary'), unit('948', 'OGS Trust Campus II', 'S/1/10', 'sibling', '947'), unit('107', 'Fazalillahi Campus-I', 'SW/6/99', 'pool')];
  const review = await call<{ id: string }>(request, 'ops.send', { scenarioId: sc.id, note: 'Please check by Friday', units }, costs);

  // Regional: only the shortlist review, only South West, no budget figures.
  await signIn(page, 'regional@tcf.test');
  await expect(page.getByTestId('ops-reviews')).toBeVisible();
  await expect(page.getByText('Budget cycles')).toHaveCount(0);
  await page.goto(`/ops/${review.id}`);
  await expect(page.getByTestId('ops-counts')).toContainText('Units shortlisted2');
  await expect(page.getByLabel('Region').locator('option')).toHaveCount(1);
  await expect(page.getByText(/Rs\b/)).toHaveCount(0);
  await page.getByLabel('Campus to swap out').selectOption('947');
  await expect(page.getByTestId('ops-swap')).toContainText('Siblings leaving with it: OGS Trust Campus II');
  await page.getByLabel('Campus to swap in', { exact: true }).selectOption('107');
  await page.getByLabel('Reason for the swap').fill('Roof repaired by the donor last year');
  await page.getByRole('button', { name: 'Save the swap' }).click();
  await expect(page.getByTestId('ops-swaps')).toContainText('Fazalillahi Campus-I');
  await expect(page.getByTestId('ops-counts')).toContainText('Units shortlisted1');
  const dl = page.waitForEvent('download');
  await page.getByTestId('ops-export').click();
  expect((await dl).suggestedFilename()).toMatch(/^Shortlist-review-.*south-west\.xlsx$/i);
  await page.getByRole('button', { name: 'Submit to the zone' }).click();
  await expect(page.getByText('It is with the zone for approval.')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();

  // Zonal: approves.
  await signIn(page, 'zonal@tcf.test');
  await page.goto(`/ops/${review.id}`);
  await page.getByRole('button', { name: 'Approve: send to Engineering' }).click();
  await expect(page.getByText('Approved by the zone: Engineering is reviewing it.')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();

  // Engineering: applies the swap to the scenario.
  await signIn(page, 'costs@tcf.test');
  await page.goto(`/ops/${review.id}`);
  await page.getByRole('button', { name: 'Apply the swaps to the scenario' }).click();
  await expect(page.getByText('Engineering has applied it to the budget.')).toBeVisible();
  const after = await call<{ scenarios: { id: string; config: { categories: { kind: string; includeIds?: string[]; excludeIds?: string[] }[] } }[] }>(request, 'budget.state', {}, costs);
  const cats = after.scenarios.find((s) => s.id === sc.id)!.config.categories.filter((c) => c.kind === 'campus');
  expect(cats.every((c) => c.excludeIds?.includes('947'))).toBe(true);
  expect(cats.some((c) => c.includeIds?.includes('107'))).toBe(true);
});
