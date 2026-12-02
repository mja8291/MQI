import { beforeEach, describe, expect, test, vi } from 'vitest';
import { API_VERSION, RESPONSES_TAB, RUBRIC_VERSION, UPLOAD_CHUNK_BYTES, scoreSurveyFor, uuidv7 } from '@mqi/shared';
import type { AttachmentMeta, SurveyLocation, SubmittedSurvey, WhoAmI } from '@mqi/shared';
// The real server core, in-process, on the in-memory Sheets/Drive fake.
import { createMemoryEnv } from '../../../../gas/src/adapters/memory';
import type { MemoryEnv } from '../../../../gas/src/adapters/memory';
import { DEV_PASSWORD, seedDevEnv } from '../../../../gas/src/dev/server';
import { handleRequest } from '../../../../gas/src/core/router';
import { Table } from '../../../../gas/src/core/system';
import { AUTH_REQUIRED_EVENT } from '../auth/events';
import { db, enforcePhotoBudget, getDraft, getDrafts, putPhoto, queueSurvey, retrySurvey, saveDraft, setMeta } from './db';
import { backoffMs, flushPendingSubmissions, reconcilePhotos } from './sync';

let env: MemoryEnv;
let offline = false;
/** W111: direct uploads to Drive refused (as an old page's security rules would). */
let directBlocked = false;
let directPuts = 0;
/** Fails the next N calls to this action with no answer (as a dropped connection would). */
const dropNext: Record<string, number> = {};
/** W83: answers the next N calls to this action with a server error page (busy), as Google does under load. */
const busyNext: Record<string, number> = {};
let seq = 0;
const rnd = (n: number) => crypto.getRandomValues(new Uint8Array(n));

beforeEach(async () => {
  env = createMemoryEnv();
  seedDevEnv(env);
  offline = false;
  directBlocked = false;
  directPuts = 0;
  try {
    localStorage.clear();
  } catch {
    // no storage in this environment
  }
  for (const k of Object.keys(dropNext)) delete dropNext[k];
  for (const k of Object.keys(busyNext)) delete busyNext[k];
  await Promise.all(db.tables.map((t) => t.clear()));
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (offline) throw new TypeError('Failed to fetch');
    // W111: a direct upload goes to the Drive upload link the fake server opened ("session-N").
    if (String(url).startsWith('session-')) {
      if (directBlocked) throw new TypeError('Failed to fetch');
      directPuts++;
      const bytes = new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer());
      const r = env.drive.putChunk(String(url), bytes, 0, bytes.length);
      return new Response(JSON.stringify({ kind: 'drive#file', id: r.fileId }), { status: 200 });
    }
    const body = String(init.body);
    const action = (JSON.parse(body) as { action: string }).action;
    if (busyNext[action]) {
      busyNext[action]--;
      return new Response('busy', { status: 503 });
    }
    if (dropNext[action]) {
      dropNext[action]--;
      // The request reaches the server, but the answer is lost.
      handleRequest(env, body);
      throw new TypeError('Failed to fetch');
    }
    return new Response(JSON.stringify(handleRequest(env, body)), { status: 200 });
  });
  const login = handleRequest(env, JSON.stringify({ action: 'auth.login', apiVersion: API_VERSION, payload: { email: 'surveyor@tcf.test', password: DEV_PASSWORD } }));
  if (!login.ok) throw new Error('login failed');
  await setMeta('session', (login.data as WhoAmI).sessionToken);
});

