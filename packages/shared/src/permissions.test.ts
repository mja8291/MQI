import { describe, expect, test } from 'vitest';
import { can, canWrite } from './permissions';

describe('permissions', () => {
  test('W135: a Verifier (HOCO) may survey and send their own photos, not anyone else\'s', () => {
    expect(can('VERIFIER', 'survey')).toBe(true);
    expect(canWrite('VERIFIER', 'survey', 'u1', undefined)).toBe(true);
    expect(canWrite('VERIFIER', 'survey', 'u1', 'u1')).toBe(true);
    expect(canWrite('VERIFIER', 'survey', 'u1', 'u2')).toBe(false);
    expect(can('VERIFIER', 'safetyReview')).toBe(true);
  });
  test('Reviewers, Cost Managers and Operations still cannot survey', () => {
    for (const r of ['REVIEWER', 'COST_MANAGER', 'REGIONAL_OPS', 'ZONAL_OPS'] as const) expect(can(r, 'survey')).toBe(false);
  });
});
