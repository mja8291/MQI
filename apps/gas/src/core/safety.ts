import { ASSIGNMENTS_HEADER, ASSIGNMENTS_TAB, CONSULTANTS_HEADER, CONSULTANTS_TAB, consultantKey, safetyAssignPayload, SAFETY_RULINGS_HEADER, SAFETY_RULINGS_TAB, observedFromItems, observedFromPlan, planCampusIds, safetyRulePayload } from '@mqi/shared';
import type { ObservedSafety, SafetyAssignResult, SafetyRuleResult } from '@mqi/shared';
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
  const consultant = reads.consultantAssignments(ctx)[campus.schoolId]?.consultant ?? '';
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
    Consultant: consultant,
  };
  appendByHeader(ctx.env, SAFETY_RULINGS_TAB, SAFETY_RULINGS_HEADER, [row]);
  reads.forgetDashboard(ctx.env);
  if (p.status === 'withdraw') return { ruling: null };
  return {
    ruling: { campusId: campus.schoolId, name: campus.name, region: campus.region ?? '', status: p.status, observed, remark: p.remark, by: me.name, at: ctx.nowIso, ...(consultant ? { consultant } : {}) },
  };
}

/**
 * W125: safety.assign — the step before the ruling: HOCO (or an Admin) assigns a Structural Consultant
 * to a campus, or removes the assignment (consultant ''). A name not yet in the list (compared without
 * case or extra spaces) is added to it first, so a new consultant can be entered straight from the
 * review. Append-only, like the rulings; the dashboard's cached copy is dropped.
 */
export function assign(ctx: Ctx, raw: unknown): SafetyAssignResult {
  const me = ctx.requireUser();
  const p = safetyAssignPayload.parse(raw);
  const campus = reads.schools(ctx).schools.find((s) => s.schoolId === p.campusId);
  if (!campus) return fail('VALIDATION', 'This campus is not in the campus list.');
  const name = p.consultant.replace(/\s+/g, ' ');
  let consultants = reads.structuralConsultants(ctx);
  let chosen = name;
  if (name) {
    if (name.length < 3) return fail('VALIDATION', "Write the consultant's full name.");
    const known = consultants.find((c) => consultantKey(c.name) === consultantKey(name));
    if (known) chosen = known.name;
    else {
      appendByHeader(ctx.env, CONSULTANTS_TAB, CONSULTANTS_HEADER, [{ Name: name, Contact: p.contact, 'Added At': ctx.nowIso, 'Added By': me.name }]);
      consultants = [...consultants, { name, contact: p.contact }].sort((a, b) => a.name.localeCompare(b.name));
    }
  }
  appendByHeader(ctx.env, ASSIGNMENTS_TAB, ASSIGNMENTS_HEADER, [
    { 'Assigned At': ctx.nowIso, 'Campus ID': campus.schoolId, Campus: campus.name, Region: campus.region ?? '', Consultant: chosen, Note: p.note, 'Assigned By': me.name },
  ]);
  reads.forgetDashboard(ctx.env);
  return {
    assignment: chosen ? { campusId: campus.schoolId, consultant: chosen, note: p.note, by: me.name, at: ctx.nowIso } : null,
    consultants,
  };
}
