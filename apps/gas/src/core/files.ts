import { ATTACHMENTS_HEADER, ATTACHMENTS_TAB, UPLOAD_CHUNK_BYTES, base64Decode, base64Encode, bytesToHex, can, fileGetPayload, fileStatusPayload, filesNotOnPhonePayload, photoLocation, photoRow, uploadPayload } from '@mqi/shared';
import type { FilesMineResult, FilesNotOnPhoneResult, AttachmentMeta, FileGetResult, FileState, FileStatusResult, StalledUpload, StalledUploadsResult, UploadResult } from '@mqi/shared';
import type { Ctx } from './context';
import { fail } from './errors';
import { withLock } from './lock';
import { appendByHeader, findRows } from './responses';
import { Table } from './system';
import type { Row } from './system';

/**
 * files.upload: a photo's bytes, after the server holds its survey (the Files row is created by
 * sync.push). Chunks are idempotent: the ledger records which chunks Drive has, a repeated
 * chunk is answered from the ledger, and an out-of-order chunk gets CONFLICT with the list so
 * the phone resends from the right place. One chunk is a direct Drive file; several use a
 * Drive resumable session.
 *
 * The attachments-tab row (v1's 5 columns, Photo URL = Drive link) is appended once the file
 * exists; a retry of a file left "uploaded" checks the tab for its link first.
 */

/** A chunk claimed by another request is treated as in progress for this long. */
const CLAIM_MS = 90_000;

/**
 * W108: a write to one photo's own row. Every upload used to take the server-wide lock 3–4 times
 * (about 5 s), so all phones' photos went one at a time (about a dozen a minute) and phones gave up
 * after 45 s. Only the claim needs the lock (two requests for the same chunk); after it, a request
 * writes just its own row, found by its id, and Files rows are only ever appended, never moved.
 */
function rowOnly(ctx: Ctx) {
  return Table.of(ctx.env, 'FILES', 'attachmentId');
}

function received(row: Row): number[] {
  return (row.received ?? '').split(',').filter(Boolean).map(Number);
}

function writeAttachmentRow(ctx: Ctx, f: Row, retry: boolean): void {
  const url = f.url ?? '';
  // W83: a file just created has a new link, so only a retry looks for one already in the tab.
  const already = retry && findRows(ctx.env, ATTACHMENTS_TAB, 'Photo URL', new Set([url])).length > 0;
  if (!already) {
    const meta = { surveyId: f.surveyId ?? '', itemName: f.itemName ?? '', locationName: f.locationName ?? '' } as AttachmentMeta;
    appendByHeader(ctx.env, ATTACHMENTS_TAB, ATTACHMENTS_HEADER, [photoRow(meta, url)]);
  }
  rowOnly(ctx).patch(f.attachmentId!, { state: 'done', updatedAt: ctx.nowIso });
}

function result(f: Row, chunkCount: number): UploadResult {
  if (f.state === 'done') return { received: Array.from({ length: chunkCount }, (_, i) => i), done: true, url: f.url ?? '' };
  return { received: received(f), done: false };
}

