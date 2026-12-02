import { track } from './busy';
import { API_VERSION } from '@mqi/shared';
import type { ApiError, ApiResponse, ErrorCode } from '@mqi/shared';
import { getMeta } from './offline/db';

/**
 * The one Apps Script URL. Every call is POST text/plain (no CORS preflight) with
 * { action, apiVersion, auth, payload }; every answer is HTTP 200 with an ok flag.
 */
export const API_URL: string = import.meta.env.VITE_API_URL ?? 'http://localhost:8787/api';

export const SESSION_KEY = 'session';
export const UPGRADE_EVENT = 'mqi-upgrade-required';

/** A failed call: either a server error code, or NETWORK when no answer came back. */
export class ApiCallError extends Error {
  constructor(
    /** NETWORK: no connection. TIMEOUT (W83): connected, but no usable answer in time. */
    readonly code: ErrorCode | 'NETWORK' | 'TIMEOUT',
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiCallError';
  }
}

/** One bar of signal can "connect" and then never answer: a slow answer counts as none. */
const TIMEOUT_MS = 45_000;
/** W83: sending a whole survey (answers, and the list of its photos) may take longer on a busy server. */
// W107: the Minor defects list is worked out from every survey when the server's copy is older than 10 minutes.
// W108: a photo chunk waits as long as survey answers do; giving up at 45 s sent the same photo again
// while the first was still being written, and held back the survey's other photos.
// W114: the direct-upload calls too (opening a Drive link can take a while on a busy server).
const SLOW_ACTIONS: Record<string, number> = { 'sync.push': 90_000, 'files.upload': 90_000, 'files.directStart': 90_000, 'files.directDone': 90_000, 'files.getMany': 120_000, 'public.minorDefects': 120_000 };

export async function rawCall<T>(action: string, payload: unknown, session?: string | null): Promise<ApiResponse<T>> {
  // W70: the working sign is on while the server is being asked.
  return track(() => rawCallOnce<T>(action, payload, session));
}

async function rawCallOnce<T>(action: string, payload: unknown, session?: string | null): Promise<ApiResponse<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SLOW_ACTIONS[action] ?? TIMEOUT_MS);
  try {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, apiVersion: API_VERSION, auth: session ? { session } : undefined, payload }),
      signal: controller.signal,
      cache: 'no-store',
      redirect: 'follow',
    });
    // W83: the connection works but the server answered with an error page (busy): not "offline".
    if (!res.ok) throw new ApiCallError('TIMEOUT', `The server is busy (HTTP ${res.status}); it will be tried again.`);
    return (await res.json()) as ApiResponse<T>;
  } catch (e) {
    if (e instanceof ApiCallError) throw e;
    // W83: no answer within the time limit is a slow server or a weak line, not a lost connection:
    // the sync engine retries that survey and carries on with the others instead of stopping.
    if (controller.signal.aborted) throw new ApiCallError('TIMEOUT', 'The server took too long to answer; it will be tried again.');
    throw new ApiCallError('NETWORK', 'No connection');
  } finally {
    clearTimeout(timer);
  }
}

/** Calls an action with the stored session; throws ApiCallError on any failure. */
export async function api<T>(action: string, payload: unknown = {}): Promise<T> {
  const session = await getMeta<string>(SESSION_KEY);
  const r = await rawCall<T>(action, payload, session);
  if (r.ok) return r.data;
  const e: ApiError = r.error;
  // W112: also called from the background worker, which has no window.
  if (e.code === 'UPGRADE_REQUIRED' && typeof window !== 'undefined') window.dispatchEvent(new Event(UPGRADE_EVENT));
  throw new ApiCallError(e.code, e.message, e.details);
}

export function isAuthError(e: unknown): boolean {
  return e instanceof ApiCallError && (e.code === 'UNAUTHENTICATED' || e.code === 'ACCESS_REVOKED' || e.code === 'PASSWORD_CHANGE_REQUIRED');
}