async function makeQueued(opts: { photoBytes?: number; tamper?: boolean } = {}): Promise<SubmittedSurvey> {
  const id = uuidv7(rnd, Date.now() + seq++);
  const photoId = uuidv7(rnd, Date.now() + seq++);
  const withPhoto = opts.photoBytes !== undefined;
  const loc: SurveyLocation = {
    id: 'r1',
    floorLevel: 'Roof',
    type: 'Roof',
    name: 'Roof 1',
    scores: {
      'Access to roof area /tanks': 'Good',
      'Roof Screeding/roof drainage': 'Ok',
      'Water Storage (Overhead Tank)': 'Ok',
      'External Plumbing': 'Good',
      'Grill Gate': 'N/A',
      'Solar Panels/Inverter/Batteries': 'Good',
      Plaster: 'Poor',
      Masonry: 'Good',
      // W56: from the overflow answer below (Provided); no drilling check, so no slab assessment.
      'Proper Overflow Disposal System': 'Good',
    },
    photos: withPhoto ? { Plaster: [photoId] } : {},
    notes: {},
  };
  const r = scoreSurveyFor([loc], RUBRIC_VERSION);
  const survey: SubmittedSurvey = {
    id,
    rubricVersion: RUBRIC_VERSION,
    school: { schoolId: '947', name: 'OGS Trust Campus', region: 'South West', area: 'Gadap West I' },
    asm: 'A',
    apm: 'B',
    principal: 'C',
    powerSupply: 'Solar',
    structuralConcern: 'NO',
    buildingStructure: 'RCC',
    typeOfStructure: 'Hybrid',
    centerBeam: 'NO',
    drillingCheck: { done: 'NO', pointMarked: '', slabAssessment: '', slabThicknessMm: '', screedThicknessMm: '', holeRepaired: '' },
    siteChecks: { roofAccessType: 'None', overflowDisposal: 'Provided', roofClean: 'Yes', rainSpoutsClear: 'Yes', riskFactors: [], riskFactorOther: '' },
    complaints: '',
    declaration: true,
    locations: [loc as SubmittedSurvey['locations'][number]],
    reviewPhotos: {},
    startTime: new Date().toISOString(),
    endTime: new Date().toISOString(),
    timeTakenSeconds: 60,
    pausedSeconds: 0,
    scores: {
      overall: opts.tamper ? 1 : r.overall,
      functionality: r.categories.Functionality.score,
      safety: r.categories.Safety.score,
      aesthetics: r.categories.Aesthetics.score,
      major: r.major,
      minor: r.minor,
      criticalItems: r.criticalItems,
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const attachments: AttachmentMeta[] = [];
  if (withPhoto) {
    const bytes = new Uint8Array(opts.photoBytes!).map((_, i) => i % 251);
    bytes.set([0xff, 0xd8, 0xff]); // a real JPEG signature (W32 server check)
    await putPhoto({ id: photoId, surveyId: id, blob: new Blob([bytes], { type: 'image/jpeg' }), mimeType: 'image/jpeg', size: bytes.length });
    attachments.push({ id: photoId, surveyId: id, itemName: 'Plaster', locationName: 'Roof 1', location: { floorLevel: 'Roof', type: 'Roof', name: 'Roof 1' }, mimeType: 'image/jpeg', size: bytes.length });
  }
  await queueSurvey(survey, attachments);
  return survey;
}

/** W54: confirmed on the server — only the "sent" marker is left on the phone, no survey, no photo bytes. */
const confirmedAndFreed = async (id: string) =>
  Boolean(await db.sent.get(id)) && !(await db.surveys.get(id)) && (await db.photos.where('surveyId').equals(id).count()) === 0;
/** The action of an API call; '' for a direct upload to Drive (its body is the photo). */
const actionOf = (init: RequestInit): string => {
  try {
    return (JSON.parse(String(init.body)) as { action: string }).action;
  } catch {
    return '';
  }
};
/** W111: the old route (files.upload) for tests about it: the direct route rests. */
const oldRouteOnly = () => localStorage.setItem('mqi-direct-upload-off', String(Date.now() + 1e9));
const rows = (id: string) => env.responses.objects(RESPONSES_TAB).filter((r) => r['Survey ID'] === id);
const photoRows = (id: string) => env.responses.objects('MQI Survey Attachments').filter((r) => r['Survey ID'] === id && r['Photo URL']);

describe('submit is local and atomic', () => {
  test('record + outbox entry + draft removal in one transaction; a double tap queues once', async () => {
    const id = uuidv7(rnd);
    await saveDraft({ surveyId: id, savedAt: new Date().toISOString(), schoolName: 'X', state: {} as never });
    offline = true;
    const s = await makeQueued();
    await queueSurvey(s, []);
    expect(await db.surveys.count()).toBe(1);
    expect(await db.outbox.count()).toBe(1);
    expect((await db.surveys.get(s.id))!.status).toBe('pending');
  });

  test('a photo removed from the form keeps its bytes until Submit, which drops only unused photos', async () => {
    offline = true;
    const id = uuidv7(rnd);
    const jpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3])], { type: 'image/jpeg' });
    await putPhoto({ id: 'kept', surveyId: id, blob: jpeg, mimeType: 'image/jpeg', size: 6 });
    await putPhoto({ id: 'removed', surveyId: id, blob: jpeg, mimeType: 'image/jpeg', size: 6 });
    await putPhoto({ id: 'other-survey', surveyId: uuidv7(rnd), blob: jpeg, mimeType: 'image/jpeg', size: 6 });
    const s = await makeQueued();
    await queueSurvey({ ...s, id }, [{ id: 'kept', surveyId: id, itemName: 'Plaster', locationName: 'Roof 1', mimeType: 'image/jpeg', size: 6 }]);
    expect((await db.photos.toArray()).map((p) => p.id).sort()).toEqual(['kept', 'other-survey']);
  });

  test('a draft save that lands after Submit never brings the survey back as a draft', async () => {
    offline = true;
    const s = await makeQueued();
    const draft = { surveyId: s.id, savedAt: new Date().toISOString(), schoolName: 'X', state: {} as never };
    await saveDraft(draft); // an autosave finishing after the survey was queued
    expect(await db.drafts.count()).toBe(0);
    await db.drafts.put(draft); // the close-time save, which writes without checking
    expect(await getDrafts()).toEqual([]);
    expect(await getDraft(s.id)).toBeNull();
    expect(await db.drafts.count()).toBe(0);
    expect(await db.surveys.count()).toBe(1);
  });
});

