import { SAFETY_RULINGS_HEADER, SAFETY_RULINGS_TAB, observedFromItems, observedFromPlan, planCampusIds, safetyRulePayload } from '@mqi/shared';
import type { ObservedSafety, SafetyRuleResult } from '@mqi/shared';
import type { Ctx } from './context';
import { fail } from './errors';
import { appendByHeader } from './responses';
import * as reads from './reads';

/** What the campus was before HOCO ruled: its latest App survey, else the plan's check, else not assessed. */
function observedOf(ctx: Ctx, campusId: string): ObservedSafety {
  const d = reads.dashboard(ctx);
  const surveyed = d.schools.find((s) => s.schoolId === campusId);
  if (surveyed) return observedFromItems(surveyed.unsafeItems);
  const campusIdOf = planCampusIds(reads.schools(ctx).schools);
  const done = reads.planCampuses(ctx).find((c) => c.category === 'Done without App' && campusIdOf(c) === campusId);
  return done ? observedFromPlan(done.assessment) : 'none';
}

/**
 * W123: safety.rule — a Verifier (HOCO), or an Admin, rules a campus Critically Unsafe, Partially Unsafe
 * or Safe, or withdraws the ruling. One row is appended to the log (one atomic append, no lock needed);
 * the dashboard's cached copy is dropped so the ruling shows, and counts, at once.
 */
export function rule(ctx: Ctx, raw: unknown): SafetyRuleResult {
  const me = ctx.requireUser();
  const p = safetyRulePayload.parse(raw);
  const campus = reads.schools(ctx).schools.find((s) => s.schoolId === p.campusId);
  if (!campus) return fail('VALIDATION', 'This campus is not in the campus list.');
  if (p.status !== 'withdraw' && p.remark.length < 3) fail('VALIDATION', "Write HOCO's remark (a few words on why).");
  const observed = observedOf(ctx, p.campusId);
  const row = {
    'Ruled At': ctx.nowIso,
    'Campus ID': campus.schoolId,
    Campus: campus.name,
    Region: campus.region ?? '',
    Ruling: p.status === 'withdraw' ? 'withdrawn' : p.status,
    Observed: observed,
    Remark: p.remark,
    'Ruled By': me.name,
    'Ruled By ID': me.id,
  };
  appendByHeader(ctx.env, SAFETY_RULINGS_TAB, SAFETY_RULINGS_HEADER, [row]);
  reads.forgetDashboard(ctx.env);
  if (p.status === 'withdraw') return { ruling: null };
  return {
    ruling: { campusId: campus.schoolId, name: campus.name, region: campus.region ?? '', status: p.status, observed, remark: p.remark, by: me.name, at: ctx.nowIso },
  };
}
