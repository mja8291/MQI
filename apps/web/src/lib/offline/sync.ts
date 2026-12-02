import { PUSH_BATCH_MAX, TRANSIENT_ERRORS, UPLOAD_CHUNK_BYTES, base64Encode, bytesToHex, sha256 } from '@mqi/shared';
import type { DirectStartResult, FileStatusResult, FilesMineResult, FilesNotOnPhoneResult, PullResult, PushResult, RescueStatus, UploadResult } from '@mqi/shared';
import { ApiCallError, api, isAuthError } from '@/lib/api';
import { notifyAuthRequired } from '@/lib/auth/events';
// W112: loaded up front, not on demand: the background worker (sw.ts) can't load code on demand.
import { reportError } from '@/lib/observability';
import { db, deletePhotos, enforcePhotoBudget, forgetSentSurvey, getMeta, loadPhoto, reconnectDb, saveOwnSurveys, withReconnect } from './db';
import type { OutboxSurvey, PhotoBlob, SyncFailureKind } from './db';

/**
 * The sync engine. Single-flight (a Web Lock, so only one tab syncs), safe to call from any
 * trigger. Push: surveys in outbox order, one per call (W29); a permanent rejection
 * marks that survey failed and the queue moves on. Photos: queued once the server holds the
 * survey; chunked, resumable per chunk, checksummed. Survey data always goes before any photo, and a
 * stuck photo holds back only its own survey's photos (W15). Only LOCK_TIMEOUT, RATE_LIMITED and INTERNAL (and no
 * connection, W83: or a slow answer) retry, with backoff min(2^n × 5 s, 10 min) ± 20 %.
 */

export const SYNC_CHANGED_EVENT = 'mqi-sync-changed';

/**
 * W112: page-only objects, absent when this engine runs in the background worker (sw.ts): the
 * browser's local settings store and the window. Reached through here so both places work.
 */
const pageScope = globalThis as unknown as {
  localStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  window?: { dispatchEvent(event: Event): boolean };
  document?: unknown;
};
const store = () => pageScope.localStorage;
const inPage = () => typeof pageScope.document !== 'undefined';

/**
 * v2 (W29): one survey per request ("packets, not combined") — a small request is far more likely
 * to get through a weak connection, and one survey's trouble never holds back another's. The
 * server still accepts up to PUSH_BATCH_MAX.
 */
const SURVEYS_PER_CALL = Math.min(1, PUSH_BATCH_MAX);
export const LAST_SYNC_KEY = 'mqi-last-sync';

function notifyChanged() {
  if (inPage()) pageScope.window?.dispatchEvent(new Event(SYNC_CHANGED_EVENT));
}

let flushing = false;
export function isSyncing(): boolean {
  return flushing;
}

/** W83: waits grow 5 s, 10 s, 20 s … up to 10 minutes (was 30), so a busy spell never parks a survey for long. */
export const MAX_BACKOFF_MS = 10 * 60_000;

export function backoffMs(attempts: number, random: () => number = Math.random): number {
  const base = Math.min(2 ** attempts * 5_000, MAX_BACKOFF_MS);
  return Math.round(base * (0.8 + 0.4 * random()));
}

function kindOf(e: unknown): SyncFailureKind {
  if (isAuthError(e)) return 'auth';
  if (e instanceof ApiCallError && e.code === 'NETWORK') return 'offline';
  return 'server';
}

function isTransient(e: unknown): boolean {
  return !(e instanceof ApiCallError) || e.code === 'NETWORK' || e.code === 'TIMEOUT' || (TRANSIENT_ERRORS as readonly string[]).includes(e.code);
}

async function noteTransient(ids: string[], e: unknown): Promise<void> {
  const now = Date.now();
  await db.transaction('rw', db.surveys, async () => {
    for (const id of ids) {
      const s = await db.surveys.get(id);
      if (!s) continue;
      const attempts = s.attempts + 1;
      const message =
        kindOf(e) === 'auth'
          ? 'Sign in to sync'
          : kindOf(e) === 'offline'
            ? 'Waiting for a connection'
            : e instanceof ApiCallError && e.code === 'TIMEOUT'
              ? 'Slow connection or busy server — will retry shortly'
              : 'Server error — will retry';
      // No backoff when there is nothing to wait out: signed out (it goes the moment the user
      // signs in, FR-AUTH-9) or the phone knows it is offline (the online event sends it).
      const knownOffline = kindOf(e) === 'offline' && typeof navigator !== 'undefined' && navigator.onLine === false;
      await db.surveys.update(id, {
        attempts: knownOffline ? s.attempts : attempts,
        nextAttemptAt: kindOf(e) === 'auth' || knownOffline ? 0 : now + backoffMs(attempts),
        lastAttemptAt: new Date(now).toISOString(),
        lastError: { kind: kindOf(e), message, code: e instanceof ApiCallError ? e.code : undefined },
      });
    }
  });
}

