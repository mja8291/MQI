import { can, opsRegionPayload, opsReviewPayload, opsSendPayload, opsSwapPayload, opsWithdrawPayload, siblingsOf, uuidv7, zoneKey } from '@mqi/shared';
import type { OpsRegionState, OpsRegionStatus, OpsReview, OpsReviewDetail, OpsSwap, OpsUnit, SessionUser } from '@mqi/shared';
import type { Ctx } from './context';
import { fail } from './errors';
import { audit, budgetRows, budgetTable, budgetPort } from './budget';
import type { Row } from './system';

/**
 * W133: the Operations review of the R&M shortlist (see packages/shared/src/budget/ops.ts). Kept in
 * the R&M Budget spreadsheet: Ops Reviews, Ops Units (the shortlist and pool as sent), Ops Regions
 * (each region's state) and Ops Swaps. Operations accounts see their own region or zone only.
 */

const norm = (s: string) => s.trim().toLowerCase();
const isEngineering = (u: SessionUser) => can(u.role, 'budget');

/** Region → zone, from the budget's Region Zones tab. */
function zonesOf(ctx: Ctx): Map<string, string> {
  return new Map(budgetRows(ctx.env, 'ZONES').filter((r) => r.region).map((r) => [norm(r.region ?? ''), r.zone ?? '']));
}

/** Whether this account covers the region (Engineering covers every region). */
function covers(u: SessionUser, region: string, zone: string): boolean {
  if (isEngineering(u)) return true;
  const scope = u.scope ?? '';
  if (!scope) return false;
  if (u.role === 'REGIONAL_OPS') return norm(scope) === norm(region);
  if (u.role === 'ZONAL_OPS') return zoneKey(scope) === zoneKey(zone);
  return false;
}

const toStatus = (r: Row): OpsRegionStatus => ({
  region: r.region ?? '',
  zone: r.zone ?? '',
  state: (r.state as OpsRegionState) || 'reviewing',
  note: r.note ?? '',
  by: r.by ?? '',
  at: r.at ?? '',
});

function toReview(r: Row, regions: OpsRegionStatus[]): OpsReview {
  return {
    id: r.id ?? '',
    scenarioId: r.scenarioId ?? '',
    scenarioName: r.scenarioName ?? '',
    cycleId: r.cycleId ?? '',
    cycleName: r.cycleName ?? '',
    note: r.note ?? '',
    sentBy: r.sentBy ?? '',
    sentAt: r.sentAt ?? '',
    status: r.status === 'closed' ? 'closed' : 'open',
    regions,
  };
}

const parseList = (v: string | undefined): { campusId: string; name: string }[] => {
  try {
    const x = JSON.parse(v || '[]') as unknown;
    return Array.isArray(x) ? (x as { campusId: string; name: string }[]) : [];
  } catch {
    return [];
  }
};

function toSwap(r: Row): OpsSwap {
  return {
    id: r.id ?? '',
    region: r.region ?? '',
    categoryId: r.categoryId ?? '',
    categoryName: r.categoryName ?? '',
    outId: r.outId ?? '',
    outName: r.outName ?? '',
    outSiblings: parseList(r.outSiblings),
    inId: r.inId ?? '',
    inName: r.inName ?? '',
    inSiblings: parseList(r.inSiblings),
    reason: r.reason ?? '',
    by: r.by ?? '',
    at: r.at ?? '',
  };
}

function toUnit(r: Row): OpsUnit {
  const score = r.score === '' || r.score === undefined ? null : Number(r.score);
  return {
    campusId: r.campusId ?? '',
    name: r.name ?? '',
    region: r.region ?? '',
    area: r.area ?? '',
    eCompoundNo: r.eCompoundNo ?? '',
    band: r.band ?? '',
    score: Number.isFinite(score) ? score : null,
    unsafe: r.unsafe ?? '',
    role: (r.role as OpsUnit['role']) || 'pool',
    categoryId: r.categoryId ?? '',
    categoryName: r.categoryName ?? '',
    hostId: r.hostId ?? '',
  };
}

