import { describe, expect, test } from 'vitest';
import { breakupView, campusBreakup, parsePlan } from './index';
import type { CapturedSchool, School } from './index';

/** W63 (2026-11-09): the campus breakup follows the R&M master sheet. */
const row = (ids: string, eco: string, name: string, region: string, cat: string, assessment = '') => ({
  'School IDs': ids,
  'E Compound No': eco,
  Campus: name,
  Region: region,
  'Survey Category': cat,
  Assessment: assessment,
});
const plan = parsePlan([
  row('1', 'E1', 'Alpha Campus', 'South', 'Survey with App'),
  row('2 | 3', 'E1', 'Beta Campus', 'South', 'Last 5 Year Exemption'),
  row('4', 'E2', 'Gamma Campus', 'South', 'Done without App', 'Safe'),
  row('5', 'E2', 'Delta Campus', 'North', 'Done without App', 'Unsafe'),
  row('6', 'E3', 'Eps Campus', 'North', 'PSSP/PSRP Deduction'),
  row('', 'E4', 'Zeta Campus', 'North', 'Survey with App'),
  row('7', 'E5', 'Eta Campus', 'North', 'Last 5 Year Exemption'),
]);
const captured = (schoolId: string, name: string, unsafe = false) => ({ schoolId, name, ...(unsafe ? { unsafeItems: ['Column'] } : {}) }) as CapturedSchool;

describe('W63 campus breakup', () => {
  test('categories add up; e-compounds drop out at the first step with nothing left in scope', () => {
    const b = campusBreakup(plan, []);
    expect(b.total).toEqual({ campuses: 7, eCompounds: 5 });
    expect(b.withApp.campuses).toBe(2);
    expect(b.withApp.eCompounds).toBe(2); // E1, E4
    expect(b.last5).toEqual({ campuses: 2, eCompounds: 1 }); // E5 (E1 stays for the app)
    expect(b.doneWithoutApp).toEqual({ campuses: 2, eCompounds: 1, safe: 1, unsafe: 1 }); // E2
    expect(b.pssp).toEqual({ campuses: 1, eCompounds: 1 }); // E3
    const e = b.total.eCompounds;
    expect(b.pssp.eCompounds + b.doneWithoutApp.eCompounds + b.last5.eCompounds + b.withApp.eCompounds).toBe(e);
  });

  test('app surveys match by School ID, else by name; Safe/Unsafe from the app; others are outside the plan', () => {
    const b = campusBreakup(plan, [captured('1', 'Alpha', true), captured('99', 'Zeta Campus'), captured('2', 'Beta Campus'), captured('42', 'Unknown')]);
    expect(b.withApp).toMatchObject({ surveyed: 2, surveyedUnsafe: 1, surveyedSafe: 1, remaining: 0, eCompoundsVisited: 2 });
    // W126: Beta is exempted: counted with the exempted, not outside. Unknown is not in the plan.
    expect(b.surveyedOutsidePlan).toBe(1);
    expect(b.exemptReview).toEqual({ surveyed: 1, unsafe: 0, hocoUnsafeNotSurveyed: 0 });
    const south = b.byRegion.find((r) => r.region === 'South')!;
    expect(south).toMatchObject({ total: 3, withApp: 1, surveyed: 1, surveyedUnsafe: 1, remaining: 0, doneWithoutApp: 1, safe: 1, unsafe: 0, last5: 1 });
  });

  test('campuses to survey that the app list lacks are counted', () => {
    const app = [{ schoolId: '1', name: 'Alpha Campus', region: 'South', area: '' }] as School[];
    expect(campusBreakup(plan, [], app).withApp.notInAppList).toBe(1); // Zeta
  });

  test('a category written differently still counts; unknown categories are ignored', () => {
    const p = parsePlan([row('1', 'E1', 'A', 'S', 'survey WITH app'), row('2', 'E1', 'B', 'S', 'Something else')]);
    expect(campusBreakup(p, []).withApp.campuses).toBe(1);
    expect(campusBreakup(p, []).total.campuses).toBe(2);
  });
});