async function due(status: OutboxSurvey['status'], force: boolean): Promise<OutboxSurvey[]> {
  const now = Date.now();
  return (await db.surveys.where('status').equals(status).toArray()).filter((s) => force || s.nextAttemptAt <= now);
}

/** Push every due survey. Returns false when the run should stop (offline, signed out, busy). */
async function pushSurveys(force: boolean): Promise<boolean> {
  const entries = await db.outbox.orderBy('seq').filter((e) => e.kind === 'survey').toArray();
  const dueIds = new Set((await due('pending', force)).map((s) => s.id));
  const queue = entries.filter((e) => dueIds.has(e.surveyId));
  for (let i = 0; i < queue.length; i += SURVEYS_PER_CALL) {
    const batch = queue.slice(i, i + SURVEYS_PER_CALL);
    const surveys = (await db.surveys.bulkGet(batch.map((b) => b.surveyId))).filter((s): s is OutboxSurvey => !!s);
    let results: PushResult[];
    try {
      results = (await api<{ results: PushResult[] }>('sync.push', { items: surveys.map((s) => ({ outboxId: s.id, survey: s.survey, attachments: s.attachments })) })).results;
    } catch (e) {
      await noteTransient(surveys.map((s) => s.id), e);
      if (isAuthError(e)) notifyAuthRequired();
      // W83: a slow answer holds back only this survey; the others (and photos) still go.
      if (e instanceof ApiCallError && e.code === 'TIMEOUT') continue;
      if (isTransient(e) || isAuthError(e) || (e instanceof ApiCallError && e.code === 'UPGRADE_REQUIRED')) return false;
      // A whole-call permanent error (e.g. FORBIDDEN): mark these failed, keep going.
      await db.surveys.bulkUpdate(surveys.map((s) => ({ key: s.id, changes: { status: 'failed' as const } })));
      notifyChanged();
      continue;
    }
    const now = new Date().toISOString();
    const done: string[] = [];
    await db.transaction('rw', db.surveys, db.outbox, async () => {
      for (const r of results) {
        const id = String(r.outboxId);
        const s = await db.surveys.get(id);
        if (!s) continue;
        if (r.status === 'ok') {
          await db.outbox.where('surveyId').equals(id).filter((e) => e.kind === 'survey').delete();
          // The server holds the parent now, so its photos may follow.
          for (const a of s.attachments) await db.outbox.add({ kind: 'photo', surveyId: id, attachmentId: a.id, createdAt: now });
          await db.surveys.update(id, { status: s.attachments.length ? 'uploading' : 'synced', syncedAt: s.attachments.length ? undefined : now, attempts: 0, nextAttemptAt: 0, lastError: undefined, lastAttemptAt: now });
          if (!s.attachments.length) done.push(id);
        } else {
          // The outbox entry stays: Retry puts the survey back to pending, Discard removes both.
          await db.surveys.update(id, { status: 'failed', lastAttemptAt: now, lastError: { kind: 'server', message: r.error?.message ?? 'Rejected by the server', code: r.error?.code } });
        }
      }
    });
    // W54: a survey with no photos is complete on the server now: free the phone.
    for (const id of done) await forgetSentSurvey(id, now);
    if (results.some((r) => r.status === 'ok')) setLastSync(now);
    notifyChanged();
  }
  return true;
}

/** W86: the photo's saved file could not be read on this phone (its bytes are still listed). */
export class PhotoReadError extends Error {
  constructor(readonly reason: unknown) {
    super(`This phone could not read a saved photo (${reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason)})`);
    this.name = 'PhotoReadError';
  }
}

/**
 * W86: one chunk of a saved photo. iPhones (WebKit) sometimes refuse Blob.arrayBuffer() on a photo
 * kept in IndexedDB after the app was closed; FileReader and Response read the same file another way.
 */
