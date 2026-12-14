import { z } from 'zod';
import type { BudgetCampus, BudgetResult, ScenarioConfig } from './types';

/**
 * W133 (2026-12-14): the Operations review of the R&M shortlist. Engineering (Cost Manager / Admin)
 * sends one scenario's shortlist (after the budget cut) for review. Regional Operations staff review
 * their region's list and may swap a Main Stream campus, with its siblings in the same e-compound,
 * for another campus of the region (with its siblings). Zonal Operations staff supervise the regions
 * of their zone: they may swap too, return a region with a note, or approve it. An approved region
 * comes back to Engineering, who applies its swaps to the scenario or sends it back.
 * Operations see campuses and the number of units only: never costs, rates or the budget.
 */

/** One campus of the review: shortlisted (Main Stream or sibling) or in the region's pool to swap in. */
export interface OpsUnit {
  campusId: string;
  name: string;
  region: string;
  area: string;
  eCompoundNo: string;
  band: string;
  score: number | null;
  /** 'critical' | 'partial' | '' */
  unsafe: string;
  role: 'primary' | 'sibling' | 'pool';
  /** Shortlisted: the category it is in. */
  categoryId: string;
  categoryName: string;
  /** A sibling: the Main Stream campus it goes with. */
  hostId: string;
}

export type OpsRegionState = 'reviewing' | 'submitted' | 'approved' | 'applied';

export const OPS_STATE_LABEL: Record<OpsRegionState, string> = {
  reviewing: 'With the region',
  submitted: 'Submitted to the zone',
  approved: 'Approved by the zone: with Engineering',
  applied: 'Applied by Engineering',
};

export interface OpsRegionStatus {
  region: string;
  zone: string;
  state: OpsRegionState;
  /** The last note (a zone's or Engineering's reason for returning it, or a submission note). */
  note: string;
  by: string;
  at: string;
}

export interface OpsSwap {
  id: string;
  region: string;
  categoryId: string;
  categoryName: string;
  outId: string;
  outName: string;
  outSiblings: { campusId: string; name: string }[];
  inId: string;
  inName: string;
  inSiblings: { campusId: string; name: string }[];
  reason: string;
  by: string;
  at: string;
}

export interface OpsReview {
  id: string;
  scenarioId: string;
  scenarioName: string;
  cycleId: string;
  cycleName: string;
  note: string;
  sentBy: string;
  sentAt: string;
  status: 'open' | 'closed';
  /** The regions the caller may see (all, for Engineering). */
  regions: OpsRegionStatus[];
}

export interface OpsReviewDetail {
  review: OpsReview;
  /** The caller's regions only. */
  units: OpsUnit[];
  swaps: OpsSwap[];
}

const unitSchema = z.object({
  campusId: z.string().min(1).max(20),
  name: z.string().max(160),
  region: z.string().max(80),
  area: z.string().max(80),
  eCompoundNo: z.string().max(40),
  band: z.string().max(20),
  score: z.number().nullable(),
  unsafe: z.string().max(20),
  role: z.enum(['primary', 'sibling', 'pool']),
  categoryId: z.string().max(40),
  categoryName: z.string().max(80),
  hostId: z.string().max(20),
});

export const opsSendPayload = z.object({
  scenarioId: z.string().min(1).max(64),
  note: z.string().trim().max(500).default(''),
  units: z.array(unitSchema).min(1).max(8000),
});
export const opsReviewPayload = z.object({ reviewId: z.string().min(1).max(64) });
export const opsSwapPayload = z.object({
  reviewId: z.string().min(1).max(64),
  outId: z.string().min(1).max(20),
  inId: z.string().min(1).max(20),
  reason: z.string().trim().min(3, 'Write the reason for the swap.').max(500),
});
export const opsWithdrawPayload = z.object({ reviewId: z.string().min(1).max(64), swapId: z.string().min(1).max(64) });
export const opsRegionPayload = z.object({
  reviewId: z.string().min(1).max(64),
  region: z.string().min(1).max(80),
  action: z.enum(['submit', 'approve', 'return', 'applied']),
  note: z.string().trim().max(500).default(''),
});

const bandOf = (c: BudgetCampus) => c.band ?? (c.score === null ? 'No survey' : '');

function unitOf(c: BudgetCampus, role: OpsUnit['role'], categoryId = '', categoryName = '', hostId = ''): OpsUnit {
  return {
    campusId: c.campusId,
    name: c.name,
    region: c.region,
    area: c.area,
    eCompoundNo: c.eCompoundNo,
    band: bandOf(c),
    score: c.score,
    unsafe: c.unsafe ?? '',
    role,
    categoryId,
    categoryName,
    hostId,
  };
}

/** The shortlist Engineering sends: every campus placed in a campus category (after an applied cut), and the rest as the pool. */
export function shortlistUnits(result: BudgetResult, campuses: readonly BudgetCampus[]): OpsUnit[] {
  const out: OpsUnit[] = [];
  const taken = new Set<string>();
  for (const r of result.categories) {
    if (r.category.kind !== 'campus') continue;
    for (const p of r.selected) {
      if (taken.has(p.campus.campusId)) continue;
      taken.add(p.campus.campusId);
      out.push(unitOf(p.campus, p.role, r.category.id, r.category.name, p.role === 'sibling' ? (p.hostId ?? '') : ''));
    }
  }
  for (const c of campuses) if (!taken.has(c.campusId) && c.region) out.push(unitOf(c, 'pool'));
  return out;
}

