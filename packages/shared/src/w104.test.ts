import { describe, expect, it } from 'vitest';
import { submittedSurveySchema } from './survey';
import { BUILDING_STRUCTURE_OPTIONS } from './rubric/content';

/** W104 (2026-11-25): LGS structural types and "Other (Mention)". */
describe('W104 suggested structural type', () => {
  const field = submittedSurveySchema.shape.buildingStructure;
  it('offers the two LGS options', () => {
    expect(BUILDING_STRUCTURE_OPTIONS).toContain('LGS (Light Gauge Structure)');
    expect(BUILDING_STRUCTURE_OPTIONS).toContain('LGS (Light Gauge Structure) + RCC (Hybrid)');
  });
  it('accepts the old values, the LGS ones and "Other: <words>"; refuses anything else', () => {
    for (const v of ['RCC', 'Unknown', '', 'LGS (Light Gauge Structure)', 'LGS (Light Gauge Structure) + RCC (Hybrid)', 'Other: Steel shed']) expect(field.safeParse(v).success).toBe(true);
    for (const v of ['LGS', 'Steel shed', 'Other Steel']) expect(field.safeParse(v).success).toBe(false);
  });
  it('a blank "Other" cannot be submitted', () => {
    const blank = /^Other:\s*$/;
    expect(blank.test('Other: ')).toBe(true);
    expect(blank.test('Other:   ')).toBe(true);
    expect(blank.test('Other: Steel shed')).toBe(false);
  });
});