async function readPart(blob: Blob, start: number, end: number): Promise<Uint8Array> {
  let part: Blob;
  try {
    part = blob.slice(start, end);
  } catch (e) {
    throw new PhotoReadError(e);
  }
  const attempts: (() => Promise<ArrayBuffer>)[] = [
    () => part.arrayBuffer(),
    () =>
      new Promise<ArrayBuffer>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result as ArrayBuffer);
        r.onerror = () => reject(r.error ?? new Error('FileReader failed'));
        r.readAsArrayBuffer(part);
      }),
    () => new Response(part).arrayBuffer(),
  ];
  let first: unknown;
  for (const read of attempts) {
    try {
      return new Uint8Array(await read());
    } catch (e) {
      first ??= e;
    }
  }
  throw new PhotoReadError(first);
}

/**
 * W87: saves upload progress on a photo row. Safari on iPhone writes the whole row again, photo
 * included, and for a photo saved days earlier it can fail ("Error preparing Blob/File data to be
 * stored in object store"), so the photo was never marked sent and its survey stuck for good. Then
 * the photo is read (that still works) and stored again as a fresh copy, with the progress.
 *
 * W88: that failed write also left Safari unable to find the phone's other saved photos
 * ("NotFoundError") for the rest of the run, so each run sent 3 photos a survey and no more. The
 * failing write is no longer tried: progress is always saved with a fresh copy of the photo.
 *
 * W90: a photo's bytes live in `photoBytes` and its row has no Blob, so progress is a plain row
 * update. A photo saved before W90 moves its bytes there first (read once, then never rewritten).
 */
export async function savePhotoProgress(id: string, changes: Partial<Pick<PhotoBlob, 'uploadedChunks' | 'uploaded' | 'url'>>): Promise<void> {
  const p = await withReconnect(() => db.photos.get(id));
  if (!p) return;
  if (!p.blob) {
    await withReconnect(() => db.photos.update(id, changes));
    return;
  }
  const { blob, ...row } = p;
  const data = blob.size && !p.evicted ? await readPart(blob, 0, blob.size) : null;
  if (data && data.byteLength !== blob.size) throw new PhotoReadError(new Error(`read ${data.byteLength} of ${blob.size} bytes`));
  await withReconnect(() =>
    db.transaction('rw', db.photos, db.photoBytes, async () => {
      if (data) await db.photoBytes.put({ id, data: data.slice().buffer });
      await db.photos.put({ ...row, ...changes });
    }),
  );
}

/**
 * W89: true when the server needs nothing more for this photo: it is there ("done", e.g. filed by the
 * QA/QC team from a draft report) or the team wrote it off ("lost"). Used only for a photo this phone
 * can't read or no longer has, so it leaves the queue. Any doubt (no answer, older server) is false.
 */
async function settledOnServer(attachmentId: string): Promise<boolean> {
  try {
    const r = await api<FileStatusResult>('files.status', { attachmentIds: [attachmentId] });
    const state = r.states[attachmentId];
    return state === 'done' || state === 'lost' || state === 'missing';
  } catch {
    return false;
  }
}

/** W88: one reconnect per upload run, shared by the three upload slots. */
let reconnecting: Promise<void> | null = null;

/** W88: a photo Safari says it can't find is read again once after reconnecting to the phone's storage. */
async function readPhotoPart(attachmentId: string, start: number, end: number): Promise<Uint8Array> {
  const first = await withReconnect(() => loadPhoto(attachmentId));
  if (!first) throw new PhotoReadError(new Error('photo row gone'));
  try {
    return await readPart(first.blob, start, end);
  } catch (e) {
    if (!(e instanceof PhotoReadError)) throw e;
    await (reconnecting ??= reconnectDb());
    const again = await loadPhoto(attachmentId);
    if (!again) throw e;
    return readPart(again.blob, start, end);
  }
}

/**
 * Sends one photo; 'missing' when its bytes are no longer on the phone (W48). Full-size bytes are
 * only ever evicted after the server confirmed the photo, so an evicted photo is already done.
 */