export function upload(ctx: Ctx, raw: unknown): UploadResult {
  const p = uploadPayload.parse(raw);
  const me = ctx.requireUser();

  // Claim the chunk under the lock; the Drive call happens outside it.
  const claim = withLock(ctx, () => {
    const files = Table.of(ctx.env, 'FILES', 'attachmentId');
    // W83: this one row only (a text search), not the whole register.
    const f = files.lookup(p.attachmentId);
    if (!f) return fail('NOT_FOUND', 'The survey for this photo has not reached the server yet.');
    if (f.ownerId !== me.id && me.role !== 'ADMIN') fail('FORBIDDEN', 'This photo belongs to another user.');
    if (Number(f.size) !== p.totalSize) fail('VALIDATION', 'Photo size does not match its record.');
    if (p.chunkCount !== Math.max(1, Math.ceil(p.totalSize / UPLOAD_CHUNK_BYTES))) fail('VALIDATION', 'Wrong number of chunks.');
    if (f.state === 'done' || f.state === 'uploaded') return { f, skip: true };
    const have = received(f);
    if (have.includes(p.chunkIndex)) return { f, skip: true };
    if (p.chunkIndex !== have.length) fail('CONFLICT', 'Chunks must be sent in order.', { received: have });
    const [claimIdx, claimAt] = (f.state ?? '').startsWith('claim:') ? f.state!.slice(6).split('@') : [];
    if (claimIdx === String(p.chunkIndex) && ctx.nowMs - Number(claimAt) < CLAIM_MS) fail('LOCK_TIMEOUT', 'This photo is already uploading.');
    return { f: files.patch(p.attachmentId, { state: `claim:${p.chunkIndex}@${ctx.nowMs}`, updatedAt: ctx.nowIso }), skip: false };
  });

  if (claim.skip) {
    if (claim.f.state === 'uploaded') writeAttachmentRow(ctx, claim.f, true);
    const fresh = Table.of(ctx.env, 'FILES', 'attachmentId').lookup(p.attachmentId)!;
    return result(fresh, p.chunkCount);
  }

  const f = claim.f;
  const bytes = base64Decode(p.data);
  const isLast = p.chunkIndex === p.chunkCount - 1;
  const expected = isLast ? p.totalSize - p.chunkIndex * UPLOAD_CHUNK_BYTES : UPLOAD_CHUNK_BYTES;
  // A short or damaged chunk is a transport fault: release the claim and answer with a
  // retryable error, so the phone sends it again (v2, W14). Nothing reaches Drive.
  const damaged =
    bytes.length !== expected
      ? `has ${bytes.length} bytes, expected ${expected}`
      : p.sha256 && bytesToHex(ctx.env.crypto.sha256(bytes)) !== p.sha256
        ? 'does not match its checksum'
        : '';
  if (damaged) {
    rowOnly(ctx).patch(p.attachmentId, { state: 'pending', updatedAt: ctx.nowIso });
    fail('INTERNAL', `Photo chunk ${p.chunkIndex} ${damaged}; it will be sent again.`);
  }
  // v2 (W32): the bytes must really be the image type on record — nothing else reaches Drive.
  if (p.chunkIndex === 0 && !looksLike(bytes, claim.f.mimeType ?? 'image/jpeg')) {
    rowOnly(ctx).patch(p.attachmentId, { state: 'pending', updatedAt: ctx.nowIso });
    fail('VALIDATION', 'This photo is not a JPEG, PNG or WebP image.');
  }

  const survey = Table.of(ctx.env, 'SURVEYS', 'surveyId').lookup(f.surveyId ?? '');
  const where = photoLocation({
    region: survey?.region ?? '',
    campusName: survey?.campusName ?? '',
    surveyId: f.surveyId ?? '',
    date: survey?.submittedAt ?? ctx.nowIso,
    itemName: f.itemName ?? '',
    mimeType: f.mimeType ?? 'image/jpeg',
    location: f.floorLevel ? { floorLevel: f.floorLevel, type: f.locationType ?? '', name: f.locationLabel ?? '' } : undefined,
  });

  // W82: the survey's folders are found or created under the lock: a phone uploads several photos at
  // once, and each upload used to create its own copy of a new folder (photos split across copies).
  // W108: a folder already made is known from the cache, without waiting for the lock.
  const folder = () => ctx.env.drive.cachedFolder(where.folders) ?? withLock(ctx, () => ctx.env.drive.ensureFolder(where.folders));

  let session = f.session ?? '';
  let fileId = '';
  try {
    const needsFolder = p.chunkCount === 1 || p.chunkIndex === 0 || !session;
    const folderId = needsFolder ? folder() : '';
    if (p.chunkCount === 1) {
      fileId = ctx.env.drive.createFile(folderId, where.fileName, f.mimeType ?? 'image/jpeg', bytes);
    } else {
      if (p.chunkIndex === 0 || !session) session = ctx.env.drive.startResumable(folderId, where.fileName, f.mimeType ?? 'image/jpeg', p.totalSize);
      const r = ctx.env.drive.putChunk(session, bytes, p.chunkIndex * UPLOAD_CHUNK_BYTES, p.totalSize);
      if (r.done) fileId = r.fileId ?? '';
    }
  } catch (e) {
    rowOnly(ctx).patch(p.attachmentId, { state: 'pending', updatedAt: ctx.nowIso });
    throw e;
  }

  const updated = rowOnly(ctx).patch(p.attachmentId, {
    received: [...received(f), p.chunkIndex].join(','),
    session,
    state: fileId ? 'uploaded' : 'pending',
    driveFileId: fileId,
    url: fileId ? ctx.env.drive.viewUrl(fileId) : '',
    updatedAt: ctx.nowIso,
  });
  if (fileId) {
    writeAttachmentRow(ctx, updated, false);
    return { received: Array.from({ length: p.chunkCount }, (_, i) => i), done: true, url: updated.url ?? '' };
  }
  return { received: received(updated), done: false };
}

/** files.get: every read goes through here after a scope check; Drive files are never shared. */
export function get(ctx: Ctx, raw: unknown): FileGetResult {
  const p = fileGetPayload.parse(raw);
  const me = ctx.requireUser();
  // W76: one row, not the whole register.
  const f = Table.of(ctx.env, 'FILES', 'attachmentId').lookup(p.attachmentId);
  if (!f || !f.driveFileId) return fail('NOT_FOUND', 'Photo not found.');
  if (f.ownerId !== me.id && !can(me.role, 'surveyDownload')) fail('FORBIDDEN', 'You cannot open this photo.');
  const file = ctx.env.drive.read(f.driveFileId);
  return { mimeType: file.mime, data: base64Encode(file.bytes) };
}

/**
 * W89: files.status — the state of a few of the caller's photos, one row each (no lock: read only).
 * A photo is "lost" when the QA/QC team set its Files state to lost (it can't be recovered).
 */