describe('sync engine', () => {
  test('a survey with a photo syncs exactly once, then repeated syncs write nothing', async () => {
    const s = await makeQueued({ photoBytes: 5000 });
    await flushPendingSubmissions();
    expect(await confirmedAndFreed(s.id)).toBe(true);
    expect(rows(s.id)).toHaveLength(1);
    expect(photoRows(s.id)).toHaveLength(1);
    expect(env.drive.createdFiles).toBe(1);
    const appends = env.responses.appendCalls;
    await flushPendingSubmissions(true);
    await flushPendingSubmissions(true);
    expect(env.responses.appendCalls).toBe(appends);
    expect(await db.outbox.count()).toBe(0);
  });

  test('offline: stays pending with backoff, then goes when the connection is back', async () => {
    const s = await makeQueued();
    offline = true;
    await flushPendingSubmissions();
    const after = (await db.surveys.get(s.id))!;
    expect(after.status).toBe('pending');
    expect(after.lastError?.kind).toBe('offline');
    expect(after.nextAttemptAt).toBeGreaterThan(Date.now());
    offline = false;
    await flushPendingSubmissions(); // still inside the backoff window
    expect((await db.surveys.get(s.id))!.status).toBe('pending');
    await flushPendingSubmissions(true); // Sync now ignores backoff
    expect(await confirmedAndFreed(s.id)).toBe(true);
    expect(rows(s.id)).toHaveLength(1);
  });

  test('a lost answer after the server wrote the survey never duplicates rows', async () => {
    const s = await makeQueued();
    dropNext['sync.push'] = 1;
    await flushPendingSubmissions();
    expect(rows(s.id)).toHaveLength(1);
    expect((await db.surveys.get(s.id))!.status).toBe('pending');
    await flushPendingSubmissions(true);
    expect(await confirmedAndFreed(s.id)).toBe(true);
    expect(rows(s.id)).toHaveLength(1);
  });

  test('no head-of-line blocking: a rejected survey is failed, the next one still goes', async () => {
    const bad = await makeQueued({ tamper: true });
    const good = await makeQueued();
    await flushPendingSubmissions();
    expect((await db.surveys.get(bad.id))!.status).toBe('failed');
    expect((await db.surveys.get(bad.id))!.lastError?.code).toBe('VALIDATION');
    expect(await confirmedAndFreed(good.id)).toBe(true);
    // Retry puts it back; it is rejected again (the data is still wrong), never duplicated.
    await retrySurvey(bad.id);
    expect((await db.surveys.get(bad.id))!.status).toBe('pending');
  });

  test('W48: a photo no longer on the phone fails the survey visibly; it is never counted as synced', async () => {
    const s = await makeQueued({ photoBytes: 5000 });
    await db.photos.clear();
    await flushPendingSubmissions();
    const after = (await db.surveys.get(s.id))!;
    expect(after.status).toBe('failed');
    expect(after.lastError?.message).toMatch(/no longer on this phone/);
    expect(rows(s.id)).toHaveLength(1); // the answers were sent
    expect(photoRows(s.id)).toHaveLength(0);
    expect(await db.outbox.count()).toBe(0);
  });

  test('W48: every chunk already sent but the answer lost: the next run still finishes the photo', async () => {
    const s = await makeQueued({ photoBytes: 5000 });
    const [photo] = await db.photos.toArray();
    await db.photos.update(photo!.id, { uploadedChunks: [0] }); // recorded as sent, never confirmed
    await flushPendingSubmissions();
    expect(await confirmedAndFreed(s.id)).toBe(true);
    expect(env.drive.createdFiles).toBe(1);
    expect(photoRows(s.id)).toHaveLength(1);
    expect(await db.photos.get(photo!.id)).toBeUndefined(); // confirmed, so freed (W54)
  });

  test('a big photo resumes from the last chunk after an interruption', async () => {
    const size = UPLOAD_CHUNK_BYTES * 2 + 123;
    const s = await makeQueued({ photoBytes: size });
    dropNext['files.upload'] = 0;
    // Let the push and the first chunk through, then lose the connection.
    let uploads = 0;
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (actionOf(init) === 'files.upload' && ++uploads === 2) throw new TypeError('Failed to fetch');
      return real(url, init);
    });
    await flushPendingSubmissions();
    const photo = (await db.photos.toArray())[0]!;
    expect(photo.uploadedChunks).toEqual([0]);
    expect((await db.surveys.get(s.id))!.status).toBe('uploading');
    await flushPendingSubmissions(true);
    expect(await confirmedAndFreed(s.id)).toBe(true);
    expect(env.drive.createdFiles).toBe(1);
    expect([...env.drive.files.values()][0]!.bytes.length).toBe(size);
    expect(photoRows(s.id)).toHaveLength(1);
  });

  test('a revoked session keeps the survey and asks for sign-in (FR-AUTH-9)', async () => {
    const s = await makeQueued();
    await setMeta('session', 'not.a-valid-token');
    const asked = vi.fn();
    window.addEventListener(AUTH_REQUIRED_EVENT, asked);
    await flushPendingSubmissions();
    window.removeEventListener(AUTH_REQUIRED_EVENT, asked);
    expect(asked).toHaveBeenCalled();
    const after = (await db.surveys.get(s.id))!;
    expect(after.status).toBe('pending');
    expect(after.lastError?.kind).toBe('auth');
    expect(after.nextAttemptAt).toBe(0);
  });

  test('backoff is min(2^n × 5 s, 10 min) ± 20 % (W83: was 30 min)', () => {
    expect(backoffMs(0, () => 0.5)).toBe(5_000);
    expect(backoffMs(3, () => 0.5)).toBe(40_000);
    expect(backoffMs(20, () => 0.5)).toBe(10 * 60_000);
    expect(backoffMs(1, () => 0)).toBe(8_000);
    expect(backoffMs(1, () => 1)).toBe(12_000);
  });

  test('W83: a busy or slow server holds back only that survey; the rest of the queue still goes in the same run', async () => {
    oldRouteOnly();
    const first = await makeQueued({ photoBytes: 2000 });
    const second = await makeQueued({ photoBytes: 2000 });
    busyNext['sync.push'] = 1;
    await flushPendingSubmissions();
    // The second survey and its photo went; the first waits out a short backoff, still safe on the phone.
    expect(await db.sent.get(second.id)).toBeTruthy();
    const waiting = await db.surveys.get(first.id);
    expect(waiting).toMatchObject({ status: 'pending' });
    expect(waiting!.lastError?.message).toMatch(/busy server/);
    expect(await db.photos.where('surveyId').equals(first.id).count()).toBe(1);
    // A busy answer to a photo holds back only that survey's photos too.
    busyNext['files.upload'] = 1;
    await flushPendingSubmissions(true);
    expect((await db.surveys.get(first.id))?.status).toBe('uploading');
    await flushPendingSubmissions(true);
    expect(await db.sent.get(first.id)).toBeTruthy();
  });

  /** A survey's photos stored the pre-W90 way: the Blob in the photo row, no separate bytes. */
  async function makeLegacy(surveyId: string): Promise<void> {
    for (const row of await db.photos.where('surveyId').equals(surveyId).toArray()) {
      const bytes = await db.photoBytes.get(row.id);
      await db.photos.put({ ...row, blob: new Blob([bytes!.data], { type: row.mimeType }) });
      await db.photoBytes.delete(row.id);
    }
  }

  test('W90: a new photo keeps its bytes apart, written once; no write ever carries a photo again', async () => {
    const s = await makeQueued({ photoBytes: 1500 });
    const row = (await db.photos.where('surveyId').equals(s.id).first())!;
    expect(row.blob).toBeUndefined();
    expect((await db.photoBytes.get(row.id))!.data.byteLength).toBe(1500);
    const realPut = db.photos.put.bind(db.photos);
    const realUpdate = db.photos.update.bind(db.photos);
    const refuse = () => Promise.reject(new Error('Error preparing Blob/File data to be stored in object store'));
    const putSpy = vi.spyOn(db.photos, 'put').mockImplementation(((r: { blob?: Blob }) => (r.blob ? refuse() : realPut(r as never))) as never);
    const updSpy = vi.spyOn(db.photos, 'update').mockImplementation(((id: string, c: Record<string, unknown>) => ('blob' in c ? refuse() : realUpdate(id, c as never))) as never);
    try {
      await flushPendingSubmissions();
    } finally {
      putSpy.mockRestore();
      updSpy.mockRestore();
    }
    expect(await db.sent.get(s.id)).toBeTruthy();
    expect(photoRows(s.id)).toHaveLength(1);
    expect(await db.photoBytes.count()).toBe(0); // freed with the survey (W54)
  });

  test('W86: when the phone refuses to read a saved photo one way, another way is tried and the photo still goes', async () => {
    const s = await makeQueued({ photoBytes: 1500 });
    const spy = vi.spyOn(Blob.prototype, 'arrayBuffer').mockRejectedValue(new DOMException('The I/O read operation failed.', 'NotReadableError'));
    try {
      await flushPendingSubmissions();
    } finally {
      spy.mockRestore();
    }
    expect(await db.sent.get(s.id)).toBeTruthy();
    expect(photoRows(s.id)).toHaveLength(1);
  });

  test('W87: when Safari cannot save progress on an old photo, a fresh copy is stored and the survey still completes', async () => {
    const s = await makeQueued({ photoBytes: 1500 });
    await makeLegacy(s.id);
    const real = db.photos.update.bind(db.photos);
    const realGet = db.photos.get.bind(db.photos);
    // Safari refuses to rewrite a row that still holds an old photo Blob.
    const spy = vi.spyOn(db.photos, 'update').mockImplementation((async (id: string, changes: Record<string, unknown>) =>
      (await realGet(id))?.blob && ('uploadedChunks' in changes || 'uploaded' in changes)
        ? Promise.reject(new Error('Error modifying one or more objects. Errors: UnknownError: Error preparing Blob/File data to be stored in object store'))
        : real(id, changes as never)) as never);
    try {
      await flushPendingSubmissions();
    } finally {
      spy.mockRestore();
    }
    expect(await db.sent.get(s.id)).toBeTruthy();
    expect(photoRows(s.id)).toHaveLength(1);
  });

  test('W88: a photo Safari "cannot find" is read again after reconnecting to storage, and progress never uses the failing write', async () => {
    const s = await makeQueued({ photoBytes: 1500 });
    await makeLegacy(s.id);
    let lost = true; // until the App reconnects, every saved photo reads as "not found"
    const realGet = db.photos.get.bind(db.photos);
    const unreadable = { size: 1500, type: 'image/jpeg', slice: () => { throw new DOMException('The object can not be found here.', 'NotFoundError'); } };
    const getSpy = vi.spyOn(db.photos, 'get').mockImplementation((async (id: string) => {
      const row = await realGet(id);
      return row && lost ? { ...row, blob: unreadable } : row;
    }) as never);
    const realClose = db.close.bind(db);
    const closeSpy = vi.spyOn(db, 'close').mockImplementation(((o?: never) => {
      lost = false;
      realClose(o);
    }) as never);
    const updateSpy = vi.spyOn(db.photos, 'update');
    try {
      await flushPendingSubmissions();
    } finally {
      getSpy.mockRestore();
      closeSpy.mockRestore();
    }
    expect(lost).toBe(false); // the App reconnected
    // No write ever carries a photo's bytes again (W90), so Safari has nothing to refuse.
    expect(updateSpy.mock.calls.filter(([, c]) => typeof c === 'object' && 'blob' in c)).toHaveLength(0);
    updateSpy.mockRestore();
    expect(await db.sent.get(s.id)).toBeTruthy();
    expect(photoRows(s.id)).toHaveLength(1);
  });

  test('W89: a photo this phone cannot read leaves the queue once the server has it (filed by QA/QC) or it is written off', async () => {
    oldRouteOnly();
    const s = await makeQueued({ photoBytes: 1500 });
    await makeLegacy(s.id);
    const photoId = (await db.photos.where('surveyId').equals(s.id).first())!.id;
    const realGet = db.photos.get.bind(db.photos);
    const unreadable = { size: 1500, type: 'image/jpeg', slice: () => { throw new DOMException('The object can not be found here.', 'NotFoundError'); } };
    const getSpy = vi.spyOn(db.photos, 'get').mockImplementation((async (id: string) => {
      const row = await realGet(id);
      return row ? { ...row, blob: unreadable } : row; // never readable, even after reconnecting
    }) as never);
    try {
      await flushPendingSubmissions(true);
      // The server still expects it: the photo stays queued and on the phone.
      expect(await db.sent.get(s.id)).toBeUndefined();
      expect(await db.outbox.where('surveyId').equals(s.id).count()).toBe(1);
      // The QA/QC team writes it off (or files a copy): the next run clears the survey.
      Table.of(env, 'FILES', 'attachmentId').patch(photoId, { state: 'lost' });
      await flushPendingSubmissions(true);
    } finally {
      getSpy.mockRestore();
    }
    expect(await db.sent.get(s.id)).toBeTruthy();
    expect(await db.outbox.where('surveyId').equals(s.id).count()).toBe(0);
    expect(await db.photos.get(photoId)).toBeUndefined();
  });

  test('W54: a confirmed survey frees the phone; photos not yet sent are never removed', async () => {
    const sent = await makeQueued({ photoBytes: 3000 });
    await flushPendingSubmissions();
    expect(await confirmedAndFreed(sent.id)).toBe(true);
    offline = true;
    const waiting = await makeQueued({ photoBytes: 4000 });
    expect(await enforcePhotoBudget(1000)).toBe(0); // the only photo left is unsent: kept
    expect(await db.photos.where('surveyId').equals(waiting.id).count()).toBe(1);
    // The marker keeps a confirmed survey from being queued again or coming back as a draft.
    await queueSurvey({ ...sent }, []);
    expect(await db.surveys.get(sent.id)).toBeUndefined();
    await saveDraft({ surveyId: sent.id, savedAt: new Date().toISOString(), schoolName: 'X', state: {} as never });
    expect(await db.drafts.get(sent.id)).toBeUndefined();
  });
});