async function uploadPhoto(attachmentId: string): Promise<UploadResult | 'missing'> {
  const p = await db.photos.get(attachmentId);
  if (!p) return 'missing';
  if (p.uploaded || p.evicted) return { received: [], done: true, url: p.url ?? '' };
  const count = Math.max(1, Math.ceil(p.size / UPLOAD_CHUNK_BYTES));
  // W111 (B6): straight to Google Drive when it can; any trouble falls back to files.upload below.
  if (count === 1 && !p.uploadedChunks.length) {
    const direct = await uploadDirect(attachmentId, p.size, p.mimeType);
    if (direct) return direct;
  }
  let last: UploadResult | null = null;
  let conflicts = 0;
  for (let i = 0; i < count; i++) {
    const fresh = await db.photos.get(attachmentId);
    if (!fresh) return 'missing';
    // W48: the last chunk is always sent when nothing else was this run. A run cut off after the
    // server stored every chunk otherwise sends nothing and never learns the photo is done; the
    // server answers a repeated chunk from its ledger.
    if (fresh.uploadedChunks.includes(i) && !(i === count - 1 && last === null)) continue;
    const part = await readPhotoPart(attachmentId, i * UPLOAD_CHUNK_BYTES, (i + 1) * UPLOAD_CHUNK_BYTES);
    try {
      last = await answered<UploadResult>('files.upload', { attachmentId, chunkIndex: i, chunkCount: count, totalSize: p.size, data: base64Encode(part), sha256: bytesToHex(sha256(part)) });
    } catch (e) {
      // The server already has more (or fewer) chunks than we thought: adopt its list, retry from there.
      if (e instanceof ApiCallError && e.code === 'CONFLICT' && ++conflicts <= 3) {
        const received = (e.details as { received?: number[] } | undefined)?.received ?? [];
        await savePhotoProgress(attachmentId, { uploadedChunks: received });
        i = -1;
        continue;
      }
      throw e;
    }
    // Progress is saved per chunk, so nothing is uploaded twice after an interruption.
    await savePhotoProgress(attachmentId, { uploadedChunks: last.received });
    if (last.done) break;
  }
  if (!last) throw new Error('No chunk of the photo was sent'); // unreachable: the last chunk always goes
  return last;
}

/**
 * W114: a photo call whose answer came back empty is a server hiccup, not a crash: it is retried like
 * any busy server (INTERNAL is transient) and the call's name reaches the ErrorLog. A phone once
 * failed with "Cannot read properties of undefined (reading 'done')" in the middle of an upload.
 */
async function answered<T>(action: string, payload: unknown): Promise<T> {
  const r = await api<T>(action, payload);
  if (r === undefined || r === null || typeof r !== 'object') throw new ApiCallError('INTERNAL', `The server gave no answer to ${action}; it will be tried again.`);
  return r;
}

const DIRECT_OFF_KEY = 'mqi-direct-upload-off';
/** W111: after the direct route fails while online, the old route is used for this long. */
const DIRECT_OFF_MS = 60 * 60 * 1000;
const DIRECT_TIMEOUT_MS = 120_000;

function directAllowed(): boolean {
  if (typeof location === 'undefined' || typeof fetch === 'undefined') return false;
  try {
    return Date.now() > Number(store()?.getItem(DIRECT_OFF_KEY) ?? 0);
  } catch {
    return true;
  }
}

function directOff(reason: string): void {
  try {
    store()?.setItem(DIRECT_OFF_KEY, String(Date.now() + DIRECT_OFF_MS));
  } catch {
    // storage blocked: tried again next photo
  }
  void Promise.resolve()
    .then(() => reportError(new Error(`Direct photo upload off for an hour: ${reason}`), 'warn'))
    .catch(() => undefined);
}

/**
 * W111 (B6): sends a photo straight to Google Drive. The server opens a one-time upload link
 * (files.directStart), the bytes go to Google with one PUT, and the file id Google returns is
 * recorded (files.directDone). No Apps Script time is spent on the bytes, so it is much faster.
 * null = use the old route (files.upload): the link couldn't be used from here (an old page's
 * security rules, a proxy …), in which case the direct route rests for an hour.
 */
