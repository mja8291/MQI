import { z } from 'zod';
import type { Role } from './permissions';
import { ROLES } from './permissions';
import type { ConsultantAssignment, SafetyRuling, StructuralConsultant } from './safety-review';
import { attachmentSchema, submittedSurveySchema } from './survey';
import type { LocationType, RatingBand, RubricItem, School } from './types';
import type { DrillingCheck, SiteChecks } from './types';
import type { CampusDetailRow, Tracker } from './export/campus-summary';

/**
 * One Apps Script web-app URL. Every call is POST text/plain (no CORS preflight) with
 * { action, apiVersion, auth, payload }; every answer is HTTP 200 with an ok flag.
 */

/** Bumped when the wire format changes incompatibly; the server answers UPGRADE_REQUIRED. */
export const API_VERSION = 1;
/** The oldest client the server still accepts. */
export const MIN_CLIENT_API_VERSION = 1;
export const PUSH_BATCH_MAX = 10;
/** Raw bytes per files.upload call; base64 adds a third, well under Apps Script's request limit. */
export const UPLOAD_CHUNK_BYTES = 2 * 1024 * 1024;

export const ERROR_CODES = [
  'UNAUTHENTICATED',
  'ACCESS_REVOKED',
  'PASSWORD_CHANGE_REQUIRED',
  'FORBIDDEN',
  'VALIDATION',
  'NOT_FOUND',
  'CONFLICT',
  'LOCK_TIMEOUT',
  'RATE_LIMITED',
  'UPGRADE_REQUIRED',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Retried with backoff; every other code is final for that payload. */
export const TRANSIENT_ERRORS: readonly ErrorCode[] = ['LOCK_TIMEOUT', 'RATE_LIMITED', 'INTERNAL'];

export interface ApiError {
  code: ErrorCode;
  message: string;
  details?: unknown;
}

export type ApiResponse<T> =
  | { ok: true; data: T; serverTime: string; rubricVersion: string; requestId: string }
  | { ok: false; error: ApiError; serverTime: string; rubricVersion: string; requestId: string };

export const requestEnvelope = z.object({
  action: z.string().min(1).max(64),
  apiVersion: z.number().int(),
  auth: z.object({ session: z.string().max(2000).optional() }).optional(),
  payload: z.unknown(),
  requestId: z.string().max(64).optional(),
});
export type RequestEnvelope = z.infer<typeof requestEnvelope>;

// ---- auth ----

export const PASSWORD_MIN = 8;
const email = z.string().trim().toLowerCase().max(200).pipe(z.email('Enter a valid email address.'));
const newPassword = z.string().min(PASSWORD_MIN, `At least ${PASSWORD_MIN} characters`).max(200);

export const signupPayload = z.object({
  name: z.string().trim().min(2, 'Enter your full name.').max(120),
  email,
  password: newPassword,
});
export const loginPayload = z.object({ email, password: z.string().min(1).max(200) });
export const changePasswordPayload = z.object({ currentPassword: z.string().min(1).max(200), newPassword });

export type UserStatus = 'PENDING' | 'ACTIVE' | 'REVOKED';

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** W133: Regional / Zonal Operations: the region or zone the account covers. */
  scope?: string;
}

export interface WhoAmI {
  user: SessionUser;
  mustChangePassword: boolean;
  /** Re-issued on every whoami so an active phone keeps a 60-day window (FR-AUTH-6). */
  sessionToken: string;
}

// ---- sync ----

export const pushItem = z.object({
  outboxId: z.union([z.string().max(64), z.number()]),
  survey: submittedSurveySchema,
  attachments: z.array(attachmentSchema).max(400),
});
export type PushItem = z.infer<typeof pushItem>;
export const pushPayload = z.object({ items: z.array(pushItem).min(1).max(PUSH_BATCH_MAX) });

export type PushStatus = 'ok' | 'rejected';
export interface PushResult {
  outboxId: string | number;
  status: PushStatus;
  /** True when the survey was already on the server and nothing was written (idempotent retry). */
  duplicate?: boolean;
  error?: ApiError;
}

