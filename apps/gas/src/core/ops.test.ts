import { beforeEach, describe, expect, test } from 'vitest';
import { API_VERSION, applySwaps, defaultScenarioConfig, regionView } from '@mqi/shared';
import type { AdminUser, ApiResponse, BudgetCycle, OpsReview, OpsReviewDetail, OpsSwap, OpsUnit, Scenario, WhoAmI } from '@mqi/shared';
import { createMemoryEnv } from '../adapters/memory';
import type { MemoryEnv } from '../adapters/memory';
import { DEV_PASSWORD, seedDevEnv } from '../dev/server';
import { handleRequest } from './router';

/** W133 (2026-12-14): the Operations review of the R&M shortlist. */

let env: MemoryEnv;
function call<T = unknown>(action: string, payload: unknown = {}, session?: string): ApiResponse<T> {
  return handleRequest(env, JSON.stringify({ action, apiVersion: API_VERSION, auth: session ? { session } : undefined, payload })) as ApiResponse<T>;
}
function ok<T>(r: ApiResponse<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.data;
}
const code = (r: ApiResponse<unknown>) => (r.ok ? 'ok' : r.error.code);
const login = (email: string) => ok(call<WhoAmI>('auth.login', { email, password: DEV_PASSWORD })).sessionToken;

const unit = (campusId: string, name: string, region: string, eCompoundNo: string, role: OpsUnit['role'], hostId = ''): OpsUnit => ({
  campusId,
  name,
  region,
  area: '',
  eCompoundNo,
  band: 'Poor',
  score: 40,
  unsafe: '',
  role,
  categoryId: role === 'pool' ? '' : 'c1',
  categoryName: role === 'pool' ? '' : 'Poor campuses',
  hostId,
});
const UNITS = [
  unit('947', 'OGS Trust Campus', 'South West', 'S/1/10', 'primary'),
  unit('948', 'OGS Trust Campus II', 'South West', 'S/1/10', 'sibling', '947'),
  unit('107', 'Fazalillahi Campus-I', 'South West', 'SW/6/99', 'pool'),
  unit('9901', 'GGPS Sample', 'South West', 'SW/6/99', 'pool'),
  unit('1306', 'Zia Campus', 'North', 'N/9/09', 'primary'),
  unit('1400', 'North Pool Campus', 'North', '', 'pool'),
];

let costs: string;
let reviewId: string;

beforeEach(() => {
  env = createMemoryEnv();
  seedDevEnv(env);
  costs = login('costs@tcf.test');
  const cycle = ok(call<BudgetCycle>('budget.cycle.save', { name: 'FY 2027-28', surveyFrom: '2026-07-01', surveyTo: '2027-06-30' }, costs));
  const sc = ok(call<Scenario>('budget.scenario.save', { cycleId: cycle.id, name: 'Base', config: defaultScenarioConfig() }, costs));
  ok(call('budget.zones.save', { rows: [{ region: 'South West', zone: 'Southern Zone' }, { region: 'North', zone: 'Northern' }] }, costs));
  reviewId = ok(call<OpsReview>('ops.send', { scenarioId: sc.id, note: 'Please review', units: UNITS }, costs)).id;
});