async function uploadDirect(attachmentId: string, size: number, mime: string): Promise<UploadResult | null> {
  if (!directAllowed()) return null;
  const start = await answered<DirectStartResult>('files.directStart', { attachmentId, totalSize: size, origin: location.origin });
  if (start.done) return { received: [0], done: true, url: start.url };
  const bytes = await readPhotoPart(attachmentId, 0, size);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DIRECT_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(start.uploadUrl, { method: 'PUT', headers: { 'Content-Type': mime || 'image/jpeg' }, body: new Blob([bytes.slice().buffer], { type: mime || 'image/jpeg' }), signal: controller.signal });
  } catch (e) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new ApiCallError('NETWORK', 'No connection');
    if (controller.signal.aborted) throw new ApiCallError('TIMEOUT', 'The photo took too long to send; it will be tried again.');
    directOff(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
    return null;
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    directOff(`Drive answered ${res.status}`);
    return null;
  }
  const fileId = await res
    .json()
    .then((j: { id?: string }) => j.id)
    .catch(() => undefined);
  if (!fileId) {
    directOff('Drive gave no file id');
    return null;
  }
  const done = await answered<UploadResult>('files.directDone', { attachmentId, fileId });
  await savePhotoProgress(attachmentId, { uploadedChunks: [0] });
  return done;
}

/** v2 (W33): photos go up three at a time (each photo's chunks stay in order). */
const PHOTO_UPLOADS_AT_ONCE = 3;

/**
 * One push at a time, shared: the photo workers ask for "any survey answers waiting?" before
 * every photo, and must not push the same survey twice.
 */
let pushing: Promise<boolean> | null = null;
function pushSurveysOnce(force: boolean): Promise<boolean> {
  pushing ??= pushSurveys(force).finally(() => {
    pushing = null;
  });
  return pushing;
}