const regionKey = (reviewId: string, region: string) => `${reviewId}|${norm(region)}`;

/** The regions of a review this account may see. */
function myRegions(ctx: Ctx, reviewId: string): OpsRegionStatus[] {
  const me = ctx.requireUser();
  return budgetRows(ctx.env, 'OPS_REGIONS')
    .filter((r) => r.reviewId === reviewId)
    .map(toStatus)
    .filter((s) => covers(me, s.region, s.zone))
    .sort((a, b) => a.zone.localeCompare(b.zone) || a.region.localeCompare(b.region));
}

function openReview(ctx: Ctx, reviewId: string): Row {
  const r = budgetTable(ctx.env, 'OPS_REVIEWS', 'id').get(reviewId);
  if (!r) return fail('NOT_FOUND', 'Review not found.');
  return r;
}

// ---- Engineering ----

export function send(ctx: Ctx, raw: unknown): OpsReview {
  const p = opsSendPayload.parse(raw);
  const me = ctx.requireUser();
  const scenario = budgetTable(ctx.env, 'SCENARIOS', 'id').get(p.scenarioId);
  if (!scenario) return fail('NOT_FOUND', 'Scenario not found.');
  const cycle = budgetTable(ctx.env, 'CYCLES', 'id').get(scenario.cycleId ?? '');
  const shortlisted = p.units.filter((u) => u.role !== 'pool');
  if (!shortlisted.length) fail('VALIDATION', 'This scenario has no campus on its shortlist.');
  const reviews = budgetTable(ctx.env, 'OPS_REVIEWS', 'id');
  // A scenario sent again replaces its earlier open review.
  for (const r of reviews.all()) if (r.scenarioId === p.scenarioId && r.status !== 'closed') reviews.update(r.id ?? '', { status: 'closed' });
  const id = uuidv7(ctx.env.crypto.randomBytes, ctx.nowMs);
  const row = { id, scenarioId: p.scenarioId, scenarioName: scenario.name ?? '', cycleId: scenario.cycleId ?? '', cycleName: cycle?.name ?? '', note: p.note, sentBy: me.name, sentAt: ctx.nowIso, status: 'open' };
  reviews.insert(row);
  const unitCols = ['reviewId', 'campusId', 'name', 'region', 'area', 'eCompoundNo', 'band', 'score', 'unsafe', 'role', 'categoryId', 'categoryName', 'hostId'] as const;
  const port = budgetPort(ctx.env, 'OPS_UNITS');
  const header = port.header();
  port.append(p.units.map((u) => header.map((h) => (h === 'reviewId' ? id : h === 'score' ? (u.score === null ? '' : String(u.score)) : unitCols.includes(h as never) ? String(u[h as keyof OpsUnit] ?? '') : ''))));
  const zones = zonesOf(ctx);
  const regions = [...new Set(shortlisted.map((u) => u.region).filter(Boolean))].sort();
  const regionTable = budgetTable(ctx.env, 'OPS_REGIONS', 'key');
  for (const region of regions) regionTable.insert({ key: regionKey(id, region), reviewId: id, region, zone: zones.get(norm(region)) ?? '', state: 'reviewing', note: '', by: me.name, at: ctx.nowIso });
  audit(ctx, 'ops.send', id, { scenarioId: p.scenarioId, units: shortlisted.length, regions });
  return toReview(row, myRegions(ctx, id));
}

export function close(ctx: Ctx, raw: unknown): { ok: true } {
  const { reviewId } = opsReviewPayload.parse(raw);
  openReview(ctx, reviewId);
  budgetTable(ctx.env, 'OPS_REVIEWS', 'id').update(reviewId, { status: 'closed' });
  audit(ctx, 'ops.close', reviewId, {});
  return { ok: true };
}

// ---- everyone with opsReview ----