describe('W133 Operations review', () => {
  test('only Engineering sends; Operations see their own region or zone, never the budget', () => {
    const regional = login('regional@tcf.test');
    const zonal = login('zonal@tcf.test');
    expect(code(call('ops.send', { scenarioId: 'x', units: UNITS }, regional))).toBe('FORBIDDEN');
    expect(code(call('budget.state', {}, regional))).toBe('FORBIDDEN');
    expect(code(call('budget.campuses', { cycleId: 'x' }, zonal))).toBe('FORBIDDEN');
    expect(code(call('ops.list', {}, login('surveyor@tcf.test')))).toBe('FORBIDDEN');

    const mine = ok(call<{ reviews: OpsReview[] }>('ops.list', {}, regional)).reviews;
    expect(mine).toHaveLength(1);
    expect(mine[0]!.regions.map((r) => r.region)).toEqual(['South West']);
    const zone = ok(call<OpsReviewDetail>('ops.get', { reviewId }, zonal));
    expect(zone.review.regions.map((r) => [r.region, r.zone, r.state])).toEqual([['South West', 'Southern Zone', 'reviewing']]);
    expect(zone.units.every((u) => u.region === 'South West')).toBe(true);
    expect(ok(call<OpsReviewDetail>('ops.get', { reviewId }, costs)).review.regions).toHaveLength(2);
  });

  test('a region swaps a Main Stream campus with its siblings, submits; the zone approves; Engineering applies', () => {
    const regional = login('regional@tcf.test');
    const zonal = login('zonal@tcf.test');
    expect(code(call('ops.swap', { reviewId, outId: '948', inId: '107', reason: 'Sibling alone' }, regional))).toBe('VALIDATION');
    expect(code(call('ops.swap', { reviewId, outId: '1306', inId: '1400', reason: 'Not my region' }, regional))).toBe('FORBIDDEN');
    expect(code(call('ops.swap', { reviewId, outId: '947', inId: '107', reason: '' }, regional))).toBe('VALIDATION');
    const s = ok(call<OpsSwap>('ops.swap', { reviewId, outId: '947', inId: '107', reason: 'Roof repaired by the donor last year' }, regional));
    expect(s.outSiblings.map((x) => x.campusId)).toEqual(['948']);
    expect(s.inSiblings.map((x) => x.campusId)).toEqual(['9901']);
    expect(s.categoryId).toBe('c1');
    expect(code(call('ops.swap', { reviewId, outId: '947', inId: '9901', reason: 'Again' }, regional))).toBe('CONFLICT');

    const d = ok(call<OpsReviewDetail>('ops.get', { reviewId }, regional));
    const v = regionView(d.units, d.swaps, 'South West');
    expect(v.sent).toEqual({ mainStream: 1, siblings: 1, units: 2 });
    expect(v.now).toEqual({ mainStream: 1, siblings: 1, units: 2 });
    expect(v.groups.map((g) => g.main.campusId)).toEqual(['107']);
    expect(v.pool).toEqual([]);

    expect(code(call('ops.region', { reviewId, region: 'South West', action: 'approve' }, regional))).toBe('FORBIDDEN');
    expect(ok(call<{ state: string }>('ops.region', { reviewId, region: 'South West', action: 'submit' }, regional)).state).toBe('submitted');
    expect(code(call('ops.withdraw', { reviewId, swapId: s.id }, regional))).toBe('FORBIDDEN'); // with the zone now
    expect(code(call('ops.region', { reviewId, region: 'South West', action: 'return' }, zonal))).toBe('VALIDATION'); // a note is needed
    expect(code(call('ops.region', { reviewId, region: 'North', action: 'approve' }, zonal))).toBe('FORBIDDEN'); // another zone
    expect(code(call('ops.region', { reviewId, region: 'South West', action: 'applied' }, costs))).toBe('FORBIDDEN'); // not approved yet
    expect(ok(call<{ state: string }>('ops.region', { reviewId, region: 'South West', action: 'approve', note: 'Agreed' }, zonal)).state).toBe('approved');
    expect(code(call('ops.swap', { reviewId, outId: '107', inId: '9901', reason: 'Late change' }, zonal))).toBe('FORBIDDEN');
    expect(ok(call<{ state: string }>('ops.region', { reviewId, region: 'South West', action: 'applied' }, costs)).state).toBe('applied');
  });

  test('a zone returns a region with a note; a withdrawn swap is gone', () => {
    const regional = login('regional@tcf.test');
    const zonal = login('zonal@tcf.test');
    const s = ok(call<OpsSwap>('ops.swap', { reviewId, outId: '947', inId: '107', reason: 'Roof repaired' }, regional));
    ok(call('ops.region', { reviewId, region: 'South West', action: 'submit' }, regional));
    const back = ok(call<{ state: string; note: string }>('ops.region', { reviewId, region: 'South West', action: 'return', note: 'Check the sibling count' }, zonal));
    expect(back).toMatchObject({ state: 'reviewing', note: 'Check the sibling count' });
    ok(call('ops.withdraw', { reviewId, swapId: s.id }, regional));
    expect(ok(call<OpsReviewDetail>('ops.get', { reviewId }, regional)).swaps).toEqual([]);
  });

  test('a scenario sent again replaces its open review; a closed review is not listed for Operations', () => {
    const regional = login('regional@tcf.test');
    const scenarioId = ok(call<OpsReviewDetail>('ops.get', { reviewId }, costs)).review.scenarioId;
    const again = ok(call<OpsReview>('ops.send', { scenarioId, units: UNITS }, costs));
    const list = ok(call<{ reviews: OpsReview[] }>('ops.list', {}, regional)).reviews;
    expect(list.map((r) => r.id)).toEqual([again.id]);
    ok(call('ops.close', { reviewId: again.id }, costs));
    expect(ok(call<{ reviews: OpsReview[] }>('ops.list', {}, regional)).reviews).toEqual([]);
  });

  test('an Operations account needs its region or zone', () => {
    const admin = login('admin@tcf.test');
    expect(code(call('admin.users.create', { name: 'Area Lead', email: 'lead@tcf.test', role: 'REGIONAL_OPS' }, admin))).toBe('VALIDATION');
    ok(call('admin.users.create', { name: 'Area Lead', email: 'lead@tcf.test', role: 'REGIONAL_OPS', scope: 'North' }, admin));
    const users = ok(call<{ users: AdminUser[] }>('admin.users.list', {}, admin)).users;
    expect(users.find((u) => u.email === 'lead@tcf.test')).toMatchObject({ role: 'REGIONAL_OPS', scope: 'North' });
    expect(ok(call<WhoAmI>('auth.whoami', {}, login('regional@tcf.test'))).user.scope).toBe('South West');
  });
});

describe('W133 applying swaps to the scenario', () => {
  test('the campus swapped out is kept out of every campus category; the one swapped in joins its category', () => {
    const config = defaultScenarioConfig();
    const first = config.categories.find((c) => c.kind === 'campus')!;
    const swap: OpsSwap = { id: 's', region: 'South West', categoryId: first.id, categoryName: first.name, outId: '947', outName: '', outSiblings: [], inId: '107', inName: '', inSiblings: [], reason: 'r', by: '', at: '' };
    const next = applySwaps(config, [swap]);
    for (const c of next.categories.filter((x) => x.kind === 'campus')) expect(c.excludeIds).toContain('947');
    expect(next.categories.find((c) => c.id === first.id)!.includeIds).toContain('107');
    expect(config.categories.find((c) => c.id === first.id)!.includeIds ?? []).not.toContain('107'); // the original is untouched
  });
});