async function uploadPhotos(force: boolean): Promise<boolean> {
  reconnecting = null;
  const dueIds = new Set((await due('uploading', force)).map((s) => s.id));
  const entries = await db.outbox.orderBy('seq').filter((e) => e.kind === 'photo' && dueIds.has(e.surveyId)).toArray();
  const blocked = new Set<string>();
  const unreadable = new Map<string, number>();
  const reported = new Set<string>();
  let next = 0;
  let stopped = false;

  /** W86: one line in the server's ErrorLog per stuck survey per run: what failed, on which photo. */
  function reportStuck(entry: (typeof entries)[number], e: unknown) {
    if (reported.has(entry.surveyId)) return;
    reported.add(entry.surveyId);
    const what = e instanceof ApiCallError ? `${e.code}: ${e.message}` : e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent.replace(/\s+/g, ' ').slice(0, 160) : '';
    void Promise.resolve()
      .then(() => reportError(new Error(`Photo upload stuck — survey ${entry.surveyId.slice(0, 8)}, photo ${String(entry.attachmentId).slice(0, 8)}: ${what} · ${ua}`), 'warn'))
      .catch(() => undefined);
  }

  /** A photo is off the queue; a survey with nothing left is confirmed and freed (W54). */
  async function finishEntry(entry: (typeof entries)[number], now: string, dropPhoto: boolean): Promise<void> {
    let complete = false;
    await db.transaction('rw', [db.photos, db.photoBytes, db.outbox, db.surveys], async () => {
      // W89: a photo the phone can't read is removed, never rewritten (Safari refuses that, W87).
      if (dropPhoto) await deletePhotos([entry.attachmentId!]);
      await db.outbox.delete(entry.seq!);
      const left = await db.outbox.where('surveyId').equals(entry.surveyId).count();
      if (left === 0) {
        await db.surveys.update(entry.surveyId, { status: 'synced', syncedAt: now, lastError: undefined, attempts: 0 });
        complete = true;
      }
    });
    // W54: answers and every photo are confirmed on the server: free the phone.
    if (complete) await forgetSentSurvey(entry.surveyId, now);
    setLastSync(now);
    notifyChanged();
  }

  async function worker(): Promise<void> {
    while (!stopped) {
      // W33: survey answers always go first — a survey submitted while photos are uploading
      // does not wait for them to finish.
      if (!(await pushSurveysOnce(force))) {
        stopped = true;
        return;
      }
      const entry = entries[next++];
      if (!entry) return;
      if (blocked.has(entry.surveyId)) continue;
      try {
        const r = await uploadPhoto(entry.attachmentId!);
        const now = new Date().toISOString();
        if (r === 'missing') {
          // W89: the QA/QC team may already have filed it (done) or written it off (lost).
          if (await settledOnServer(entry.attachmentId!)) {
            await finishEntry(entry, now, true);
            continue;
          }
          // W48: the photo's bytes are gone from this phone. Its entry can never succeed; the survey
          // is shown as failed with the reason instead of being counted as synced without it. The
          // server keeps the photo listed as expected (Files state "pending"). W108: the server is told,
          // so the admin panel shows it as not on the phone.
          await reportNotOnPhone([entry.attachmentId!]);
          await db.transaction('rw', db.outbox, db.surveys, async () => {
            await db.outbox.delete(entry.seq!);
            await db.surveys.update(entry.surveyId, {
              status: 'failed',
              lastAttemptAt: now,
              lastError: { kind: 'server', message: 'A photo is no longer on this phone, so it could not be sent. The survey answers were sent; tell the QA/QC team which photo is missing.' },
            });
          });
          notifyChanged();
          continue;
        }
        if (!r?.done) throw new Error('The photo upload did not finish'); // retried with backoff
        // W87: marked sent first, on its own (it may need a fresh copy of the photo, see savePhotoProgress).
        await savePhotoProgress(entry.attachmentId!, { uploaded: true, url: r.url });
        await finishEntry(entry, now, false);
      } catch (e) {
        await noteTransient([entry.surveyId], e);
        if (isAuthError(e)) notifyAuthRequired();
        // No connection or signed out: nothing else can go either, so stop the run.
        if (kindOf(e) === 'offline' || isAuthError(e)) {
          stopped = true;
          return;
        }
        // W86: say what went wrong (once per survey per run), so a stuck queue can be diagnosed.
        reportStuck(entry, e);
        if (e instanceof PhotoReadError) {
          // W89: the server already has it (filed by the QA/QC team) or it was written off: off the queue.
          if (await settledOnServer(entry.attachmentId!)) {
            await finishEntry(entry, new Date().toISOString(), true);
            continue;
          }
          // W86: this photo can't be read on this phone; the survey's other photos still go.
          unreadable.set(entry.surveyId, (unreadable.get(entry.surveyId) ?? 0) + 1);
          await db.surveys.update(entry.surveyId, {
            lastError: {
              kind: 'server',
              message: `${unreadable.get(entry.surveyId)} photo(s) could not be read on this phone; the others keep uploading. Keep the App installed and tell the QA/QC team`,
            },
          });
          notifyChanged();
          continue;
        }
        // v2 (W15): any other photo trouble stays with its own survey — it waits out its backoff
        // (transient) or shows Retry (permanent) — and every other survey's photos carry on.
        blocked.add(entry.surveyId);
        if (!isTransient(e)) {
          const reason = e instanceof Error ? e.message : 'Photo rejected';
          await db.surveys.update(entry.surveyId, {
            status: 'failed',
            lastError: { kind: 'server', message: `Survey data saved; a photo could not upload (${reason}). Tap Retry.` },
          });
        }
        notifyChanged();
      }
    }
  }

  await Promise.all(Array.from({ length: PHOTO_UPLOADS_AT_ONCE }, worker));
  return !stopped;
}

/** W108: tells the server which of its expected photos this phone no longer has (best effort). */
async function reportNotOnPhone(ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 200) {
    try {
      await api<FilesNotOnPhoneResult>('files.notOnPhone', { attachmentIds: ids.slice(i, i + 200) });
    } catch {
      // Next check tries again.
    }
  }
}

const RECONCILE_KEY = 'mqi-photo-check';
/** W122: the automatic rescue runs at most this often, except when signal comes back or on Sync now. */
const RESCUE_EVERY_MS = 15 * 60 * 1000;
/** W122: true until the first rescue of this App session (opening the App always checks). */
let rescueFirstRun = true;

/**
 * W122 (was W108 reconcile + W111 admin-asked rescue): every time the phone is online and syncs, it
 * asks the server which of its photos are still expected and rescues them by itself, no admin button:
 * - a photo already in the queue is left to the queue;
 * - a photo the phone has whose survey is still on it goes back in the queue;
 * - a photo the phone has whose survey has left it is sent straight away, several at once;
 * - a photo it no longer has is reported, so the admin panel shows "not on the phone".
 * The answer per survey (sent again / not on the phone) goes to the admin panel when something was
 * found, or when an admin asked (older Apps still use that request). It runs on every sync with
 * signal: at most every 15 minutes, and always when signal comes back, on Sync now and on opening
 * the App. Anything not sent is tried again on the next run.
 */
