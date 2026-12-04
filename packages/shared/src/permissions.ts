/**
 * MQI roles and the one permission matrix the phone (to hide) and the server (to refuse) share.
 *
 *   none – no access   view – read   own – create, and read back your own   all – anyone's
 *
 * Downloads and the dashboard stay open to every approved user, as in v1 (decided 28 Oct 2026).
 */
/** W123: VERIFIER (HOCO) rules on campuses' Unsafe status. */
export const ROLES = ['SURVEYOR', 'REVIEWER', 'ADMIN', 'COST_MANAGER', 'VERIFIER'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  SURVEYOR: 'Surveyor',
  REVIEWER: 'Reviewer',
  ADMIN: 'Administrator',
  COST_MANAGER: 'Cost Manager',
  VERIFIER: 'Verifier (HOCO)',
};

export type Level = 'none' | 'view' | 'own' | 'all';

export const PERMISSIONS = ['survey', 'surveyDownload', 'dashboard', 'exportAll', 'users', 'budget', 'safetyReview'] as const;
export type Permission = (typeof PERMISSIONS)[number];

type Row = Record<Role, Level>;
const row = (SURVEYOR: Level, REVIEWER: Level, ADMIN: Level, COST_MANAGER: Level, VERIFIER: Level): Row => ({ SURVEYOR, REVIEWER, ADMIN, COST_MANAGER, VERIFIER });

//                                      Surveyor Reviewer Admin  Cost Manager Verifier
export const MATRIX: Record<Permission, Row> = {
  survey:         row('own',  'none', 'own', 'none', 'none'),
  surveyDownload: row('all',  'all',  'all', 'all',  'all'),
  dashboard:      row('view', 'view', 'view', 'view', 'view'),
  exportAll:      row('view', 'view', 'view', 'view', 'view'),
  users:          row('none', 'none', 'all', 'none', 'none'),
  // R&M Budget site (2026-11-18): never surveyors or reviewers.
  budget:         row('none', 'none', 'all', 'all', 'none'),
  // W123: HOCO rulings on a campus's Unsafe status. Admins see the tools only with "HOCO consultation" on.
  safetyReview:   row('none', 'none', 'all', 'none', 'all'),
};

export function level(role: Role, permission: Permission): Level {
  return MATRIX[permission][role];
}

export function can(role: Role, permission: Permission): boolean {
  return level(role, permission) !== 'none';
}

/** Whether `role` may write a record governed by `permission`; ownerId is undefined for a new record. */
export function canWrite(role: Role, permission: Permission, userId: string, ownerId: string | undefined): boolean {
  const l = level(role, permission);
  if (l === 'all') return true;
  if (l === 'own') return ownerId === undefined || ownerId === userId;
  return false;
}