export function list(ctx: Ctx): { reviews: OpsReview[] } {
  const me = ctx.requireUser();
  const regions = budgetRows(ctx.env, 'OPS_REGIONS').map((r) => ({ reviewId: r.reviewId ?? '', s: toStatus(r) }));
  const reviews = budgetRows(ctx.env, 'OPS_REVIEWS')
    .filter((r) => r.id)
    .map((r) => toReview(r, regions.filter((x) => x.reviewId === r.id && covers(me, x.s.region, x.s.zone)).map((x) => x.s)))
    // Operations see the open reviews that have one of their regions; Engineering sees every review.
    .filter((r) => isEngineering(me) || (r.status === 'open' && r.regions.length))
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt));
  return { reviews };
}

export function get(ctx: Ctx, raw: unknown): OpsReviewDetail {
  const { reviewId } = opsReviewPayload.parse(raw);
  const row = openReview(ctx, reviewId);
  const regions = myRegions(ctx, reviewId);
  if (!regions.length && !isEngineering(ctx.requireUser())) fail('FORBIDDEN', 'None of your regions is in this review.');
  const mine = new Set(regions.map((r) => norm(r.region)));
  const units = budgetRows(ctx.env, 'OPS_UNITS')
    .filter((r) => r.reviewId === reviewId && mine.has(norm(r.region ?? '')))
    .map(toUnit);
  const swaps = budgetRows(ctx.env, 'OPS_SWAPS')
    .filter((r) => r.reviewId === reviewId && !r.withdrawnAt && mine.has(norm(r.region ?? '')))
    .map(toSwap);
  return { review: toReview(row, regions), units, swaps };
}

/** The region's state, checked against what this account may do there. */
function regionFor(ctx: Ctx, reviewId: string, region: string): { status: OpsRegionStatus; key: string } {
  const row = openReview(ctx, reviewId);
  if (row.status === 'closed') fail('CONFLICT', 'This review is closed.');
  const key = regionKey(reviewId, region);
  const r = budgetTable(ctx.env, 'OPS_REGIONS', 'key').get(key);
  if (!r) return fail('NOT_FOUND', `${region} is not in this review.`);
  const status = toStatus(r);
  if (!covers(ctx.requireUser(), status.region, status.zone)) fail('FORBIDDEN', `${status.region} is not one of your regions.`);
  return { status, key };
}

/** Who may change a region's list now: the region while it has it, the zone until it approves. */
function mayEdit(u: SessionUser, state: OpsRegionState): boolean {
  if (u.role === 'REGIONAL_OPS') return state === 'reviewing';
  if (u.role === 'ZONAL_OPS') return state === 'reviewing' || state === 'submitted';
  return false;
}

export function swap(ctx: Ctx, raw: unknown): OpsSwap {
  const p = opsSwapPayload.parse(raw);
  const me = ctx.requireUser();
  const units = budgetRows(ctx.env, 'OPS_UNITS').filter((r) => r.reviewId === p.reviewId).map(toUnit);
  const out = units.find((u) => u.campusId === p.outId);
  const into = units.find((u) => u.campusId === p.inId);
  if (!out || !into) return fail('NOT_FOUND', 'Campus not found in this review.');
  const { status } = regionFor(ctx, p.reviewId, out.region);
  if (!mayEdit(me, status.state)) fail('FORBIDDEN', status.state === 'reviewing' ? 'Only Operations staff swap campuses.' : `${status.region} is ${status.state === 'submitted' ? 'with the zone' : 'past review'}: it can't be changed now.`);
  if (norm(into.region) !== norm(out.region)) fail('VALIDATION', 'Swap within the same region.');
  const active = budgetRows(ctx.env, 'OPS_SWAPS').filter((r) => r.reviewId === p.reviewId && !r.withdrawnAt).map(toSwap);
  const swappedOut = new Set(active.flatMap((s) => [s.outId, ...s.outSiblings.map((x) => x.campusId)]));
  const swappedIn = new Set(active.flatMap((s) => [s.inId, ...s.inSiblings.map((x) => x.campusId)]));
  if (out.role !== 'primary') fail('VALIDATION', 'Swap a Main Stream campus; its siblings go with it.');
  if (swappedOut.has(out.campusId)) fail('CONFLICT', `${out.name} is already swapped out.`);
  if (into.role !== 'pool' || swappedIn.has(into.campusId)) fail('VALIDATION', `${into.name} is already on the shortlist.`);
  // A campus swapped in earlier and now swapped out again: the earlier swap is withdrawn instead.
  if (swappedIn.has(out.campusId)) fail('VALIDATION', `${out.name} was swapped in: withdraw that swap instead.`);
  const outSiblings = units.filter((u) => u.role === 'sibling' && u.hostId === out.campusId).map((u) => ({ campusId: u.campusId, name: u.name }));
  const inSiblings = siblingsOf(units, into.campusId, ['pool'])
    .filter((u) => !swappedIn.has(u.campusId))
    .map((u) => ({ campusId: u.campusId, name: u.name }));
  const row = {
    id: uuidv7(ctx.env.crypto.randomBytes, ctx.nowMs),
    reviewId: p.reviewId,
    region: out.region,
    categoryId: out.categoryId,
    categoryName: out.categoryName,
    outId: out.campusId,
    outName: out.name,
    outSiblings: JSON.stringify(outSiblings),
    inId: into.campusId,
    inName: into.name,
    inSiblings: JSON.stringify(inSiblings),
    reason: p.reason,
    by: `${me.name} (${me.role === 'ZONAL_OPS' ? 'Zone' : 'Region'})`,
    at: ctx.nowIso,
    withdrawnAt: '',
    withdrawnBy: '',
  };
  budgetTable(ctx.env, 'OPS_SWAPS', 'id').insert(row);
  audit(ctx, 'ops.swap', row.id, { reviewId: p.reviewId, out: out.campusId, in: into.campusId });
  return toSwap(row);
}

