import type { CampusBreakup, CampusBreakupCore, CampusBreakupCount, CampusBreakupRegion, CapturedSchool, OutsideScopeCampus, UnsafeLevelCounts } from './api';
import { effectiveLevel, observedFromItems, observedFromPlan } from './safety-review';
import type { ObservedSafety, SafetyLevel, SafetyRuling } from './safety-review';
import type { School } from './types';

/**
 * v2 (W63, 2026-11-09): the campus survey plan — every campus in the R&M master sheet with its
 * survey category — and the dashboard breakup built from it. The plan lives in the "Campus Survey
 * Plan" tab of the responses spreadsheet (one row per campus, copied from the master sheet), so the
 * department can change a category or a Safe/Unsafe assessment there without a new app version.
 *
 * Categories (they add up to the total, as in the master sheet):
 *   - PSSP/PSRP Deduction    separate budget, not surveyed
 *   - Done without App       checked before the app (100-list); Safe or Unsafe from that check
 *   - Last 5 Year Exemption  built in the last five years, not surveyed
 *   - Survey with App        to be surveyed with this app; progress and Safe/Unsafe come from the app
 */
export const PLAN_TAB = 'Campus Survey Plan';
export const PLAN_HEADER = ['School IDs', 'E Compound No', 'Campus', 'Region', 'Survey Category', 'Assessment'] as const;

/**
 * v2 (W64, 2026-11-09): campuses in the R&M Plan 2026-27 — "Planned in this year" in the
 * Structural Condition Assessment sheet. Surveying one of them comes with a second activity:
 * preparing its BOQ. The tab holds School ID, Campus, E-Compound and Region only.
 */
export const RM_PLAN_TAB = 'R&M Plan 2026-27';
export const RM_PLAN_HEADER = ['School ID', 'Campus', 'E-Compound', 'Region'] as const;
export const RM_PLAN_REMINDER = 'This campus is in the R&M Plan 2026-27. Remember to prepare its BOQ as well (a separate activity).';

/** School IDs of the planned campuses (each cell may list several, e.g. "1784 | 2211"). */
export function rmPlanIds(rows: readonly Record<string, string>[]): Set<string> {
  return new Set(rows.flatMap((r) => splitIds(r['School ID'])));
}

/**
 * The IDs a plan row is matched on for an app campus: its units' School IDs (W68). Only a list
 * without them (older data) falls back to the Campus ID; mixing the two matched the wrong campus
 * when one campus's Campus ID equals another's School ID.
 */
export const unitSchoolIds = (s: { schoolId: string; schoolIds?: string[] }): string[] => (s.schoolIds?.length ? s.schoolIds : splitIds(s.schoolId));

/** Marks the schools whose School ID is in the plan. */
export function markRmPlanned<S extends { schoolId: string; schoolIds?: string[] }>(schools: readonly S[], ids: ReadonlySet<string>): (S & { rmPlanned?: boolean })[] {
  if (!ids.size) return [...schools];
  return schools.map((s) => (unitSchoolIds(s).some((id) => ids.has(id)) ? { ...s, rmPlanned: true } : s));
}

/** W126: the categories outside the survey target (they may still be surveyed and ruled by HOCO). */
export const isExemptCategory = (category: string): boolean => category === 'PSSP/PSRP Deduction' || category === 'Last 5 Year Exemption';

export const PLAN_CATEGORIES = ['PSSP/PSRP Deduction', 'Done without App', 'Last 5 Year Exemption', 'Survey with App'] as const;
export type PlanCategory = (typeof PLAN_CATEGORIES)[number];

export interface PlanCampus {
  ids: string[];
  eCompoundNo: string;
  name: string;
  region: string;
  category: PlanCategory | '';
  /** Done without App only: "Safe" or "Unsafe". */
  assessment: string;
}