export async function rescuePhotos(opts: { force?: boolean; asked?: readonly string[] } = {}): Promise<boolean> {
  const asked = new Set(opts.asked ?? []);
  let last = 0;
  try {
    last = Number(store()?.getItem(RECONCILE_KEY) ?? 0);
  } catch {
    // storage blocked: check every time
  }
  if (!opts.force && !asked.size && !rescueFirstRun && Date.now() - last < RESCUE_EVERY_MS) return false;
  rescueFirstRun = false;
  const { pending, pendingBySurvey } = await api<FilesMineResult>('files.mine');
  const bySurvey: Record<string, string[]> = pendingBySurvey ?? { '': pending };
  try {
    store()?.setItem(RECONCILE_KEY, String(Date.now()));
  } catch {
    // storage blocked
  }
  const queued = new Set((await db.outbox.filter((e) => e.kind === 'photo').toArray()).map((e) => (e as { attachmentId?: string }).attachmentId));
  const now = new Date().toISOString();
  const tally = new Map<string, { resent: number; gone: number }>();
  const gone: string[] = [];
  const direct: { id: string; surveyId: string }[] = [];
  let requeued = false;
  for (const [surveyKey, ids] of Object.entries(bySurvey)) {
    const t = { resent: 0, gone: 0 };
    tally.set(surveyKey, t);
    for (const id of ids) {
      if (queued.has(id)) continue; // already on its way
      const row = await db.photos.get(id);
      const bytes = row && !row.evicted ? await loadPhoto(id).catch(() => null) : null;
      if (!row || !bytes) {
        gone.push(id);
        t.gone++;
        continue;
      }
      await db.photos.update(id, { uploaded: false, uploadedChunks: [] });
      if (await db.surveys.get(row.surveyId)) {
        await db.transaction('rw', db.outbox, db.surveys, async () => {
          await db.outbox.add({ kind: 'photo', surveyId: row.surveyId, attachmentId: id, createdAt: now });
          await db.surveys.update(row.surveyId, { status: 'uploading', syncedAt: undefined, attempts: 0, nextAttemptAt: 0 });
        });
        requeued = true;
        t.resent++;
      } else direct.push({ id, surveyId: surveyKey });
    }
  }
  // The survey left this phone but its photos didn't: send them now, a few at once.
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PHOTO_UPLOADS_AT_ONCE, direct.length) }, async () => {
      while (next < direct.length) {
        const { id, surveyId } = direct[next++]!;
        const t = tally.get(surveyId)!;
        try {
          const r = await uploadPhoto(id);
          if (r === 'missing') {
            gone.push(id);
            t.gone++;
          } else if (r?.done) t.resent++;
        } catch {
          // Not sent this time; the next run tries again.
        }
      }
    }),
  );
  if (gone.length) await reportNotOnPhone(gone);
  for (const [surveyId, t] of tally) {
    if (!surveyId || (!t.resent && !t.gone && !asked.has(surveyId))) continue;
    try {
      await api<RescueStatus>('files.rescueDone', { surveyId, resent: t.resent, missing: t.gone });
    } catch {
      // Told on the next run.
    }
  }
  if (requeued || direct.length || gone.length) notifyChanged();
  return requeued;
}

/** W108 name kept: the automatic rescue, forced or not. */
export async function reconcilePhotos(force = false): Promise<void> {
  await rescuePhotos({ force });
}

function setLastSync(iso: string) {
  try {
    store()?.setItem(LAST_SYNC_KEY, iso);
  } catch {
    // storage blocked: the Queue just can't show the time
  }
}

async function run(force: boolean): Promise<void> {
  if (!(await getMeta<string>('session'))) return;
  if ((await pushSurveysOnce(force)) && (await uploadPhotos(force))) {
    let rescue: string[] = [];
    try {
      const pulled = await api<PullResult>('sync.pull');
      await saveOwnSurveys(pulled.surveys);
      rescue = pulled.rescue ?? [];
    } catch {
      // The list of past surveys is a convenience; it refreshes next time.
    }
    try {
      // W122: the phone rescues its own missing photos on every run with signal; what it put back in
      // the queue goes up at once.
      if (await rescuePhotos({ force, asked: rescue })) await uploadPhotos(true);
    } catch {
      // A check, not the sync; it runs again next time.
    }
  }
  await enforcePhotoBudget();
}

