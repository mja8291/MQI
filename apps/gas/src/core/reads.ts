import { isExemptCategory, ASSIGNMENTS_TAB, CONSULTANTS_TAB, parseAssignments, parseConsultants, SAFETY_RULINGS_TAB, parseRulings, planCampusIds, base64Encode, publicPhotoPayload, minorDefects, ATTACHMENTS_TAB, campusDetail, campusTracker, MAINTENANCE_COLUMNS, campusDetailsPayload, reportCampus, summarizeMaintenance, CAMPUS_ADDITIONS_TAB, applyCampusAdditions, PLAN_TAB, RM_PLAN_TAB, campusBreakup, markRmPlanned, parsePlan, rmPlanIds, RESPONSES_TAB, SHARED_LOCATION_TYPES, cellCondition, isUnsafe, migrateLocationType, rubricGroupsForLocation, siblingExternalPayload, buildDashboard, DASHBOARD_COLUMNS, exportRowsPayload, foundSurveyFromRows, parseSchools, surveyGetPayload } from '@mqi/shared';
import type { ConsultantAssignment, StructuralConsultant, SafetyRuling, FileGetResult, MinorDefectsResult, ExportSummaryResult, PlanCampus, LastMaintenance, ReportCampus, Condition, DashboardData,ExportRowsResult, FoundSurvey, LocationType, SchoolsResult, SharedLocation, SiblingExternalResult } from '@mqi/shared';
import type { Ctx } from './context';
import { fail } from './errors';
import { Table } from './system';
import type { Env } from './ports';
import { columnRows, findRows, rowsAt, toRow } from './responses';

/** CacheService holds at most 100 KB per value: big JSON is split into ≤ 90 KB shards. */
const SHARD = 90_000;

export function putSharded(env: Env, key: string, value: string, ttl: number): void {
  const n = Math.max(1, Math.ceil(value.length / SHARD));
  const parts: Record<string, string> = { [key]: String(n) };
  for (let i = 0; i < n; i++) parts[`${key}:${i}`] = value.slice(i * SHARD, (i + 1) * SHARD);
  env.cache.putAll(parts, ttl);
}

export function getSharded(env: Env, key: string): string | null {
  const n = Number(env.cache.get(key));
  if (!n) return null;
  const keys = Array.from({ length: n }, (_, i) => `${key}:${i}`);
  const parts = env.cache.getAll(keys);
  if (keys.some((k) => parts[k] === undefined)) return null;
  return keys.map((k) => parts[k]).join('');
}

function cached<T>(env: Env, key: string, ttl: number, build: () => T): T {
  const hit = getSharded(env, key);
  if (hit) return JSON.parse(hit) as T;
  const value = build();
  putSharded(env, key, JSON.stringify(value), ttl);
  return value;
}

const SCHOOLS_TTL = 30 * 60;
/** FR-DASH-3: the dashboard is cached on the server for 5 minutes. */
const DASHBOARD_TTL = 5 * 60;

/** W56: a newly written survey shows on the dashboard at once (the cached copy is dropped). */
export function forgetDashboard(env: Env): void {
  env.cache.remove('dashboard');
}

/** v2 (W64): School IDs in the R&M Plan 2026-27 tab (none while the tab is missing). */
function rmPlannedIds(ctx: Ctx): Set<string> {
  const header = ctx.env.responses.header(RM_PLAN_TAB);
  const last = ctx.env.responses.lastRow(RM_PLAN_TAB);
  if (!header || last < 2) return new Set();
  return rmPlanIds(ctx.env.responses.readRows(RM_PLAN_TAB, 2, last - 1).map((cells) => toRow(header, cells)));
}

/** W73: the App's own additions to v1's school list (none while the tab is missing). */
function campusAdditions(ctx: Ctx): Record<string, string>[] {
  const header = ctx.env.responses.header(CAMPUS_ADDITIONS_TAB);
  const last = ctx.env.responses.lastRow(CAMPUS_ADDITIONS_TAB);
  if (!header || last < 2) return [];
  return ctx.env.responses.readRows(CAMPUS_ADDITIONS_TAB, 2, last - 1).map((cells) => toRow(header, cells));
}