export interface OwnSurveySummary {
  surveyId: string;
  campusName: string;
  schoolId: string;
  submittedAt: string;
  overall: number | null;
  ratingBand: string;
  locations: number;
}

export interface PullResult {
  surveys: OwnSurveySummary[];
  /** W111: surveys whose photos an admin asked this phone to rescue (resend all, report the missing). */
  rescue?: string[];
}

// ---- files ----

export const uploadPayload = z.object({
  attachmentId: z.string().max(64),
  chunkIndex: z.number().int().min(0),
  chunkCount: z.number().int().min(1).max(10),
  totalSize: z.number().int().min(1).max(15 * 1024 * 1024),
  data: z.string().max(Math.ceil((UPLOAD_CHUNK_BYTES * 4) / 3) + 8),
  /** v2 (W14): SHA-256 (hex) of this chunk's bytes; a mismatch is resent, never stored. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});
export interface UploadResult {
  /** Chunks the server holds for this attachment, so a retry resends only what is missing. */
  received: number[];
  done: boolean;
  url?: string;
}

export const fileGetPayload = z.object({ attachmentId: z.string().max(64) });
/** W121: several photos in one call, as previews about `px` on the long side (reports). */
export const fileGetManyPayload = z.object({ attachmentIds: z.array(z.string().max(64)).min(1).max(12), px: z.number().int().min(200).max(2000).default(1000) });
/** W109: the Minor defects page asks for a small preview ("thumb") or the photo itself ("full"). */
export const publicPhotoPayload = z.object({ attachmentId: z.string().max(64), size: z.enum(['thumb', 'full']).default('full') });

/**
 * W89: where the server stands on some of the caller's photos. "done": received (also when the QA/QC
 * team filed it from a draft report); "lost": written off by the team; "pending": still expected;
 * "unknown": no such photo of yours. The phone asks only about photos it can't read or no longer has.
 */
export const fileStatusPayload = z.object({ attachmentIds: z.array(z.string().max(64)).min(1).max(50) });
/** W108: "missing": the surveyor's phone reported it no longer has the photo (it can't be sent). */
export type FileState = 'done' | 'lost' | 'missing' | 'pending' | 'unknown';

/**
 * W108: the phone checks its photos against the server once its queue is empty. files.mine lists the
 * caller's photos the server still expects; files.notOnPhone marks the ones the phone no longer has,
 * so the admin panel shows them as "not on the phone" instead of waiting for them for ever.
 */
export interface FilesMineResult {
  pending: string[];
  /** W111: the same photos by survey (for a rescue). */
  pendingBySurvey?: Record<string, string[]>;
}
export const filesNotOnPhonePayload = z.object({ attachmentIds: z.array(z.string().max(64)).min(1).max(200) });
export interface FilesNotOnPhoneResult {
  marked: number;
}

/**
 * W111 (B6): direct upload. files.directStart opens a one-time Google Drive upload link for a photo
 * (for the App's own web address); the phone PUTs the bytes there and sends the file id Drive returns
 * to files.directDone, which records the photo. Any trouble falls back to files.upload.
 */
export const directStartPayload = z.object({ attachmentId: z.string().max(64), totalSize: z.number().int().min(1).max(15 * 1024 * 1024), origin: z.string().max(100) });
export type DirectStartResult = { done: true; url: string } | { done: false; uploadUrl: string };
export const directDonePayload = z.object({ attachmentId: z.string().max(64), fileId: z.string().min(1).max(100) });

/**
 * W90: admin view of surveys whose photos have waited more than a day after the answers arrived,
 * so a phone that can't send is followed up the same day instead of found days later.
 */
export interface StalledUpload {
  surveyId: string;
  campusName: string;
  surveyor: string;
  /** Photos the server still expects / all photos of the survey. */
  waiting: number;
  total: number;
  /** When the answers arrived (ISO). */
  since: string;
  /** Last time any photo of this survey arrived (ISO), or "" when none has. */
  lastReceived: string;
  /** W108: photos the surveyor's phone reported it no longer has (not counted in waiting). */
  notOnPhone?: number;
  /** W111: an admin asked the phone to rescue this survey's photos; the phone's answer once it has one. */
  rescue?: RescueStatus;
}
export interface RescueStatus {
  askedAt: string;
  answeredAt?: string;
  /** Photos the phone still had and sent again. */
  resent?: number;
  /** Photos the phone no longer has. */
  missing?: number;
}
export const rescuePayload = z.object({ surveyId: z.string().min(1).max(80) });
export const rescueDonePayload = z.object({ surveyId: z.string().min(1).max(80), resent: z.number().int().min(0).max(10000), missing: z.number().int().min(0).max(10000) });
export interface StalledUploadsResult {
  surveys: StalledUpload[];
}
export interface FileStatusResult {
  states: Record<string, FileState>;
}
export interface FileGetResult {
  mimeType: string;
  data: string;
}
/** W121: each photo asked for, in order: its bytes, or why it could not be read. */
export interface FileGetManyResult {
  photos: ({ attachmentId: string; mimeType: string; data: string } | { attachmentId: string; error: string })[];
}

// ---- reads ----

export const surveyGetPayload = z.object({ surveyId: z.string().min(1).max(80) });

/** v1 FoundSurvey (src/lib/export/find-survey.ts): what the Excel/PDF builders read. */
export interface FoundSurvey {
  surveyId: string;
  /** W81: the Campus ID ("School ID" column). */
  schoolId?: string;
  /** v2 (W62): the sheet's "Survey Purpose" ("" before it existed). */
  purpose?: string;
  rubricVersion: string;
  campusName: string;
  region: string;
  area: string;
  submittedAt: string;
  apm: string;
  asm: string;
  principal: string;
  powerSupply: string;
  structuralConcern: string;
  buildingStructure: string;
  typeOfStructure: string;
  centerBeam: string;
  drillingCheck: DrillingCheck;
  siteChecks: SiteChecks;
  complaints: string;
  overall: number | null;
  functionality: number | null;
  safety: number | null;
  aesthetics: number | null;
  ratingBandLabel: string;
  startTime: string;
  endTime: string;
  timeTakenSeconds: number | null;
  /** v2 (W22): blank (null) for surveys written before the column existed. */
  itemsCoveredPercent: number | null;
  /** v2 (W36): "Hole 2: …; Hole 3: …" as written; blank when none. */
  additionalDrillHoles: string;
  conditions: Record<string, string>;
  aggregatedScores?: Record<string, number>;
  items: RubricItem[];
  /** Location rows as written (floor, type, name, conditions). */
  locations?: {
    floorLevel: string;
    type: string;
    name: string;
    scores: Record<string, string>;
    /** v2 (W66): parts marked unsafe per item, e.g. { "Wall/Column Condition i.e. cracks": ["Column"] }. */
    unsafeParts?: Record<string, string[]>;
    /** v2 (W41): Column Unsafe follow-up as written; blank when not asked. */
    columnCrackOver3mm?: string;
    schmidtAvailable?: string;
    schmidtReading?: string;
  }[];
  /** W86: the surveyor's notes per item and location (attachments tab), for the report's photo captions. */
  notes?: { itemName: string; locationName: string; note: string }[];
  /** v2 (W54): the survey's uploaded photos, for My assessments to load one by one (files.get). */
  photos?: { attachmentId: string; itemName: string; locationName: string }[];
}

export const exportRowsPayload = z.object({
  offset: z.number().int().min(0),
  limit: z.number().int().min(1).max(2000),
});
export interface ExportRowsResult {
  header: string[];
  rows: (string | number)[][];
  hasMore: boolean;
}

export interface CapturedSchool {
  schoolId: string;
  surveyId: string;
  name: string;
  region: string;
  area: string;
  date: string;
  overall: number;
  band: RatingBand;
  major: number | null;
  minor: number | null;
  criticalItems: Record<string, number | null>;
  /** v2 (W53): who submitted it ('' on rows without the column). */
  submittedBy?: string;
  /**
   * v2 (W53): the campus's other surveys, newest first. The dashboard's figures still count each
   * campus once (its latest survey, FR-DASH-2); the list shows every survey so none looks lost.
   */
  earlier?: EarlierSurvey[];
  /** v2 (W56): items marked Unsafe anywhere in the survey (Wall Unsafe alone doesn't count), e.g. ["Column"]. */
  unsafeItems?: string[];
  /** W123: HOCO's ruling on this campus, in force over the survey's observation (absent: none). */
  ruling?: SafetyRuling;
}

export interface EarlierSurvey {
  surveyId: string;
  date: string;
  overall: number;
  band: RatingBand;
  submittedBy: string;
  /** v2 (W56): as CapturedSchool.unsafeItems. */
  unsafeItems?: string[];
}

/** v1 DashboardData (src/lib/sheets/dashboard.ts). */
export interface DashboardData {
  totalSchools: number;
  captured: number;
  pending: number;
  averageScore: number | null;
  overallBand: RatingBand | null;
  averageMajorScore: number | null;
  averageMinorScore: number | null;
  criticalItemAverages: Record<string, number | null>;
  distribution: Record<RatingBand, number>;
  byRegion: { region: string; average: number; count: number }[];
  schools: CapturedSchool[];
  /** v2 (W63): the campus breakup from the Campus Survey Plan tab; absent when the tab is missing. */
  breakup?: CampusBreakup;
  /** v2 (W65): when the server built these figures (the dashboard is cached for up to 5 minutes). */
  generatedAt?: string;
  /** W123: HOCO rulings in force, by Campus ID (campuses not surveyed included). */
  rulings?: Record<string, SafetyRuling>;
  /** W123: the Campus Survey Plan's "Done without App" campuses, for HOCO review (campusId '' when not in the App's campus list). */
  doneWithoutAppCampuses?: { campusId: string; name: string; region: string; assessment: string }[];
  /** W126: the exempted campuses (PSSP/PSRP, Last 5 yr), for HOCO's review list. */
  exemptedCampuses?: { campusId: string; name: string; region: string; category: string }[];
  /** W125: the Structural Consultants HOCO picks from, A–Z. */
  consultants?: StructuralConsultant[];
  /** W125: the consultant assigned to each campus, by Campus ID. */
  assignments?: Record<string, ConsultantAssignment>;
}

export interface CampusBreakupCount {
  campuses: number;
  eCompounds: number;
}
export interface CampusBreakupRegion {
  region: string;
  total: number;
  pssp: number;
  doneWithoutApp: number;
  safe: number;
  unsafe: number;
  last5: number;
  withApp: number;
  surveyed: number;
  surveyedUnsafe: number;
  remaining: number;
}
/** W136: Unsafe campuses by level: Critically Unsafe verified by HOCO or still to be verified, Partially Unsafe, and Unsafe with no level recorded. */
export interface UnsafeLevelCounts {
  criticalVerified: number;
  criticalUnverified: number;
  partial: number;
  unrecorded: number;
}
/** v2 (W65): the breakup of one set of campuses (all, or one region). */
export interface CampusBreakupCore {
  total: CampusBreakupCount;
  pssp: CampusBreakupCount;
  doneWithoutApp: CampusBreakupCount & { safe: number; unsafe: number };
  last5: CampusBreakupCount;
  withApp: CampusBreakupCount & {
    surveyed: number;
    surveyedSafe: number;
    surveyedUnsafe: number;
    /** W74: of the surveyed Unsafe campuses, those Critically Unsafe (absent from older server answers). */
    surveyedCritical?: number;
    /** W127: of those, verified Critically Unsafe by HOCO; the rest are Critically Unsafe "to be verified". */
    surveyedCriticalVerified?: number;
    remaining: number;
    eCompoundsVisited: number;
    /** Campuses to survey that the app's campus list doesn't have, so they can't be picked yet. */
    notInAppList: number;
    /** W123: campuses still to survey that HOCO marked Unsafe (counted in remaining, not in the assessed totals). */
    hocoUnsafeNotSurveyed?: number;
    /** v2 (W65): those campuses. */
    notInAppListCampuses?: { name: string; region: string; eCompoundNo: string }[];
  };
  /**
   * W126: the exempted campuses (PSSP/PSRP, Last 5 yr) are outside the survey target but may still be
   * surveyed, and HOCO may mark them Unsafe directly: surveyed with the App, Unsafe (by the survey or
   * HOCO), and of those marked by HOCO without a survey.
   */
  exemptReview?: { surveyed: number; unsafe: number; hocoUnsafeNotSurveyed: number };
  /** W136: the Unsafe campuses of the Safe/Unsafe table by level, Without App and With App (absent from older server answers). */
  unsafeLevels?: { without: UnsafeLevelCounts; with: UnsafeLevelCounts };
  /** Campuses surveyed with the app that the plan puts in another category (not exempted, W126), or doesn't list. */
  surveyedOutsidePlan: number;
  /** v2 (W65): those campuses; they are in no total. */
  outsidePlanCampuses?: OutsideScopeCampus[];
}
export interface OutsideScopeCampus {
  name: string;
  schoolId: string;
  region: string;
  /** The plan category it is in, or "Not in the plan". */
  category: string;
}
export interface CampusBreakup extends CampusBreakupCore {
  byRegion: CampusBreakupRegion[];
  /** v2 (W65): the same breakup for each region (the dashboard region filter). */
  regions?: Record<string, CampusBreakupCore>;
}

export type SchoolsResult = { schools: School[] };

/**
 * v2 (W30): External Development is shared by the campuses of one e-compound. The latest one
 * recorded for a sibling campus pre-fills the next sibling's survey (editable).
 */
/** W84: export.summary. */
export interface ExportSummaryResult {
  detail: CampusDetailRow[];
  tracker: Tracker;
  generatedAt: string;
  /** W134: HOCO rulings in force, by Campus ID (campuses not surveyed included). */
  rulings?: Record<string, SafetyRuling>;
  /** W134: the Structural Consultant assigned to each campus, by Campus ID. */
  assignments?: Record<string, ConsultantAssignment>;
  /** W134: the consultants, for their contact. */
  consultants?: StructuralConsultant[];
}

/** W81: campus.details. */
export const campusDetailsPayload = z.object({ schoolId: z.string().min(1).max(64) });

export const siblingExternalPayload =z.object({ schoolId: z.string().min(1).max(64) });
export type SiblingExternalResult = {
  found: { campusName: string; schoolId: string; surveyId: string; date: string; scores: Record<string, string> } | null;
  /**
   * v2 (W60): Guardroom, Canteen and UGWT are shared by an e-compound too: the latest of each
   * (by type and name) recorded for a sibling campus. Unsafe answers are left out (they need this
   * campus's own photo). Absent from servers before W60.
   */
  shared?: SharedLocation[];
};
export interface SharedLocation {
  type: LocationType;
  name: string;
  campusName: string;
  date: string;
  scores: Record<string, string>;
  /** Items answered Unsafe at the sibling, left for the surveyor to check here. */
  unsafeThere: string[];
}

// ---- admin ----

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** W133: the region (Regional Operations) or zone (Zonal Operations). */
  scope?: string;
  status: UserStatus;
  createdAt: string;
  approvedAt: string;
  lastLoginAt: string;
}
export const userIdPayload = z.object({ userId: z.string().max(64) });
/** W123: HOCO's ruling on one campus ("withdraw" removes the ruling in force). */
export const safetyRulePayload = z.object({
  campusId: z.string().trim().min(1).max(64),
  status: z.enum(['critical', 'partial', 'safe', 'withdraw']),
  remark: z.string().trim().max(500).default(''),
});
export type SafetyRulePayload = z.infer<typeof safetyRulePayload>;
export interface SafetyRuleResult {
  ruling: SafetyRuling | null;
}