describe('W108: photos the server expects but the phone no longer queues', () => {
  const fileState = (attachmentId: string) => Table.of(env, 'FILES', 'attachmentId').lookup(attachmentId)?.state;

  /** Sends the answers only: every photo upload finds no connection, so the run stops there. */
  async function answersOnly(s: SubmittedSurvey): Promise<string> {
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (['files.upload', 'files.directStart'].includes(actionOf(init))) throw new TypeError('Failed to fetch');
      return real(url, init);
    });
    await flushPendingSubmissions();
    vi.stubGlobal('fetch', real);
    await db.surveys.update(s.id, { nextAttemptAt: 0 }); // the retry wait is over
    expect(rows(s.id)).toHaveLength(1);
    return (await db.photos.toArray())[0]!.id;
  }

  test('a photo gone from the phone mid-upload is reported: the server stops waiting for it', async () => {
    const s = await makeQueued({ photoBytes: 5000 });
    const id = await answersOnly(s);
    await db.photos.clear();
    await flushPendingSubmissions();
    expect(fileState(id)).toBe('missing');
  });

  test('a photo still on the phone but out of its queue goes back in the queue and is sent', async () => {
    const s = await makeQueued({ photoBytes: 5000 });
    const id = await answersOnly(s);
    await db.outbox.clear(); // the queue lost it; the photo and the survey are still on the phone
    await db.surveys.update(s.id, { status: 'synced' });
    await reconcilePhotos(true);
    expect(await db.outbox.where('surveyId').equals(s.id).count()).toBe(1);
    await flushPendingSubmissions();
    expect(fileState(id)).toBe('done');
    expect(photoRows(s.id)).toHaveLength(1);
  });

  test('a photo the phone no longer has at all is reported "not on the phone"', async () => {
    const s = await makeQueued({ photoBytes: 5000 });
    const id = await answersOnly(s);
    await db.outbox.clear();
    await db.photos.clear();
    await db.surveys.clear();
    await reconcilePhotos(true);
    expect(fileState(id)).toBe('missing');
    // Not again within 6 hours unless forced, and nothing is asked while photos are still queued.
    let asked = 0;
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (actionOf(init) === 'files.mine') asked++;
      return real(url, init);
    });
    await reconcilePhotos();
    expect(asked).toBe(0);
  });
});