/** W65 (2026-11-09): the dashboard hierarchy and its checks. */
describe('W65 breakup view', () => {
  test('Total = Exempted + In scope; In scope = Assessed + Pending; Assessed = Safe + Unsafe', () => {
    const b = campusBreakup(plan, [captured('1', 'Alpha', true), captured('42', 'Elsewhere')]);
    const v = breakupView(b);
    expect(v).toMatchObject({ total: 7, exempted: 3, scope: 4, assessed: 3, assessedWithout: 2, assessedWith: 1, pending: 1 });
    expect(v.safe).toEqual({ without: 1, with: 0, total: 1 });
    expect(v.unsafe).toEqual({ without: 1, with: 1, total: 2 });
    expect(v.failed).toEqual([]);
    // Outside the list: in no total, listed separately.
    expect(b.outsidePlanCampuses).toEqual([{ name: 'Elsewhere', schoolId: '42', region: undefined, category: 'Not in the plan' }]);
  });

  test('a Done without App campus with no Safe/Unsafe result fails the check', () => {
    const p = parsePlan([row('1', 'E1', 'A', 'S', 'Done without App', '')]);
    expect(breakupView(campusBreakup(p, [])).failed).toEqual(['Safe + Unsafe ≠ Assessed']);
  });

  test('each region has its own breakup, adding up to the whole', () => {
    const b = campusBreakup(plan, [captured('1', 'Alpha')]);
    const regions = Object.values(b.regions ?? {});
    expect(Object.keys(b.regions ?? {}).sort()).toEqual(['North', 'South']);
    expect(regions.reduce((a, r) => a + r.total.campuses, 0)).toBe(b.total.campuses);
    expect(b.regions!.South!.withApp.surveyed).toBe(1);
    expect(b.regions!.North!.withApp.surveyed).toBe(0);
  });
});

/** W126 (2026-12-13): exempted campuses may be surveyed, and HOCO may mark them Unsafe directly. */
describe('W126 exempted campuses', () => {
  test('a surveyed exempted campus counts with the exempted (Unsafe from its survey); a HOCO ruling marks one not surveyed', () => {
    const app = [
      { schoolId: 'C2', name: 'Beta Campus', region: 'South', area: '', schoolIds: ['2', '3'] },
      { schoolId: 'C6', name: 'Eps Campus', region: 'North', area: '', schoolIds: ['6'] },
      { schoolId: 'C7', name: 'Eta Campus', region: 'North', area: '', schoolIds: ['7'] },
    ] as unknown as School[];
    const ruling = { campusId: 'C6', name: 'Eps Campus', region: 'North', status: 'critical' as const, observed: 'none' as const, remark: 'r', by: 'V', at: '' };
    const b = campusBreakup(plan, [captured('C2', 'Beta Campus', true)], app, { C6: ruling });
    expect(b.exemptReview).toEqual({ surveyed: 1, unsafe: 2, hocoUnsafeNotSurveyed: 1 });
    expect(b.surveyedOutsidePlan).toBe(0);
    // W129: the one HOCO marked (not surveyed) counts as Assessed Without App, Unsafe; the totals still add up.
    const v = breakupView(b);
    expect(v).toMatchObject({ total: 7, exempted: 2, scope: 5, hocoWithout: 1 });
    expect(v.failed).toEqual([]);
  });
});