/**
 * The campus list with every detail (W81: cluster, build donor, programme, establishment year, unit
 * types), kept on the server for campus.details and the budget.
 */
export function fullSchools(ctx: Ctx): SchoolsResult {
  // 'schools.v3' (W64): the list now marks R&M Plan 2026-27 campuses; 'schools.v4' (W68): each campus
  // carries its units' School IDs. The key change drops lists cached before.
  // 'schools.v5' (W73): renames, other names and added campuses from the App Campus List Additions tab.
  // 'schools.full.v1' (W81): with the report-only details.
  return cached(ctx.env, 'schools.full.v1', SCHOOLS_TTL, () => ({
    schools: markRmPlanned(applyCampusAdditions(parseSchools(ctx.env.schools.grid(), ctx.env.schools.eCompoundGrid()), campusAdditions(ctx)), rmPlannedIds(ctx)),
  }));
}

/** W81: what phones save for Find school: the report-only details are left out, so the list stays as small as before. */
export function schools(ctx: Ctx): SchoolsResult {
  return {
    schools: fullSchools(ctx).schools.map((s) => {
      const { cluster: _c, buildDonor: _b, program: _p, subProgram: _s, establishedYear: _e, schoolTypes: _t, unitIds: _u, ...lean } = s;
      return lean;
    }),
  };
}

/**
 * W81: each campus's last maintenance, from the engineering team's job sheet (only its needed columns),
 * kept for 30 minutes. {} when the sheet can't be read: reports then show no maintenance line.
 */
function maintenance(ctx: Ctx): Record<string, LastMaintenance> {
  return cached(ctx.env, 'maintenance.v1', SCHOOLS_TTL, () => {
    try {
      return summarizeMaintenance(ctx.env.schools.maintenanceRows(MAINTENANCE_COLUMNS));
    } catch (e) {
      ctx.env.log(`maintenance sheet: ${e instanceof Error ? e.message : String(e)}`);
      return {};
    }
  });
}

/** W81: one campus's report details (with siblings and last maintenance), when a report is made. */
export function campusDetails(ctx: Ctx, raw: unknown): { campus: ReportCampus | null } {
  const { schoolId } = campusDetailsPayload.parse(raw);
  return { campus: reportCampus(schoolId, fullSchools(ctx).schools, maintenance(ctx)) };
}

/** v2 (W63): the campus breakup, from the Campus Survey Plan tab (none while the tab is missing or empty). */
export function planCampuses(ctx: Ctx): PlanCampus[] {
  const header = ctx.env.responses.header(PLAN_TAB);
  const last = ctx.env.responses.lastRow(PLAN_TAB);
  if (!header || last < 2) return [];
  return parsePlan(ctx.env.responses.readRows(PLAN_TAB, 2, last - 1).map((cells) => toRow(header, cells)));
}

/**
 * W84: the exported workbook's Tracker and Detail sheets, worked out here (the whole responses tab, the
 * Campus Survey Plan and the full campus list) and kept 5 minutes, so the phone only receives the
 * finished summary and writes it into the file.
 */
export function exportSummary(ctx: Ctx): ExportSummaryResult {
  // W134: HOCO's review (rulings and consultants) is read fresh each time: a ruling shows in the next export.
  const rulings = safetyRulings(ctx);
  const assignments = consultantAssignments(ctx);
  const consultants = structuralConsultants(ctx);
  return { ...summaryCore(ctx), rulings, assignments, consultants };
}

function summaryCore(ctx: Ctx): Pick<ExportSummaryResult, 'detail' | 'tracker' | 'generatedAt'> {
  return cached(ctx.env, 'export.summary.v1', DASHBOARD_TTL, () => {
    const header = ctx.env.responses.header(RESPONSES_TAB) ?? [];
    const last = ctx.env.responses.lastRow(RESPONSES_TAB);
    const rows = last > 1 ? ctx.env.responses.readRows(RESPONSES_TAB, 2, last - 1).map((cells) => toRow(header, cells)) : [];
    const plan = planCampuses(ctx);
    const detail = campusDetail(rows, plan, fullSchools(ctx).schools);
    return { detail, tracker: campusTracker(detail, plan), generatedAt: ctx.nowIso };
  });
}