/** W125: assign a Structural Consultant to a campus (a name not in the list is added to it); '' removes the assignment. */
export const safetyAssignPayload = z.object({
  campusId: z.string().trim().min(1).max(64),
  consultant: z.string().trim().max(120),
  contact: z.string().trim().max(120).default(''),
  note: z.string().trim().max(300).default(''),
});
export interface SafetyAssignResult {
  assignment: ConsultantAssignment | null;
  consultants: StructuralConsultant[];
}

export const approvePayload = z.object({ userId: z.string().max(64), role: z.enum(ROLES), scope: z.string().trim().max(80).optional() });
export interface IssuePasswordResult {
  temporaryPassword: string;
}
/** W75: an administrator creates an account: active at once, with a one-time password. */
export const createUserPayload = z.object({
  name: z.string().trim().min(2, 'Enter the full name.').max(120),
  email,
  role: z.enum(ROLES),
  scope: z.string().trim().max(80).optional(),
});
export interface CreateUserResult {
  user: AdminUser;
  temporaryPassword: string;
}

// ---- observability ----

export const clientLogPayload = z.object({
  level: z.enum(['error', 'warn']),
  message: z.string().max(1000),
  stack: z.string().max(4000).optional(),
  route: z.string().max(200).optional(),
  appVersion: z.string().max(40).optional(),
});