/** The siblings that go with a campus: the other campuses of its e-compound in these units. */
export function siblingsOf(units: readonly OpsUnit[], campusId: string, roles: readonly OpsUnit['role'][]): OpsUnit[] {
  const me = units.find((u) => u.campusId === campusId);
  if (!me?.eCompoundNo) return [];
  return units.filter((u) => u.campusId !== campusId && u.eCompoundNo === me.eCompoundNo && roles.includes(u.role));
}

export interface OpsRegionView {
  /** The shortlist as Engineering sent it. */
  sent: { mainStream: number; siblings: number; units: number };
  /** After the swaps. */
  now: { mainStream: number; siblings: number; units: number };
  /** The shortlist after the swaps, Main Stream campuses each with their siblings. */
  groups: { main: OpsUnit; siblings: OpsUnit[]; swappedIn?: OpsSwap }[];
  /** Pool campuses that can be swapped in (not already swapped in, and not a sibling of one). */
  pool: OpsUnit[];
}

/** One region's list after its swaps. */
export function regionView(units: readonly OpsUnit[], swaps: readonly OpsSwap[], region: string): OpsRegionView {
  const mine = units.filter((u) => u.region === region);
  const byId = new Map(mine.map((u) => [u.campusId, u]));
  const list = swaps.filter((s) => s.region === region);
  const outIds = new Set(list.flatMap((s) => [s.outId, ...s.outSiblings.map((x) => x.campusId)]));
  const inIds = new Set(list.flatMap((s) => [s.inId, ...s.inSiblings.map((x) => x.campusId)]));
  const count = (g: { siblings: unknown[] }[]) => ({ mainStream: g.length, siblings: g.reduce((t, x) => t + x.siblings.length, 0), units: g.reduce((t, x) => t + 1 + x.siblings.length, 0) });
  const sentGroups = mine.filter((u) => u.role === 'primary').map((main) => ({ main, siblings: mine.filter((u) => u.role === 'sibling' && u.hostId === main.campusId) }));
  // Siblings whose Main Stream campus is in another region still count where they are.
  const orphans = mine.filter((u) => u.role === 'sibling' && !byId.get(u.hostId));
  const kept = sentGroups.filter((g) => !outIds.has(g.main.campusId)).map((g) => ({ ...g, siblings: g.siblings.filter((s) => !outIds.has(s.campusId)) }));
  const added = list.map((s) => ({
    main: { ...(byId.get(s.inId) ?? ({ campusId: s.inId, name: s.inName, region, area: '', eCompoundNo: '', band: '', score: null, unsafe: '', role: 'pool' } as OpsUnit)), role: 'primary' as const, categoryId: s.categoryId, categoryName: s.categoryName },
    siblings: s.inSiblings.map((x) => ({ ...(byId.get(x.campusId) ?? ({ campusId: x.campusId, name: x.name, region, area: '', eCompoundNo: '', band: '', score: null, unsafe: '', role: 'pool' } as OpsUnit)), role: 'sibling' as const, hostId: s.inId })),
    swappedIn: s,
  }));
  const orphanCount = orphans.length;
  const sent = count(sentGroups);
  const now = count([...kept, ...added]);
  return {
    sent: { ...sent, siblings: sent.siblings + orphanCount, units: sent.units + orphanCount },
    now: { ...now, siblings: now.siblings + orphans.filter((o) => !outIds.has(o.campusId)).length, units: now.units + orphans.filter((o) => !outIds.has(o.campusId)).length },
    groups: [...kept, ...added],
    pool: mine.filter((u) => u.role === 'pool' && !inIds.has(u.campusId)),
  };
}

/**
 * Engineering applies a region's swaps to the scenario: the campus swapped out is kept out of every
 * campus category (its siblings leave with it); the campus swapped in is put in the category of the
 * campus it replaced (its e-compound siblings come with it, as the engine places siblings).
 */
export function applySwaps(config: ScenarioConfig, swaps: readonly OpsSwap[]): ScenarioConfig {
  const categories = config.categories.map((c) => ({ ...c, includeIds: [...(c.includeIds ?? [])], excludeIds: [...(c.excludeIds ?? [])] }));
  for (const s of swaps) {
    for (const c of categories) {
      if (c.kind !== 'campus') continue;
      c.includeIds = c.includeIds.filter((id) => id !== s.outId);
      if (!c.excludeIds.includes(s.outId)) c.excludeIds.push(s.outId);
      c.excludeIds = c.excludeIds.filter((id) => id !== s.inId);
    }
    const target = categories.find((c) => c.id === s.categoryId) ?? categories.find((c) => c.kind === 'campus');
    if (target && !target.includeIds.includes(s.inId)) target.includeIds.push(s.inId);
  }
  return { ...config, categories };
}

/** "Northern Zone", "northern" and "Northern" are one zone. */
export const zoneKey = (z: string) => z.toLowerCase().replace(/\bzone\b/g, '').replace(/\s+/g, ' ').trim();