/** W107: the public Minor defects page is worked out at most every 10 minutes (it needs no sign-in). */
const MINOR_TTL = 10 * 60;
/** W109: thumbnails are asked of Drive at this size (long side, px): sharp at 2x in a 200 px tile. */
const THUMB_PX = 480;

/** W107: public.minorDefects — each campus's latest survey's minor defects and their photos (no staff names). */
export function minorDefectsPublic(ctx: Ctx): MinorDefectsResult {
  // 'public.minor.v3' (W109): each campus carries its location.
  return cached(ctx.env, 'public.minor.v3', MINOR_TTL, () => {
    const header = ctx.env.responses.header(RESPONSES_TAB) ?? [];
    const last = ctx.env.responses.lastRow(RESPONSES_TAB);
    const rows = last > 1 ? ctx.env.responses.readRows(RESPONSES_TAB, 2, last - 1).map((cells) => toRow(header, cells)) : [];
    const files = Table.of(ctx.env, 'FILES', 'attachmentId')
      .all()
      .filter((f) => f.driveFileId && f.surveyId)
      .map((f) => ({ attachmentId: f.attachmentId ?? '', surveyId: f.surveyId ?? '', itemName: f.itemName ?? '', locationName: f.locationName ?? '' }));
    const notes = columnRows(ctx.env, ATTACHMENTS_TAB, ['Survey ID', 'Item Name', 'Location Name', 'Note'])
      .filter((r) => (r['Note'] ?? '').trim())
      .map((r) => ({ surveyId: r['Survey ID'] ?? '', itemName: r['Item Name'] ?? '', locationName: r['Location Name'] ?? '', note: r['Note'] ?? '' }));
    return { generatedAt: ctx.nowIso, campuses: minorDefects(rows, files, notes, fullSchools(ctx).schools) };
  });
}

/**
 * W107: public.photo — one photo for the Minor defects page. Only photos the page lists (minor items
 * rated Poor or Very Poor, roof upkeep) are served; any other id is "not found". Throttled overall.
 */
export function publicPhoto(ctx: Ctx, raw: unknown): FileGetResult {
  const { attachmentId, size } = publicPhotoPayload.parse(raw);
  const key = `rl:publicphoto:${Math.floor(ctx.nowMs / 60_000)}`;
  const n = Number(ctx.env.cache.get(key) ?? 0) + 1;
  ctx.env.cache.put(key, String(n), 120);
  if (n > 600) return fail('RATE_LIMITED', 'Too many photos opened just now. Try again in a minute.');
  const listed = minorDefectsPublic(ctx).campuses.some((c) => c.photos.some((p) => p.id === attachmentId));
  if (!listed) return fail('NOT_FOUND', 'Photo not found.');
  // W109: a thumbnail is kept 6 hours, so a page opened again loads from the cache.
  const thumbKey = `pthumb:${attachmentId}`;
  if (size === 'thumb') {
    const hit = ctx.env.cache.get(thumbKey);
    if (hit) return JSON.parse(hit) as FileGetResult;
  }
  const f = Table.of(ctx.env, 'FILES', 'attachmentId').lookup(attachmentId);
  if (!f?.driveFileId) return fail('NOT_FOUND', 'Photo not found.');
  const file = (size === 'thumb' ? ctx.env.drive.thumbnail(f.driveFileId, THUMB_PX) : null) ?? ctx.env.drive.read(f.driveFileId);
  const out: FileGetResult = { mimeType: file.mime, data: base64Encode(file.bytes) };
  if (size === 'thumb' && out.data.length < 95_000) {
    try {
      ctx.env.cache.put(thumbKey, JSON.stringify(out), 6 * 60 * 60);
    } catch {
      // too big to keep: read again next time
    }
  }
  return out;
}