describe('W111: photos straight to Google Drive; rescue asked by an admin', () => {
  const fileState = (attachmentId: string) => Table.of(env, 'FILES', 'attachmentId').lookup(attachmentId)?.state;
  const adminSession = () => {
    const r = handleRequest(env, JSON.stringify({ action: 'auth.login', apiVersion: API_VERSION, payload: { email: 'admin@tcf.test', password: DEV_PASSWORD } }));
    if (!r.ok) throw new Error('admin login failed');
    return (r.data as WhoAmI).sessionToken;
  };

  test('a photo goes straight to Drive (no bytes through the server) and is recorded once', async () => {
    const s = await makeQueued({ photoBytes: 5000 });
    let viaServer = 0;
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (actionOf(init) === 'files.upload') viaServer++;
      return real(url, init);
    });
    await flushPendingSubmissions();
    expect(directPuts).toBe(1);
    expect(viaServer).toBe(0);
    expect(photoRows(s.id)).toHaveLength(1);
    expect(env.drive.createdFiles).toBe(1);
    expect(await confirmedAndFreed(s.id)).toBe(true);
  });

  test('when Drive refuses the direct route, the photo still goes the old way, and the direct route rests', async () => {
    directBlocked = true;
    const s = await makeQueued({ photoBytes: 5000 });
    await flushPendingSubmissions();
    expect(photoRows(s.id)).toHaveLength(1);
    expect(await confirmedAndFreed(s.id)).toBe(true);
    expect(Number(localStorage.getItem('mqi-direct-upload-off'))).toBeGreaterThan(Date.now());
    // The next photo goes the old way at once (no second refused attempt).
    const t = await makeQueued({ photoBytes: 4000 });
    await flushPendingSubmissions();
    expect(photoRows(t.id)).toHaveLength(1);
  });

  test('an admin asks for a rescue: the phone sends what it has, reports what it lacks, and answers', async () => {
    const real = globalThis.fetch;
    // Answers only: photos find no connection.
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (['files.upload', 'files.directStart'].includes(actionOf(init))) throw new TypeError('Failed to fetch');
      return real(url, init);
    });
    const kept = await makeQueued({ photoBytes: 5000 });
    const lost = await makeQueued({ photoBytes: 4000 });
    await flushPendingSubmissions();
    vi.stubGlobal('fetch', real);
    const keptPhoto = (await db.photos.where('surveyId').equals(kept.id).first())!.id;
    const lostPhoto = (await db.photos.where('surveyId').equals(lost.id).first())!.id;
    // The phone lost track of both queues; one photo's bytes are gone too.
    await db.outbox.clear();
    await db.surveys.update(kept.id, { status: 'synced' });
    await db.photos.delete(lostPhoto);
    await db.photoBytes.delete(lostPhoto);

    const admin = adminSession();
    for (const surveyId of [kept.id, lost.id]) {
      const r = handleRequest(env, JSON.stringify({ action: 'files.rescue', apiVersion: API_VERSION, auth: { session: admin }, payload: { surveyId } }));
      expect(r.ok).toBe(true);
    }
    await db.surveys.update(kept.id, { nextAttemptAt: 0 });
    await flushPendingSubmissions(true);

    expect(fileState(keptPhoto)).toBe('done');
    expect(fileState(lostPhoto)).toBe('missing');
    env.clock.now += 25 * 60 * 60 * 1000;
    const stalled = handleRequest(env, JSON.stringify({ action: 'files.stalled', apiVersion: API_VERSION, auth: { session: admin }, payload: {} }));
    const list = (stalled as { data: { surveys: { surveyId: string; rescue?: { resent?: number; missing?: number; answeredAt?: string } }[] } }).data.surveys;
    expect(list.find((x) => x.surveyId === lost.id)?.rescue).toMatchObject({ resent: 0, missing: 1 });
    expect(list.find((x) => x.surveyId === kept.id)).toBeUndefined(); // all its photos arrived
  });

  test('W122: with no admin asking, the phone rescues by itself when signal comes back: queued again, sent directly, or reported', async () => {
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (['files.upload', 'files.directStart'].includes(actionOf(init))) throw new TypeError('Failed to fetch');
      return real(url, init);
    });
    const kept = await makeQueued({ photoBytes: 5000 });
    const left = await makeQueued({ photoBytes: 4500 });
    const lost = await makeQueued({ photoBytes: 4000 });
    await flushPendingSubmissions();
    vi.stubGlobal('fetch', real);
    const photoOf = async (surveyId: string) => (await db.photos.where('surveyId').equals(surveyId).first())!.id;
    const [keptPhoto, leftPhoto, lostPhoto] = [await photoOf(kept.id), await photoOf(left.id), await photoOf(lost.id)];
    // The queue lost track of all three; one survey left the phone (its photo stayed); one photo is gone.
    await db.outbox.clear();
    await db.surveys.update(kept.id, { status: 'synced', nextAttemptAt: 0 });
    await db.surveys.delete(left.id);
    await db.photos.delete(lostPhoto);
    await db.photoBytes.delete(lostPhoto);

    await flushPendingSubmissions(true); // the online event

    expect(fileState(keptPhoto)).toBe('done');
    expect(fileState(leftPhoto)).toBe('done');
    expect(fileState(lostPhoto)).toBe('missing');
    const admin = adminSession();
    env.clock.now += 25 * 60 * 60 * 1000;
    const stalled = handleRequest(env, JSON.stringify({ action: 'files.stalled', apiVersion: API_VERSION, auth: { session: admin }, payload: {} }));
    const list = (stalled as { data: { surveys: { surveyId: string; rescue?: { resent?: number; missing?: number; answeredAt?: string } }[] } }).data.surveys;
    expect(list.find((x) => x.surveyId === lost.id)?.rescue).toMatchObject({ resent: 0, missing: 1 });
  });
});

describe('W114: an empty answer to a photo call', () => {
  test('is retried like a busy server, never a crash; the photo still goes up', async () => {
    const s = await makeQueued({ photoBytes: 5000 });
    const real = globalThis.fetch;
    let emptied = 0;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (actionOf(init) === 'files.directStart' && emptied === 0) {
        emptied++;
        return new Response(JSON.stringify({ ok: true, serverTime: new Date().toISOString(), rubricVersion: RUBRIC_VERSION, requestId: 'x' }), { status: 200 });
      }
      return real(url, init);
    });
    await flushPendingSubmissions();
    expect(emptied).toBe(1);
    const after = (await db.surveys.get(s.id))!;
    expect(after.status).toBe('uploading'); // waiting to retry, not failed
    expect(await db.outbox.where('surveyId').equals(s.id).count()).toBe(1);
    await db.surveys.update(s.id, { nextAttemptAt: 0 });
    await flushPendingSubmissions(true);
    expect(photoRows(s.id)).toHaveLength(1);
  });
});
