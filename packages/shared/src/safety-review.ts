import { unsafeLevel } from './safety-levels';

/**
 * W123 (2026-12-04): HOCO rulings on a campus's Unsafe status.
 *
 * A Verifier (HOCO), or an Admin with "HOCO consultation" on, may rule a campus Critically Unsafe,
 * Partially Unsafe or Safe — whatever the survey (or the Campus Survey Plan's check) observed — and may
 * mark a campus not surveyed yet as Unsafe directly. The ruling is kept per campus (Campus ID) and stays
 * until HOCO changes or withdraws it, a later survey included (owner's decision, 2026-12-04). It is the
 * status counted everywhere: the dashboard's Safe/Unsafe totals and the R&M Budget's Unsafe categories.
 * The survey's own observation stays on record and is shown beside it, in a mild colour when ruled out.
 *
 * The rulings are an append-only log (one row per decision) in the responses spreadsheet; the latest row
 * per campus is the ruling in force, and a "withdrawn" row removes it.
 */
export const SAFETY_RULINGS_TAB = 'HOCO Safety Rulings';
export const SAFETY_RULINGS_HEADER = ['Ruled At', 'Campus ID', 'Campus', 'Region', 'Ruling', 'Observed', 'Remark', 'Ruled By', 'Ruled By ID'] as const;

export const RULING_STATUSES = ['critical', 'partial', 'safe'] as const;
export type RulingStatus = (typeof RULING_STATUSES)[number];

/**
 * What the campus was before HOCO's ruling: from its latest App survey, or the Campus Survey Plan's
 * check ("unsafe" there has no level), or "none" when it hasn't been assessed.
 */
export type ObservedSafety = 'critical' | 'partial' | 'unsafe' | 'safe' | 'none';

/** The status a campus is counted with: Critically / Partially Unsafe, Unsafe without a level (plan check), or null (Safe or not assessed). */
export type SafetyLevel = 'critical' | 'partial' | 'unsafe' | null;

export interface SafetyRuling {
  campusId: string;
  name: string;
  region: string;
  status: RulingStatus;
  observed: ObservedSafety;
  remark: string;
  by: string;
  at: string;
}

export type RulingKind = 'confirmed' | 'downgraded' | 'upgraded' | 'added';

export const RULING_LABEL: Record<RulingStatus, string> = { critical: 'Critically Unsafe', partial: 'Partially Unsafe', safe: 'Safe' };
export const OBSERVED_LABEL: Record<ObservedSafety, string> = {
  critical: 'Critically Unsafe',
  partial: 'Partially Unsafe',
  unsafe: 'Unsafe (level not recorded)',
  safe: 'Safe',
  none: 'Not assessed',
};

const RANK: Record<ObservedSafety, number> = { none: 0, safe: 0, partial: 1, unsafe: 1.5, critical: 2 };

/** How a ruling relates to what was observed. A campus never assessed is "added" by HOCO. */
export function rulingKind(r: Pick<SafetyRuling, 'status' | 'observed'>): RulingKind {
  if (r.observed === 'none') return 'added';
  const a = RANK[r.observed];
  const b = RANK[r.status];
  return a === b ? 'confirmed' : b < a ? 'downgraded' : 'upgraded';
}

/** The line under a campus: "Ruled out by HOCO", "Downgraded to Partially Unsafe by HOCO", … */
export function rulingNote(r: Pick<SafetyRuling, 'status' | 'observed'>): string {
  const kind = rulingKind(r);
  if (kind === 'confirmed') return `${RULING_LABEL[r.status]}, confirmed by HOCO`;
  if (kind === 'downgraded') return r.status === 'safe' ? 'Ruled out by HOCO' : `Downgraded to ${RULING_LABEL[r.status]} by HOCO`;
  if (kind === 'upgraded') return `Marked ${RULING_LABEL[r.status]} by HOCO`;
  return r.status === 'safe' ? 'Marked Safe by HOCO (MQI App survey pending)' : `Marked ${RULING_LABEL[r.status]} by HOCO (MQI App survey pending)`;
}

/** The survey's observation, from its unsafe items. */
export function observedFromItems(items: readonly string[] | undefined): ObservedSafety {
  return unsafeLevel(items) ?? 'safe';
}

/** The Campus Survey Plan's "Safe" / "Unsafe" check of a campus done without the App. */
export function observedFromPlan(assessment: string): ObservedSafety {
  return /^unsafe$/i.test(assessment.trim()) ? 'unsafe' : /^safe$/i.test(assessment.trim()) ? 'safe' : 'none';
}

/** The status counted: HOCO's ruling when there is one, else the observation. */
export function effectiveLevel(observed: ObservedSafety, ruling?: Pick<SafetyRuling, 'status'> | null): SafetyLevel {
  if (ruling) return ruling.status === 'safe' ? null : ruling.status;
  return observed === 'critical' || observed === 'partial' || observed === 'unsafe' ? observed : null;
}

/** Critically Unsafe (or Unsafe with no level recorded) with no HOCO ruling yet: waiting for the Verifier. */
export function pendingReview(observed: ObservedSafety, ruling?: unknown): boolean {
  return !ruling && (observed === 'critical' || observed === 'unsafe');
}

/** The rulings in force, by Campus ID: the latest row per campus; a "withdrawn" row removes the ruling. */
export function parseRulings(rows: readonly Record<string, string>[]): Record<string, SafetyRuling> {
  const out: Record<string, SafetyRuling> = {};
  for (const r of rows) {
    const campusId = (r['Campus ID'] ?? '').trim();
    if (!campusId) continue;
    const status = (r['Ruling'] ?? '').trim().toLowerCase();
    if (status === 'withdrawn') {
      delete out[campusId];
      continue;
    }
    if (!(RULING_STATUSES as readonly string[]).includes(status)) continue;
    const observed = (r['Observed'] ?? '').trim().toLowerCase();
    out[campusId] = {
      campusId,
      name: (r['Campus'] ?? '').trim(),
      region: (r['Region'] ?? '').trim(),
      status: status as RulingStatus,
      observed: (['critical', 'partial', 'unsafe', 'safe', 'none'].includes(observed) ? observed : 'none') as ObservedSafety,
      remark: (r['Remark'] ?? '').trim(),
      by: (r['Ruled By'] ?? '').trim(),
      at: (r['Ruled At'] ?? '').trim(),
    };
  }
  return out;
}