/** Every row of a small log tab, by header ([] while the tab is missing). */
function logRows(ctx: Ctx, tab: string): Record<string, string>[] {
  const header = ctx.env.responses.header(tab);
  const last = ctx.env.responses.lastRow(tab);
  if (!header || last < 2) return [];
  return ctx.env.responses.readRows(tab, 2, last - 1).map((cells) => toRow(header, cells));
}

/** W123: the HOCO rulings in force, by Campus ID ({} while the tab is missing). */
export function safetyRulings(ctx: Ctx): Record<string, SafetyRuling> {
  return parseRulings(logRows(ctx, SAFETY_RULINGS_TAB));
}

/** W125: the Structural Consultants HOCO picks from, A–Z. */
export function structuralConsultants(ctx: Ctx): StructuralConsultant[] {
  return parseConsultants(logRows(ctx, CONSULTANTS_TAB));
}

/** W125: the consultant assigned to each campus, by Campus ID. */
export function consultantAssignments(ctx: Ctx): Record<string, ConsultantAssignment> {
  return parseAssignments(logRows(ctx, ASSIGNMENTS_TAB));
}

/**
 * W123: HOCO's rulings ride on the dashboard: on each surveyed campus, as a map (campuses not surveyed
 * included), and in the breakup's Safe/Unsafe counts. The plan's "Done without App" campuses come along
 * for the Verifier's review list.
 */
function withBreakup(ctx: Ctx, d: DashboardData): DashboardData {
  const plan = planCampuses(ctx);
  const rulings = safetyRulings(ctx);
  const appSchools = schools(ctx).schools;
  const consultants = structuralConsultants(ctx);
  const assignments = consultantAssignments(ctx);
  const withRulings: DashboardData = {
    ...d,
    schools: d.schools.map((s) => (rulings[s.schoolId] ? { ...s, ruling: rulings[s.schoolId] } : s)),
    ...(Object.keys(rulings).length ? { rulings } : {}),
    ...(consultants.length ? { consultants } : {}),
    ...(Object.keys(assignments).length ? { assignments } : {}),
  };
  if (!plan.length) return withRulings;
  const campusIdOf = planCampusIds(appSchools);
  return {
    ...withRulings,
    breakup: campusBreakup(plan, withRulings.schools, appSchools, rulings),
    doneWithoutAppCampuses: plan
      .filter((c) => c.category === 'Done without App')
      .map((c) => ({ campusId: campusIdOf(c), name: c.name, region: c.region, assessment: c.assessment })),
    exemptedCampuses: plan
      .filter((c) => isExemptCategory(c.category))
      .map((c) => ({ campusId: campusIdOf(c), name: c.name, region: c.region, category: c.category })),
  };
}

export function dashboard(ctx: Ctx): DashboardData {
  return cached(ctx.env, 'dashboard', DASHBOARD_TTL, () =>
    withBreakup(ctx, { ...buildDashboard(schools(ctx).schools.length, columnRows(ctx.env, RESPONSES_TAB, DASHBOARD_COLUMNS)), generatedAt: ctx.nowIso }),
  );
}

export function surveyGet(ctx: Ctx, raw: unknown): FoundSurvey {
  const { surveyId } = surveyGetPayload.parse(raw);
  const ids = new Set([surveyId]);
  const rows = rowsAt(ctx.env, RESPONSES_TAB, findRows(ctx.env, RESPONSES_TAB, 'Survey ID', ids));
  const found = foundSurveyFromRows(surveyId, rows);
  if (!found) return fail('NOT_FOUND', 'Survey not found.');
  // W54: the photos on Drive, so My assessments can show them (each read through files.get).
  const photos = Table.of(ctx.env, 'FILES', 'attachmentId')
    .all()
    .filter((f) => f.surveyId === surveyId && f.driveFileId)
    .map((f) => ({ attachmentId: f.attachmentId ?? '', itemName: f.itemName ?? '', locationName: f.locationName ?? '' }));
  // W86: the surveyor's notes (attachments rows with a Note), shown with the photos in the report.
  const notes = rowsAt(ctx.env, ATTACHMENTS_TAB, findRows(ctx.env, ATTACHMENTS_TAB, 'Survey ID', ids))
    .filter((r) => (r['Note'] ?? '').trim())
    .map((r) => ({ itemName: r['Item Name'] ?? '', locationName: r['Location Name'] ?? '', note: (r['Note'] ?? '').trim() }));
  return { ...found, photos, notes };
}