/**
 * Runs one sync (v1 name kept for the ported screens). `force` ignores backoff (Sync now).
 * A Web Lock keeps a second tab from syncing at the same time.
 */
export async function flushPendingSubmissions(force = false): Promise<{ succeeded: number; remaining: number }> {
  if (flushing) return { succeeded: 0, remaining: await openCount() };
  const before = await db.sent.count();
  flushing = true;
  notifyChanged();
  try {
    if (typeof navigator !== 'undefined' && navigator.locks) {
      await navigator.locks.request('mqi-sync', { ifAvailable: true }, async (lock) => {
        if (lock) await run(force);
      });
    } else {
      await run(force);
    }
  } finally {
    flushing = false;
    notifyChanged();
  }
  await scheduleNextRetry();
  const after = await db.sent.count();
  const remaining = await openCount();
  // W112: something is still waiting: Chrome wakes the background worker when there is signal.
  if (remaining > 0) requestBackgroundSend();
  return { succeeded: after - before, remaining };
}

let retryTimer: ReturnType<typeof setTimeout> | undefined;
/**
 * v2 (W34): after a failed attempt, try again the moment its backoff ends — not only at the next
 * trigger (Sync now, reopening the app, the online event, the 5-minute timer). Known-offline phones
 * wait for the online event instead.
 */
async function scheduleNextRetry(): Promise<void> {
  clearTimeout(retryTimer);
  if (!inPage() || navigator.onLine === false) return;
  if (!(await getMeta<string>('session'))) return; // signed out: signing in sends them (FR-AUTH-9)
  // Surveys waiting for a sign-in have no backoff to wait out; they go when the user signs in.
  const waiting = (await db.surveys.where('status').anyOf('pending', 'uploading').toArray()).filter((s) => s.lastError?.kind !== 'auth');
  if (!waiting.length) return;
  const at = Math.min(...waiting.map((s) => s.nextAttemptAt || 0));
  retryTimer = setTimeout(() => void flushPendingSubmissions(), Math.max(5_000, at - Date.now()));
}

async function openCount(): Promise<number> {
  return db.surveys.where('status').anyOf('pending', 'uploading').count();
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** 2 s after a save. */
export function scheduleSync(delayMs = 2_000): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flushPendingSubmissions(), delayMs);
  requestBackgroundSend();
}

type SyncRegistration = ServiceWorkerRegistration & {
  sync?: { register(tag: string): Promise<void> };
  periodicSync?: { register(tag: string, options: { minInterval: number }): Promise<void> };
};

/** W112: the Background Sync tag (sw.ts) and the Periodic Sync tag. */
export const BACKGROUND_SYNC_TAG = 'outbox';
export const PERIODIC_SYNC_TAG = 'mqi-periodic';

/**
 * W112: asks Chrome (Android, the Play Store app too) to wake MQI's background worker as soon as there
 * is a connection, even with the App closed; the worker then sends the queue itself (sw.ts). Called
 * whenever something is left to send. Does nothing where Background Sync doesn't exist (iPhone).
 */
export function requestBackgroundSend(): void {
  if (!inPage()) return;
  void navigator.serviceWorker?.ready
    .then((reg) => (reg as SyncRegistration).sync?.register(BACKGROUND_SYNC_TAG))
    .catch(() => {});
}

/**
 * W112: a regular check-in (Periodic Background Sync): an installed App is woken by Chrome about twice
 * a day at most (Chrome decides, by how much the App is used) and sends whatever is waiting. Only where
 * the browser grants it (installed App on Chrome/Android); silently nothing elsewhere.
 */
export async function registerPeriodicSend(): Promise<void> {
  try {
    const status = await navigator.permissions?.query({ name: 'periodic-background-sync' as PermissionName });
    if (status && status.state !== 'granted') return;
    const reg = (await navigator.serviceWorker?.ready) as SyncRegistration | undefined;
    // The shortest gap asked for is 1 hour; Chrome itself never wakes a site App more often than about
    // every 12 hours (longer for an App used less), so asking for less only means "as often as allowed".
    await reg?.periodicSync?.register(PERIODIC_SYNC_TAG, { minInterval: 60 * 60 * 1000 });
  } catch {
    // not supported here
  }
}