export const splitIds = (s: string | undefined): string[] =>
  String(s ?? '')
    .split(/[|,;/\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);

/** Campus names compared without case, punctuation or the word "campus". */
export const normName = (s: string | undefined): string =>
  String(s ?? '')
    .toLowerCase()
    .replace(/campus/g, '')
    .replace(/[^a-z0-9]/g, '');

export function parsePlan(rows: readonly Record<string, string>[]): PlanCampus[] {
  return rows
    .map((r) => {
      const category = (PLAN_CATEGORIES as readonly string[]).find((c) => c.toLowerCase() === (r['Survey Category'] ?? '').trim().toLowerCase());
      return {
        ids: splitIds(r['School IDs']),
        eCompoundNo: (r['E Compound No'] ?? '').trim(),
        name: (r['Campus'] ?? '').trim(),
        region: (r['Region'] ?? '').trim(),
        category: (category ?? '') as PlanCategory | '',
        assessment: (r['Assessment'] ?? '').trim(),
      };
    })
    .filter((c) => c.name || c.ids.length);
}

/** Finds the plan campus for an app campus: a shared School ID, else the same name. */
export function planIndex(plan: readonly PlanCampus[]): (school: { schoolId: string; name: string }) => PlanCampus | undefined {
  const byId = new Map<string, PlanCampus>();
  const byName = new Map<string, PlanCampus>();
  for (const c of plan) {
    for (const id of c.ids) if (!byId.has(id)) byId.set(id, c);
    const n = normName(c.name);
    if (n && !byName.has(n)) byName.set(n, c);
  }
  return (school) => {
    for (const id of splitIds(school.schoolId)) {
      const hit = byId.get(id);
      if (hit) return hit;
    }
    return byName.get(normName(school.name));
  };
}

const count = (campuses: number, eCompounds: number): CampusBreakupCount => ({ campuses, eCompounds });

/**
 * The breakup, in the master sheet's numbers. E-compounds follow the master's own rule: an
 * e-compound drops out at the first step that leaves it with no campus still in scope, so the
 * e-compound column adds up to the total too.
 * v2 (W65): the same breakup for each region (the dashboard's region filter), and the campuses
 * behind the two notes (not in the app's list; surveyed outside the Survey with App list).
 */
/**
 * W68: a survey carries its Campus ID; the plan lists School IDs. A surveyed campus is looked up by
 * its units' School IDs (from the app's list), by the Campus ID only when the list doesn't know it.
 */
function surveyKey(appSchools: readonly School[]): (s: CapturedSchool) => { schoolId: string; name: string } {
  const idsOfCampus = new Map(appSchools.map((a) => [a.schoolId, unitSchoolIds(a)]));
  return (s) => ({ schoolId: (idsOfCampus.get(s.schoolId) ?? [s.schoolId]).join(' | '), name: s.name });
}

/**
 * W123: the App campus (Campus ID) of a plan campus — by its units' School IDs, else its name or another
 * name — so HOCO's rulings, kept by Campus ID, reach the plan's campuses. '' when the App's list lacks it.
 */
export function planCampusIds(appSchools: readonly School[]): (c: PlanCampus) => string {
  const byUnit = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const a of appSchools) {
    for (const id of unitSchoolIds(a)) if (!byUnit.has(id)) byUnit.set(id, a.schoolId);
    for (const n of [a.name, ...(a.otherNames ?? [])].map(normName)) if (n && !byName.has(n)) byName.set(n, a.schoolId);
  }
  return (c) => {
    for (const id of c.ids) {
      const hit = byUnit.get(id);
      if (hit) return hit;
    }
    return byName.get(normName(c.name)) ?? '';
  };
}

export function campusBreakup(
  plan: readonly PlanCampus[],
  captured: readonly CapturedSchool[],
  appSchools: readonly School[] = [],
  /** W123: HOCO rulings in force, by Campus ID. */
  rulings: Readonly<Record<string, SafetyRuling>> = {},
): CampusBreakup {
  const find = planIndex(plan);
  const key = surveyKey(appSchools);
  const regionOf = (s: CapturedSchool) => find(key(s))?.region || s.region;
  const regions = [...new Set(plan.map((c) => c.region).filter(Boolean))].sort();
  const core = breakupCore(plan, captured, appSchools, rulings);
  const perRegion: Record<string, CampusBreakupCore> = {};
  for (const region of regions)
    perRegion[region] = breakupCore(
      plan.filter((c) => c.region === region),
      captured.filter((s) => regionOf(s) === region),
      appSchools,
      rulings,
    );
  const byRegion: CampusBreakupRegion[] = regions.map((region) => {
    const r = perRegion[region]!;
    return {
      region,
      total: r.total.campuses,
      pssp: r.pssp.campuses,
      doneWithoutApp: r.doneWithoutApp.campuses,
      safe: r.doneWithoutApp.safe,
      unsafe: r.doneWithoutApp.unsafe,
      last5: r.last5.campuses,
      withApp: r.withApp.campuses,
      surveyed: r.withApp.surveyed,
      surveyedUnsafe: r.withApp.surveyedUnsafe,
      remaining: r.withApp.remaining,
    };
  });
  return { ...core, byRegion, regions: perRegion };
}