export function exportRows(ctx: Ctx, raw: unknown): ExportRowsResult {
  const p = exportRowsPayload.parse(raw);
  const header = ctx.env.responses.header(RESPONSES_TAB) ?? [];
  const last = ctx.env.responses.lastRow(RESPONSES_TAB);
  const available = Math.max(0, last - 1 - p.offset);
  const n = Math.min(p.limit, available);
  const rows = n > 0 ? ctx.env.responses.readRows(RESPONSES_TAB, 2 + p.offset, n) : [];
  return { header, rows, hasMore: p.offset + n < last - 1 };
}

/** v2 (W30): the latest External Development location recorded for a sibling campus (same e-compound). */
export function siblingExternal(ctx: Ctx, raw: unknown): SiblingExternalResult {
  const { schoolId } = siblingExternalPayload.parse(raw);
  const list = schools(ctx).schools;
  const me = list.find((s) => s.schoolId === schoolId);
  if (!me?.eCompoundNo) return { found: null };
  const siblings = new Set(list.filter((s) => s.eCompoundNo === me.eCompoundNo && s.schoolId !== schoolId).map((s) => s.schoolId));
  if (!siblings.size) return { found: null };
  const all = rowsAt(ctx.env, RESPONSES_TAB, findRows(ctx.env, RESPONSES_TAB, 'School ID', siblings)).sort((a, b) =>
    (b['Timestamp'] ?? '').localeCompare(a['Timestamp'] ?? ''),
  );
  const shared = sharedLocations(all);
  const latest = all.find((row) => row['Location Type'] === 'External Development');
  if (!latest) return { found: null, shared };
  const groups = rubricGroupsForLocation('External Development').map((g) => g.name);
  const scores: Record<string, string> = {};
  for (const name of groups) {
    const value = cellCondition(latest[name] ?? '');
    if (value) scores[name] = value;
  }
  return {
    found: {
      campusName: latest['Campus Name'] ?? '',
      schoolId: latest['School ID'] ?? '',
      surveyId: latest['Survey ID'] ?? '',
      date: latest['Timestamp'] ?? '',
      scores,
    },
    shared,
  };
}

/**
 * v2 (W60): the latest sibling Guardroom / Canteen / UGWT, one per type and name (rows newest first).
 * W56's "Canteen & UGWT" rows count as Canteen or UGWT by their name. Unsafe answers are not copied.
 */
function sharedLocations(rows: readonly Record<string, string>[]): SharedLocation[] {
  const out = new Map<string, SharedLocation>();
  for (const row of rows) {
    const rowType = row['Location Type'] as LocationType;
    if (!SHARED_LOCATION_TYPES.includes(rowType)) continue;
    const name = (row['Location Name'] ?? '').trim();
    const raw: Record<string, Condition> = {};
    for (const g of rubricGroupsForLocation(rowType)) {
      const value = cellCondition(row[g.name] ?? '');
      if (value) raw[g.name] = value;
    }
    const { type, scores: all } = migrateLocationType({ type: rowType, name, scores: raw });
    const key = `${type}|${name.toLowerCase()}`;
    if (out.has(key)) continue;
    const groups = rubricGroupsForLocation(type);
    const scores: Record<string, string> = {};
    const unsafeThere: string[] = [];
    for (const [item, value] of Object.entries(all)) {
      const g = groups.find((x) => x.name === item);
      if (!g) continue;
      if (isUnsafe(g, value) || /\bUnsafe\b/.test(row[item] ?? '')) unsafeThere.push(item);
      else scores[item] = value;
    }
    out.set(key, { type, name, campusName: row['Campus Name'] ?? '', date: row['Timestamp'] ?? '', scores, unsafeThere });
  }
  return [...out.values()];
}