export function withdraw(ctx: Ctx, raw: unknown): { ok: true } {
  const p = opsWithdrawPayload.parse(raw);
  const t = budgetTable(ctx.env, 'OPS_SWAPS', 'id');
  const s = t.get(p.swapId);
  if (!s || s.reviewId !== p.reviewId || s.withdrawnAt) return fail('NOT_FOUND', 'Swap not found.');
  const { status } = regionFor(ctx, p.reviewId, s.region ?? '');
  if (!mayEdit(ctx.requireUser(), status.state)) fail('FORBIDDEN', `${status.region} can't be changed now.`);
  t.update(p.swapId, { withdrawnAt: ctx.nowIso, withdrawnBy: ctx.requireUser().name });
  audit(ctx, 'ops.withdraw', p.swapId, { reviewId: p.reviewId });
  return { ok: true };
}

/** A region moves on: submitted by the region, approved or returned by the zone, applied or returned by Engineering. */
export function region(ctx: Ctx, raw: unknown): OpsRegionStatus {
  const p = opsRegionPayload.parse(raw);
  const me = ctx.requireUser();
  const { status, key } = regionFor(ctx, p.reviewId, p.region);
  const zone = me.role === 'ZONAL_OPS';
  const eng = isEngineering(me);
  const s = status.state;
  let next: OpsRegionState | null = null;
  if (p.action === 'submit' && (me.role === 'REGIONAL_OPS' || zone) && s === 'reviewing') next = 'submitted';
  if (p.action === 'approve' && zone && (s === 'submitted' || s === 'reviewing')) next = 'approved';
  if (p.action === 'return' && ((zone && s === 'submitted') || (eng && s === 'approved'))) next = 'reviewing';
  if (p.action === 'applied' && eng && s === 'approved') next = 'applied';
  if (!next) return fail('FORBIDDEN', `You can't ${p.action === 'applied' ? 'apply' : p.action} ${status.region} now (${s}).`);
  if (p.action === 'return' && p.note.length < 3) fail('VALIDATION', 'Write why it goes back.');
  const fields = { state: next, note: p.note, by: `${me.name}${zone ? ' (Zone)' : eng ? ' (Engineering)' : ' (Region)'}`, at: ctx.nowIso };
  const row = budgetTable(ctx.env, 'OPS_REGIONS', 'key').update(key, fields);
  audit(ctx, `ops.region.${p.action}`, key, fields);
  return toStatus(row);
}