function breakupCore(plan: readonly PlanCampus[], captured: readonly CapturedSchool[], appSchools: readonly School[], rulings: Readonly<Record<string, SafetyRuling>>): CampusBreakupCore {
  const find = planIndex(plan);
  const key = surveyKey(appSchools);
  const ecosWith = (cats: readonly PlanCategory[]) => new Set(plan.filter((c) => c.eCompoundNo && cats.includes(c.category as PlanCategory)).map((c) => c.eCompoundNo));
  const allEcos = new Set(plan.map((c) => c.eCompoundNo).filter(Boolean)).size;
  const inDone = ecosWith(['Done without App', 'Last 5 Year Exemption', 'Survey with App']).size;
  const inLast5 = ecosWith(['Last 5 Year Exemption', 'Survey with App']).size;
  const inApp = ecosWith(['Survey with App']).size;
  const of = (cat: PlanCategory) => plan.filter((c) => c.category === cat);
  // W123: HOCO's ruling, where there is one, decides Safe or Unsafe.
  const campusIdOf = planCampusIds(appSchools);
  const rulingOf = (c: PlanCampus) => {
    const id = campusIdOf(c);
    return id ? rulings[id] : undefined;
  };
  const isUnsafe = (c: PlanCampus) => effectiveLevel(observedFromPlan(c.assessment), rulingOf(c)) !== null;
  const isSafe = (c: PlanCampus) => !isUnsafe(c) && (Boolean(rulingOf(c)) || /^safe$/i.test(c.assessment));

  // Surveyed with the app: the dashboard's campuses (latest real survey each), matched to the plan.
  const surveyed = new Map<PlanCampus, CapturedSchool>();
  // W126: exempted campuses may be surveyed too; they are counted with the exempted, not "outside".
  const exemptSurveyed = new Map<PlanCampus, CapturedSchool>();
  const outside: OutsideScopeCampus[] = [];
  for (const s of captured) {
    const c = find(key(s));
    if (c && c.category === 'Survey with App') {
      if (!surveyed.has(c)) surveyed.set(c, s);
    } else if (c && isExemptCategory(c.category)) {
      if (!exemptSurveyed.has(c)) exemptSurveyed.set(c, s);
    } else outside.push({ name: s.name, schoolId: s.schoolId, region: c?.region || s.region, category: c?.category || 'Not in the plan' });
  }
  const levelOf = (c: PlanCampus) => {
    const s = surveyed.get(c);
    return s ? effectiveLevel(observedFromItems(s.unsafeItems), s.ruling) : null;
  };
  const appUnsafe = (c: PlanCampus) => levelOf(c) !== null;
  const withApp = of('Survey with App');
  const surveyedList = withApp.filter((c) => surveyed.has(c));

  // Campuses to survey that the app's campus list doesn't have (they can't be picked yet).
  const appFind = planIndex(
    // W73: a campus's other names count too (a renamed TBD campus, another spelling).
    appSchools.flatMap((s) => [s.name, ...(s.otherNames ?? [])].map((name) => ({ ids: unitSchoolIds(s), eCompoundNo: '', name, region: '', category: '' as const, assessment: '' }))),
  );
  const notInAppList = appSchools.length ? withApp.filter((c) => !c.ids.some((id) => appFind({ schoolId: id, name: '' })) && !appFind({ schoolId: '', name: c.name })) : [];

  const done = of('Done without App');
  const exempt = plan.filter((c) => isExemptCategory(c.category));
  const exemptLevel = (c: PlanCampus) => {
    const s = exemptSurveyed.get(c);
    return s ? effectiveLevel(observedFromItems(s.unsafeItems), s.ruling ?? rulingOf(c)) : effectiveLevel('none', rulingOf(c));
  };
  // W136: the Unsafe campuses by level, as the Safe/Unsafe table counts them.
  const levels = (xs: { level: SafetyLevel; ruled: boolean }[]): UnsafeLevelCounts => ({
    criticalVerified: xs.filter((x) => x.level === 'critical' && x.ruled).length,
    criticalUnverified: xs.filter((x) => x.level === 'critical' && !x.ruled).length,
    partial: xs.filter((x) => x.level === 'partial').length,
    unrecorded: xs.filter((x) => x.level === 'unsafe').length,
  });
  const planLevel = (c: PlanCampus, observed: ObservedSafety) => ({ level: effectiveLevel(observed, rulingOf(c)), ruled: Boolean(rulingOf(c)) });
  const unsafeLevels = {
    without: levels([
      ...done.map((c) => planLevel(c, observedFromPlan(c.assessment))),
      ...withApp.filter((c) => !surveyed.has(c)).map((c) => planLevel(c, 'none')),
      ...exempt.filter((c) => !exemptSurveyed.has(c)).map((c) => planLevel(c, 'none')),
    ]),
    with: levels(surveyedList.map((c) => ({ level: levelOf(c), ruled: Boolean(surveyed.get(c)?.ruling) }))),
  };
  return {
    unsafeLevels,
    total: count(plan.length, allEcos),
    pssp: count(of('PSSP/PSRP Deduction').length, allEcos - inDone),
    doneWithoutApp: { ...count(done.length, inDone - inLast5), safe: done.filter(isSafe).length, unsafe: done.filter(isUnsafe).length },
    last5: count(of('Last 5 Year Exemption').length, inLast5 - inApp),
    withApp: {
      ...count(withApp.length, inApp),
      surveyed: surveyedList.length,
      surveyedUnsafe: surveyedList.filter(appUnsafe).length,
      // W74: of those, Critically Unsafe (Soundness, ceiling cracks, Column).
      surveyedCritical: surveyedList.filter((c) => levelOf(c) === 'critical').length,
      // W127: only HOCO's ruling makes Critically Unsafe final; the survey's finding alone is "to be verified".
      surveyedCriticalVerified: surveyedList.filter((c) => levelOf(c) === 'critical' && surveyed.get(c)?.ruling?.status === 'critical').length,
      surveyedSafe: surveyedList.filter((c) => !appUnsafe(c)).length,
      remaining: withApp.length - surveyedList.length,
      hocoUnsafeNotSurveyed: withApp.filter((c) => !surveyed.has(c) && effectiveLevel('none', rulingOf(c)) !== null).length,
      eCompoundsVisited: new Set(surveyedList.map((c) => c.eCompoundNo).filter(Boolean)).size,
      notInAppList: notInAppList.length,
      notInAppListCampuses: notInAppList.map((c) => ({ name: c.name, region: c.region, eCompoundNo: c.eCompoundNo })),
    },
    exemptReview: {
      surveyed: exempt.filter((c) => exemptSurveyed.has(c)).length,
      unsafe: exempt.filter((c) => exemptLevel(c) !== null).length,
      hocoUnsafeNotSurveyed: exempt.filter((c) => !exemptSurveyed.has(c) && effectiveLevel('none', rulingOf(c)) !== null).length,
    },
    surveyedOutsidePlan: outside.length,
    outsidePlanCampuses: outside,
  };
}