export const ACTIONS = [
  'auth.signup',
  'auth.login',
  'auth.whoami',
  'auth.changePassword',
  'auth.logoutAll',
  'sync.push',
  'sync.pull',
  'files.upload',
  'files.get',
  'files.getMany',
  // W89: the state of a few of the caller's photos (done / lost / pending).
  'files.status',
  // W90: surveys whose photos have waited more than a day (admins).
  'files.stalled',
  // W108: the caller's photos the server still expects; photos the phone no longer has.
  'files.mine',
  'files.notOnPhone',
  // W111: photos sent straight to Google Drive; admins ask a phone to rescue a survey's photos.
  'files.directStart',
  'files.directDone',
  'files.rescue',
  'files.rescueDone',
  'dashboard.get',
  'schools.list',
  'schools.siblingExternal',
  'surveys.get',
  'export.rows',
  'admin.users.list',
  'admin.users.approve',
  'admin.users.revoke',
  'admin.users.create',
  'admin.users.delete',
  'admin.issuePassword',
  'client.log',
  // W81: one campus's report details (location, cluster, donor, siblings, last maintenance).
  'campus.details',
  // W84: the exported workbook's Tracker and Detail sheets, worked out on the server.
  'export.summary',
  // R&M Budget (Build 1): Cost Manager and Admin only.
  'budget.state',
  'budget.campuses',
  'budget.import',
  'budget.cycle.save',
  'budget.scenario.save',
  'budget.scenario.delete',
  'budget.zones.save',
  // W133: the Operations review of the R&M shortlist.
  'ops.send',
  'ops.close',
  'ops.list',
  'ops.get',
  'ops.swap',
  'ops.withdraw',
  'ops.region',
  // W123: a Verifier (HOCO), or an Admin, rules on a campus's Unsafe status.
  'safety.rule',
  // W125: HOCO assigns a Structural Consultant (and adds one to the list).
  'safety.assign',
  // W107: the Minor defects page (no sign-in): campuses' minor defects, and only their photos.
  'public.minorDefects',
  'public.photo',
] as const;
export type ActionName = (typeof ACTIONS)[number];

/** Actions callable without a session. */
export const PUBLIC_ACTIONS: readonly ActionName[] = ['auth.signup', 'auth.login', 'client.log', 'public.minorDefects', 'public.photo'];