export function status(ctx: Ctx, raw: unknown): FileStatusResult {
  const p = fileStatusPayload.parse(raw);
  const me = ctx.requireUser();
  const files = Table.of(ctx.env, 'FILES', 'attachmentId');
  const states: Record<string, FileState> = {};
  for (const id of p.attachmentIds) {
    const f = files.lookup(id);
    if (!f || (f.ownerId !== me.id && me.role !== 'ADMIN')) states[id] = 'unknown';
    else states[id] = f.state === 'done' ? 'done' : f.state === 'lost' ? 'lost' : f.state === 'missing' ? 'missing' : 'pending';
  }
  return { states };
}

/** W108: a photo the server still expects (not received, written off or reported gone). */
const stillExpected = (state: string | undefined) => state !== 'done' && state !== 'lost' && state !== 'missing';

/** W108: files.mine — the caller's photos the server still expects (read only, no lock). */
export function mine(ctx: Ctx): FilesMineResult {
  const me = ctx.requireUser();
  return {
    pending: Table.of(ctx.env, 'FILES', 'attachmentId')
      .all()
      .filter((f) => f.ownerId === me.id && stillExpected(f.state))
      .map((f) => f.attachmentId ?? '')
      .filter(Boolean),
  };
}

/**
 * W108: files.notOnPhone — the phone no longer has these photos of its own (removed, or the App's
 * data cleared), so they can never be sent: marked "missing". A photo already received is left as it
 * is, and so is one being uploaded right now. Each write is that photo's own row.
 */
export function notOnPhone(ctx: Ctx, raw: unknown): FilesNotOnPhoneResult {
  const p = filesNotOnPhonePayload.parse(raw);
  const me = ctx.requireUser();
  const files = Table.of(ctx.env, 'FILES', 'attachmentId');
  let marked = 0;
  for (const id of p.attachmentIds) {
    const f = files.lookup(id);
    if (!f || f.ownerId !== me.id || !stillExpected(f.state) || (f.state ?? '').startsWith('claim:')) continue;
    files.patch(id, { state: 'missing', updatedAt: ctx.nowIso });
    marked++;
  }
  if (marked) ctx.env.cache.remove('files.stalled');
  return { marked };
}

/** W90: photos still expected this long after their survey arrived count as stalled. */
export const STALLED_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * W90: files.stalled — surveys whose photos have waited more than a day (admins). Reads the photo
 * register once (no lock: read only) and is kept 10 minutes.
 */
export function stalled(ctx: Ctx): StalledUploadsResult {
  ctx.requireUser();
  const key = 'files.stalled';
  const cached = ctx.env.cache.get(key);
  if (cached) return JSON.parse(cached) as StalledUploadsResult;
  const bySurvey = new Map<string, { owner: string; waiting: number; notOnPhone: number; total: number; since: string; lastReceived: string }>();
  for (const r of Table.of(ctx.env, 'FILES', 'attachmentId').all()) {
    const id = r.surveyId ?? '';
    if (!id) continue;
    const s = bySurvey.get(id) ?? { owner: r.ownerId ?? '', waiting: 0, notOnPhone: 0, total: 0, since: r.createdAt ?? '', lastReceived: '' };
    s.total++;
    if (r.state === 'done') {
      if ((r.updatedAt ?? '') > s.lastReceived) s.lastReceived = r.updatedAt ?? '';
    } else if (r.state === 'missing') s.notOnPhone++;
    else if (r.state !== 'lost') s.waiting++;
    if ((r.createdAt ?? '') < s.since) s.since = r.createdAt ?? '';
    bySurvey.set(id, s);
  }
  // W108: a survey with photos its phone no longer has is listed too (they need the QA/QC team).
  const late = [...bySurvey].filter(([, s]) => (s.waiting > 0 || s.notOnPhone > 0) && s.since && ctx.nowMs - Date.parse(s.since) > STALLED_AFTER_MS);
  const users = Table.of(ctx.env, 'USERS', 'id');
  const surveys = Table.of(ctx.env, 'SURVEYS', 'surveyId');
  const out: StalledUpload[] = late.map(([surveyId, s]) => {
    const u = users.get(s.owner);
    return { surveyId, campusName: surveys.lookup(surveyId)?.campusName ?? '', surveyor: u?.name || u?.email || s.owner, waiting: s.waiting, total: s.total, since: s.since, lastReceived: s.lastReceived, ...(s.notOnPhone ? { notOnPhone: s.notOnPhone } : {}) };
  });
  out.sort((x, y) => x.since.localeCompare(y.since));
  const result = { surveys: out };
  try {
    ctx.env.cache.put(key, JSON.stringify(result), 600);
  } catch {
    // Too big to keep: worked out again next time.
  }
  return result;
}

/** File signatures of the photo types the app saves (JPEG, PNG, WebP). */
function looksLike(b: Uint8Array, mime: string): boolean {
  if (mime === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (mime === "image/png") return b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  if (mime === "image/webp") return String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP";
  return false;
}