/**
 * v2 (W65): the dashboard's hierarchy, by the owner's rules:
 *   Total = Exempted (PSSP/PSRP + Last 5 yr) + In scope (Done without App + Survey with App)
 *   In scope = Assessed (Done without App + captured from the list) + Pending (list, not yet surveyed)
 *   Assessed = Safe + Unsafe, each Without App / With App.
 * Surveys outside the Survey with App list are in no total. `checks` names any rule that fails.
 */
export interface BreakupView {
  total: number;
  totalEco: number;
  exempted: number;
  exemptedEco: number;
  scope: number;
  assessed: number;
  assessedWithout: number;
  /** W129: of those, marked Unsafe by HOCO with the MQI App survey pending. */
  hocoWithout: number;
  assessedWith: number;
  pending: number;
  pendingVisits: number;
  safe: { without: number; with: number; total: number };
  unsafe: { without: number; with: number; total: number };
  failed: string[];
}

export function breakupView(b: CampusBreakupCore): BreakupView {
  // W129: a campus HOCO marked Unsafe before any MQI App survey has its result: it counts as Assessed
  // Without App (Unsafe), not Pending; an exempted one moves from Exempted into the scope the same way.
  const hocoPlan = b.withApp.hocoUnsafeNotSurveyed ?? 0;
  const hocoExempt = b.exemptReview?.hocoUnsafeNotSurveyed ?? 0;
  const hoco = hocoPlan + hocoExempt;
  const exempted = b.pssp.campuses + b.last5.campuses - hocoExempt;
  const scope = b.doneWithoutApp.campuses + b.withApp.campuses + hocoExempt;
  const assessedWithout = b.doneWithoutApp.campuses + hoco;
  const assessed = assessedWithout + b.withApp.surveyed;
  const pending = b.withApp.remaining - hocoPlan;
  const safe = { without: b.doneWithoutApp.safe, with: b.withApp.surveyedSafe, total: b.doneWithoutApp.safe + b.withApp.surveyedSafe };
  const unsafe = { without: b.doneWithoutApp.unsafe + hoco, with: b.withApp.surveyedUnsafe, total: b.doneWithoutApp.unsafe + hoco + b.withApp.surveyedUnsafe };
  const failed: string[] = [];
  if (exempted + scope !== b.total.campuses) failed.push('Exempted + In scope ≠ Total');
  if (assessed + pending !== scope) failed.push('Assessed + Pending ≠ In scope');
  if (safe.total + unsafe.total !== assessed) failed.push('Safe + Unsafe ≠ Assessed');
  return {
    total: b.total.campuses,
    totalEco: b.total.eCompounds,
    exempted,
    exemptedEco: b.pssp.eCompounds + b.last5.eCompounds,
    scope,
    assessed,
    assessedWithout,
    hocoWithout: hoco,
    assessedWith: b.withApp.surveyed,
    pending,
    pendingVisits: b.withApp.eCompounds - b.withApp.eCompoundsVisited,
    safe,
    unsafe,
    failed,
  };
}