/** W127 (2026-12-13): Critically Unsafe is final only when HOCO verifies it; the rest are "to be verified". */
describe('W127 Critically Unsafe verified by HOCO', () => {
  test('a survey found Critically Unsafe counts as verified only with HOCO\'s Critically Unsafe ruling', () => {
    const p = parsePlan([row('1', 'E1', 'Alpha Campus', 'South', 'Survey with App'), row('8', 'E6', 'Theta Campus', 'South', 'Survey with App')]);
    const ruling = { campusId: '1', name: 'Alpha Campus', region: 'South', status: 'critical' as const, observed: 'critical' as const, remark: 'Reference from HOCO sheet.', by: 'V', at: '' };
    const b = campusBreakup(p, [{ ...captured('1', 'Alpha Campus', true), ruling }, captured('8', 'Theta Campus', true)]);
    expect(b.withApp).toMatchObject({ surveyedCritical: 2, surveyedCriticalVerified: 1 });
  });
});

/** W129 (2026-12-13): a campus HOCO marked Unsafe before its MQI App survey counts as Without App. */
describe('W129 HOCO-marked campuses count Without App', () => {
  test('a Survey with App campus HOCO marked Unsafe leaves Pending for Assessed Without App, Unsafe', () => {
    const p = parsePlan([row('1', 'E1', 'Alpha Campus', 'South', 'Survey with App'), row('8', 'E6', 'Theta Campus', 'South', 'Survey with App')]);
    const app = [{ schoolId: '8', name: 'Theta Campus', region: 'South', area: '' }] as School[];
    const ruling = { campusId: '8', name: 'Theta Campus', region: 'South', status: 'critical' as const, observed: 'none' as const, remark: 'r', by: 'V', at: '' };
    const v = breakupView(campusBreakup(p, [], app, { '8': ruling }));
    expect(v).toMatchObject({ scope: 2, assessed: 1, assessedWithout: 1, hocoWithout: 1, assessedWith: 0, pending: 1 });
    expect(v.unsafe).toEqual({ without: 1, with: 0, total: 1 });
    expect(v.failed).toEqual([]);
  });
});

/** W136 (2026-12-15): the Safe/Unsafe table splits Unsafe into Critically Unsafe (verified / to be verified) and Partially Unsafe. */
describe('W136 Unsafe by level', () => {
  test('Without App and With App, each by level; the split adds up to the Unsafe row', () => {
    const p = parsePlan([
      row('1', 'E1', 'Alpha Campus', 'South', 'Survey with App'),
      row('2', 'E1', 'Beta Campus', 'South', 'Survey with App'),
      row('3', 'E2', 'Gamma Campus', 'South', 'Survey with App'),
      row('4', 'E2', 'Delta Campus', 'South', 'Done without App', 'Unsafe'),
      row('5', 'E3', 'Eps Campus', 'South', 'Done without App', 'Unsafe'),
      row('6', 'E3', 'Zeta Campus', 'South', 'Done without App', 'Safe'),
      row('7', 'E4', 'Eta Campus', 'South', 'Survey with App'),
    ]);
    const app = ['1', '2', '3', '4', '5', '6', '7'].map((id) => ({ schoolId: id, name: 'x', region: 'South', area: '' })) as School[];
    const rule = (campusId: string, status: 'critical' | 'partial', observed: 'critical' | 'unsafe' | 'none') => ({ campusId, name: 'x', region: 'South', status, observed, remark: 'r', by: 'V', at: '' });
    const b = campusBreakup(
      p,
      [{ ...captured('1', 'Alpha Campus', true), ruling: rule('1', 'critical', 'critical') }, captured('2', 'Beta Campus', true), { ...captured('3', 'Gamma Campus'), unsafeItems: ['Ceiling seepage'] }],
      app,
      { '1': rule('1', 'critical', 'critical'), '5': rule('5', 'partial', 'unsafe'), '7': rule('7', 'critical', 'none') },
    );
    expect(b.unsafeLevels).toEqual({
      without: { criticalVerified: 1, criticalUnverified: 0, partial: 1, unrecorded: 1 },
      with: { criticalVerified: 1, criticalUnverified: 1, partial: 1, unrecorded: 0 },
    });
    const v = breakupView(b);
    expect(v.unsafe).toEqual({ without: 3, with: 3, total: 6 });
    expect(v.failed).toEqual([]);
  });
});
