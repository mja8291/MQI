import { API_VERSION } from '@mqi/shared';
import type { ApiResponse, ErrorCode } from '@mqi/shared';

/** The same Apps Script server as the survey app; every call is POST text/plain with { action, apiVersion, auth, payload }. */
export const API_URL: string = import.meta.env.VITE_API_URL ?? 'http://localhost:8787/api';
export const ENV_NAME: string = import.meta.env.VITE_ENV_NAME ?? 'dev';

const SESSION_KEY = 'mqi-budget-session';

export class ApiCallError extends Error {
  constructor(
    readonly code: ErrorCode | 'NETWORK',
    message: string,
  ) {
    super(message);
    this.name = 'ApiCallError';
  }
}

/** W132: "Keep me signed in": kept on this computer (60 days, renewed on each visit), else until the browser closes. */
const REMEMBER_KEY = 'mqi-budget-remember';
const USER_KEY = 'mqi-budget-user';

const read = (k: string): string | null => {
  try {
    return localStorage.getItem(k) ?? sessionStorage.getItem(k);
  } catch {
    return null;
  }
};

/** Whether the last sign-in asked to stay signed in (yes unless it said no). */
export function rememberChoice(): boolean {
  try {
    return localStorage.getItem(REMEMBER_KEY) !== '0';
  } catch {
    return true;
  }
}

export function getSession(): string | null {
  return read(SESSION_KEY);
}

export function setSession(token: string | null, remember: boolean = rememberChoice()): void {
  try {
    localStorage.setItem(REMEMBER_KEY, remember ? '1' : '0');
    localStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(SESSION_KEY);
    if (!token) {
      localStorage.removeItem(USER_KEY);
      sessionStorage.removeItem(USER_KEY);
      return;
    }
    (remember ? localStorage : sessionStorage).setItem(SESSION_KEY, token);
  } catch {
    // Private window: the session lasts for this tab only.
  }
}

/** The signed-in user, kept beside the session so a visit without a connection still opens. */
export function getCachedUser<T>(): T | null {
  const v = read(USER_KEY);
  try {
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}

export function setCachedUser(user: unknown): void {
  try {
    (rememberChoice() ? localStorage : sessionStorage).setItem(USER_KEY, JSON.stringify(user));
  } catch {
    // not kept
  }
}

export const AUTH_LOST = 'mqi-budget-auth-lost';

export async function api<T>(action: string, payload: unknown = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, apiVersion: API_VERSION, auth: getSession() ? { session: getSession() } : undefined, payload }),
      cache: 'no-store',
      redirect: 'follow',
    });
  } catch {
    throw new ApiCallError('NETWORK', 'No connection. Check the internet and try again.');
  }
  if (!res.ok) throw new ApiCallError('NETWORK', `The server answered HTTP ${res.status}.`);
  const r = (await res.json()) as ApiResponse<T>;
  if (r.ok) return r.data;
  if (r.error.code === 'UNAUTHENTICATED' || r.error.code === 'ACCESS_REVOKED') window.dispatchEvent(new Event(AUTH_LOST));
  throw new ApiCallError(r.error.code, r.error.message);
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
