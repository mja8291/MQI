# Offline and sync playbook (hand-off from the MQI App)

How the MQI App works with no signal and gets every answer and photo to the server. The guide
explains each technique and the bug that led to it, so another app can copy what it needs. File
paths point at the MQI code that does it.

**Stack:**
- React PWA built with Vite and `vite-plugin-pwa` (Workbox, `injectManifest`);
- Dexie 4 on IndexedDB for the phone's storage;
- one Google Apps Script endpoint for the server, backed by Sheets and Drive.

The techniques don't depend on Apps Script. Any backend that offers the same few guarantees will
do (section 6).

---

## 1. The rules everything else follows

1. **The phone is the source of truth until the server confirms.** Every keystroke and photo is
   written to IndexedDB first. The network is never in the path of saving.
2. **Every record gets its ID on the phone, and that ID is the idempotency key.** MQI uses a
   UUID v7, made when the survey starts (`uuidv7` in `packages/shared`). Sending the same thing
   twice must be harmless.
3. **Send small pieces, one at a time.**
   - One survey per request, though the server accepts up to 10. A small request gets through a
     weak line far more often, and one survey's trouble never holds back another's.
   - Photos go in 2 MB chunks, or in one PUT straight to storage (section 4).
4. **Parent before children.** A survey's answers go first. Its photos are queued only once the
   server holds the survey.
5. **One stuck item never blocks the rest.** A failure is recorded on that one item; the queue
   moves on.
6. **Free the phone only after the server confirms everything.** Then the bulky data is deleted
   and a small "sent" marker stays (section 2.4).
7. **Automatic, not manual.** Sending, retrying, rescuing and updating all happen by themselves.
   The buttons ("Sync now", "Retry") only speed things up.

---

## 2. Storage on the phone (`apps/web/src/lib/offline/db.ts`)

### 2.1 Tables (Dexie)

| Table | Holds | Notes |
|---|---|---|
| `drafts` | in-progress work, key = record id | autosaved; never leaves the phone |
| `surveys` | finished records waiting for the server | `status`: pending → uploading → synced, or failed; `attempts`, `nextAttemptAt`, `lastError {kind, message, code}` |
| `outbox` | ordered work: `{seq++, kind: 'survey' \| 'photo', surveyId, attachmentId?}` | the sync engine's queue; order = `seq` |
| `photos` | one row per photo: id, surveyId, mimeType, size, `uploadedChunks[]`, `uploaded`, `evicted` | **no bytes in this row** (see 2.3) |
| `photoBytes` | `{id, data: ArrayBuffer}` | written once, only ever deleted |
| `sent` | `{id, syncedAt}` | marker for a record the server confirmed completely |
| `meta` | key/value: sign-in session, cached reference lists | readable by the service worker too |

### 2.2 Submit is one transaction

`queueSurvey` does the following in one Dexie transaction:
- writes the `surveys` row;
- adds the `outbox` entry;
- deletes the draft;
- deletes photos the final record no longer uses.

It first checks `surveys` and `sent`, so a double tap, or a record already on the server, is
never queued twice.

### 2.3 Photos: bytes apart from the row, as an ArrayBuffer

Safari on iPhone repeatedly lost, or refused to rewrite, photos kept as `Blob`s in IndexedDB
(MQI work items W86–W90). The fix:
- keep the bytes as a plain `ArrayBuffer` in their own table (`photoBytes`);
- write them once, when the photo is taken;
- keep progress (`uploadedChunks`, `uploaded`) on a separate, small row, so updating it never
  rewrites the bytes.

**Do this from day one.**

When a Blob read fails, `readPart` in sync.ts tries three readers in turn: `blob.arrayBuffer()`,
then `FileReader`, then `new Response(blob).arrayBuffer()`.

### 2.4 After the server confirms: delete, keep a marker

`forgetSentSurvey` runs when the answers and every photo are confirmed. In one transaction it:
- deletes the record, its outbox entries, photos and draft;
- writes a `sent` marker.

The marker stops a late autosave from bringing the record back as a draft, and stops it from
being queued again. History is then read from the server (`sync.pull`), not from the phone.

### 2.5 Safari losing the database connection

After the app has been in the background (for example, while the camera is open), WebKit can
drop the IndexedDB connection: "Connection to Indexed Database server lost". Every later read
or write then fails. The fix, `withReconnect(op)`:
- the error is recognised by its text: `isConnectionLost`, a regex over the error's name and
  message;
- the database is closed and reopened;
- the operation runs once more.

Every important write (draft, photo, submit) goes through it.

### 2.6 Autosave that can't resurrect or go back in time (`lib/draft.ts`, `saveDraft` in db.ts)

- **Check before writing.** The draft write first checks, inside the same transaction, that the
  record isn't already in `surveys` or `sent`. An autosave that started before Submit can't land
  after it.
- **A memory set of submitted IDs.** An in-memory `submittedSurveyIds` set (`markSubmitting`)
  blocks the close-time save from rewriting a draft that was just submitted.
- **Writer and sequence number.** Each draft carries `writer` (the app session) and `seq` (a
  running count). A save from the same session with a lower `seq` never overwrites a newer one.
  No clock is involved.

### 2.7 Keep the storage

- Call `navigator.storage.persist()` on start and at sign-in. Android Chrome and installed
  iPhone apps grant it, so the browser won't clear the data when space runs low.
- Show free space (`navigator.storage.estimate()`) and warn below 200 MB, critical below 50 MB.
  `readiness.ts` and `photo-limits.ts` do this.
- Photos already sent may have their bytes evicted, oldest first, past a 200 MB budget
  (`enforcePhotoBudget`). **Photos not yet sent are never evicted.**

### 2.8 Make photos small on the phone

- Photos are compressed before saving: resize first, then step the JPEG quality down until the
  photo is under the target (≤ 320 KB, at most 450 KB).
- The work runs in a Web Worker; HEIC is converted.
- Code: `lib/image/`.

Smaller photos make every later step faster.

### 2.9 Installed app vs browser tab

An installed PWA and the same site in a browser tab have **separate storage**.
`runningInstalled()` detects which one is running, so the app can warn users who switch between
them that their work "disappeared".

---

## 3. The sync engine (`apps/web/src/lib/offline/sync.ts`)

### 3.1 One run at a time

`flushPendingSubmissions(force)` can be called from any trigger. It guards itself in two ways:
- an in-memory `flushing` flag;
- a Web Lock: `navigator.locks.request('mqi-sync', {ifAvailable: true})`.

Two tabs, or a tab and the service worker, therefore never work on the queue together. `force`
ignores backoff; it is used for Sync now and when signal comes back.

### 3.2 A run

```
if signed in:
  push due surveys (oldest first, one per call)
  upload due photos (3 workers in parallel; before each photo, push any new survey first)
  pull the server's list of my records (best effort)
  rescue missing photos (section 3.6); if any were re-queued, upload again
evict sent photo bytes past the budget
schedule the next retry; if anything is left, register Background Sync
```

### 3.3 Errors: which ones retry

The API client (`lib/api.ts`) sorts every failure into one of these:

| Code | Meaning | Handling |
|---|---|---|
| `NETWORK` | no answer at all | stop the run; wait for the `online` event (no backoff while `navigator.onLine === false`) |
| `TIMEOUT` | connected, but no usable answer in time (45 s; 90–120 s for heavy actions) **or** an HTTP error page | retry that item with backoff; **carry on with the others** |
| `LOCK_TIMEOUT`, `RATE_LIMITED`, `INTERNAL` | server busy | retry with backoff |
| auth errors | signed out, password expired | no backoff; stop; send when the user signs in |
| `UPGRADE_REQUIRED` | app too old | stop; apply the waiting update (section 5.3) |
| anything else (VALIDATION, FORBIDDEN …) | permanent | mark that item `failed` with the reason; show Retry / Discard; move on |

Two lessons behind the table:
- **One bar of signal can "connect" and never answer.** Treat a slow answer as a timeout, not as
  "offline".
- **An HTML error page is "busy", not "offline".**

An empty answer to a photo call is turned into `INTERNAL`, which is retried, instead of a crash
(`answered()`).

**Backoff:** `min(2^attempts × 5 s, 10 min) ± 20 %` jitter, stored per item in `nextAttemptAt`.
After a failure the engine also sets a timer for the moment the earliest backoff ends
(`scheduleNextRetry`), so the retry doesn't wait for the next trigger.

### 3.4 Photo upload

- **Three at a time.** Each photo's chunks stay in order.
- **Chunked and resumable.**
  - 2 MB chunks, each sent with its SHA-256.
  - Progress (`uploadedChunks`) is saved after every chunk, so nothing is sent twice after an
    interruption.
  - The server answers `CONFLICT` with the chunks it already has; the phone adopts that list and
    carries on from there.
  - The last chunk is always sent once per run, even if marked done. The server answers it from
    its ledger, so a run cut off just after the final chunk still learns the photo is done.
- **Straight to storage (fast path).**
  - The server opens a one-time resumable upload link (`files.directStart`).
  - The phone PUTs the bytes straight to Google Drive, then reports the file id
    (`files.directDone`). The server spends no time on the bytes.
  - If the link can't be used from this browser, the direct route rests for an hour and the
    chunked route is used.
- **A stuck photo blocks only its own survey** for the rest of the run.
- **A photo the phone can't read** is skipped, and the survey's other photos still go.
- **Missing bytes are reported, never hidden.**
  - The engine first asks the server whether the photo is settled (`files.status`): filed
    another way, or written off. If so, the photo leaves the queue.
  - Otherwise the survey is marked failed with a plain reason, and the server is told
    (`files.notOnPhone`). The record is never shown as "synced" without the photo.
- **Diagnostics:** one error-log line per stuck survey per run, with the error and the browser's
  user agent.

### 3.5 Triggers: when sync runs

Set up in `sync-triggers.ts` and `sw.ts`:

| Trigger | Force? |
|---|---|
| App start | no |
| Return to foreground (`visibilitychange`) | no |
| `online` event | **yes** (whatever was waiting on signal goes now) |
| Every 5 min while visible | no |
| 2 s after a save or submit (`scheduleSync`) | no |
| Backoff timer (3.3) | no |
| Service-worker message `SYNC_NOW` | yes |
| Background Sync / Periodic Background Sync (section 5) | yes |
| Sync now button | yes |

### 3.6 Self-healing: the phone rescues its own missing photos

On any run with signal, `rescuePhotos` runs:
- at most every 15 minutes;
- always on app open, Sync now, and when signal comes back.

Steps:
1. Ask the server which of this user's photos it still expects (`files.mine`, grouped by
   survey).
2. For each expected photo:
   - already queued → leave it;
   - on the phone and its survey is still there → re-queue it;
   - on the phone but its survey already left → upload it straight away (3 in parallel);
   - not on the phone → report it (`files.notOnPhone`).
3. Tell the server the outcome per survey (`files.rescueDone`). The admin panel shows it; there
   is no manual "Rescue" button.

This rescue loop is what keeps the totals honest after any bug, crash or interrupted upload.

### 3.7 What the user sees

- A live count of photos and records still waiting, with Dexie `useLiveQuery` (`photos-waiting.ts`).
  It shows on Home, on the Sync screen and before Sign out (which warns if anything is unsent).
- The same count as the app-icon badge (`navigator.setAppBadge`, where supported).
- A Queue screen listing each record with its status, attempts, last error in plain words,
  Retry and Discard.
- A `SYNC_CHANGED_EVENT` window event fires on every change, so screens refresh.

---

## 4. Getting data on the phone before going offline (`readiness.ts`)

As soon as the user is signed in and online, `warmOfflineData` downloads every reference list
needed offline (for MQI, the campus list) into `meta`. It doesn't wait for the screen that uses
the data.

A readiness check shows whether all of this is in place:
- the app files are cached by the service worker;
- the lists are saved on the phone;
- storage is persistent;
- free space.

---

## 5. Service worker and the closed app (`apps/web/src/sw.ts`, `components/PwaBootstrap.tsx`)

### 5.1 App shell

- Workbox precaches the built files and serves them cache-first.
- Navigation falls back to `index.html`.
- **API calls are never cached by the service worker.** The sync engine owns them.

### 5.2 Sending with the app closed (Chrome on Android, and the Play Store build)

- **Background Sync** (`sync`, tag `outbox`): registered whenever something is left to send.
  Chrome wakes the worker as soon as there is a connection, app open or not.
- **Periodic Background Sync** (tag `mqi-periodic`): an installed app is woken about twice a day
  at most. Chrome decides how often.
- **The worker runs the same engine (`flushPendingSubmissions`).** Its handler is
  `backgroundSend` in sw.ts:
  - If any app window exists, the worker only posts `SYNC_NOW` to it and the window sends, so
    the two never work on the queue together.
  - With no window, the worker sends by itself. It reads the session, the queue and the photos
    from IndexedDB.
- **Keep the engine runnable inside a worker:**
  - no `window` or `document` at import time; reach `localStorage` and `window` through a guarded
    `globalThis` (`pageScope`);
  - import everything up front, because a service worker can't load code on demand;
  - keep the sign-in session in IndexedDB (`meta`), not only in `localStorage`, so the worker can
    read it.
- **Retrying:** if work is left and Chrome allows another try, the handler throws, so Chrome
  retries later.
- **iPhone has neither event.** There, sending happens whenever the app is open. Opening it once
  with signal is enough.

### 5.3 Updates that install themselves

- On every open, reconnect and return to the foreground, and every 30 minutes, the app asks for a
  new service worker (`workbox.update()`).
- A waiting version is applied automatically, but only on a screen where a reload can't cut off
  work. In MQI that is anywhere outside a survey, or its Done screen (`safeToUpdate`). There is
  no "Update" button to miss.
- The server rejects a too-old app with `UPGRADE_REQUIRED`. The page then applies the waiting
  worker at once.
- The page reloads only after it asked the worker to take over (`reloadOnControlRef`). The first
  install claiming the page must never reload a form mid-entry.

---

## 6. What the server must guarantee (`apps/gas/src/core/sync.ts`, `files.ts`, `lock.ts`)

1. **Idempotent create by client ID.**
   - `sync.push` with an ID the server already holds returns `ok`, marked duplicate, and writes
     nothing. This also covers a first answer that was lost after the write.
   - A ledger row goes `writing → written`. A retry of a record left in `writing` checks for its
     rows before writing again (exactly once across crashes).
2. **Validate, and recompute anything derived.** MQI recomputes the scores with the same rubric
   version and rejects a mismatch as VALIDATION (permanent). An unknown schema or rubric version
   is rejected too.
3. **A photo register:**
   - every photo the record lists gets a row with state `pending`, written in one batch at
     push time;
   - each chunk is recorded as it arrives, and the state becomes `done` at the end;
   - this register is what makes `files.mine` (expected photos) and the admin's
     "stalled / not on the phone" view possible.
4. **Idempotent, checksummed chunks:**
   - a repeated chunk is answered from the ledger;
   - an out-of-order chunk gets `CONFLICT` with the list the server already has;
   - a SHA-256 mismatch is rejected.
5. **Short locks, and "busy" means retry.**
   - One lock with a 10-second wait.
   - Keep the locked sections small: claim under the lock, and do the slow storage call outside
     it.
   - A lock timeout answers `LOCK_TIMEOUT`, which the phone retries.
6. **Errors as data:** always HTTP 200 with `{ok, data | error{code, message, details}}`. The
   phone decides what to retry by `code`.
7. **Version gate:** every request carries `apiVersion`. The server answers `UPGRADE_REQUIRED`
   when the app is too old.
8. **Apps Script specific:** requests are `POST` with `text/plain` (no CORS preflight) and a
   single URL with `{action, apiVersion, auth, payload}`.

---

## 7. Lessons that cost the most (copy these even if nothing else)

- Store photo bytes as an ArrayBuffer, in their own write-once table, from day one. Blobs in
  IndexedDB on iPhone Safari get lost.
- Wrap IndexedDB calls in a reconnect-and-retry once (Safari drops the connection in the
  background).
- Treat "slow" as different from "offline". Use per-action timeouts long enough for the heaviest
  call, or the phone re-sends while the server is still writing the first copy.
- One record per request, and a failure stays on its own record.
- Never mark a record done until the server holds every part of it. Report missing parts
  instead of hiding them.
- Let the phone compare against the server's list of what's expected, and heal itself.
- Don't rely on the user keeping the screen on:
  - Background Sync covers Android;
  - "open once with signal" covers iPhone;
  - sending direct to storage makes each photo take seconds.
- Ask for persistent storage, show free space, and never evict unsent data.
- Updates install themselves, but never in the middle of a form.

## 8. Tests worth copying

- `apps/web/src/lib/offline/sync.test.ts`: the engine, against `fake-indexeddb` and a mocked
  API. It covers ordering, backoff, one stuck photo, missing bytes, the rescue paths and chunk
  conflicts.
- `apps/web/src/lib/offline/drafts.test.ts`: autosave races with Submit.
- `apps/gas/src/core/server.test.ts`: idempotent push, chunk ledger, direct upload, rescue.

---

# Part B — Sending with the App closed: the full recipe (added 2026-12-12)

Section 5.2 says what happens. This part says how to build it and what breaks it. MQI code:
`apps/web/src/sw.ts`, `lib/offline/sync.ts` (`requestBackgroundSend`, `registerPeriodicSend`,
`pageScope`), `lib/offline/sync-triggers.ts`, `components/PwaBootstrap.tsx`,
`components/home/SendPhotosNow.tsx`, `lib/offline/photos-waiting.ts`.

## B1. What each platform allows

| Phone | App closed | App in background | App open |
|---|---|---|---|
| Android, Chrome or installed PWA / Play Store (TWA) | **Background Sync** wakes the worker as soon as there is signal; **Periodic Background Sync** about every 12 h or more (installed App only, Chrome decides) | same as closed | page triggers |
| iPhone (Safari, home-screen App) | nothing runs | nothing runs | page triggers only |

So: Android is covered by B2–B5. On iPhone the rule is "**open the App once with signal**":
B6 makes that one opening enough.

## B2. Build: a hand-written service worker that bundles the sync engine

- `vite-plugin-pwa` with `strategies: 'injectManifest'`, `srcDir: 'src'`, `filename: 'sw.ts'`,
  `injectRegister: false` (register it yourself, so the CSP can stay `script-src 'self'`).
- `sw.ts` imports the **same** sync engine the page uses (`flushPendingSubmissions`) and the tags.
- **The worker is a classic script:** no `import()` and no `import.meta` anywhere in the chain it
  imports (engine, storage, API client, error reporter). One `import('…')` makes Vite add a loader
  that uses `import.meta`, the worker fails to start, and the App never becomes ready offline.
  Load everything up front.
- **No page-only globals at import time.** Reach `window`, `document` and `localStorage` through a
  guarded `globalThis` object (`pageScope` in sync.ts); events to the page (`dispatchEvent`) only
  when `document` exists. Keep page triggers (`online`, `visibilitychange`, timers) in a separate
  file the worker never imports (`sync-triggers.ts`).
- **Everything the engine reads must be in IndexedDB**: the sign-in session, the queue, the photo
  bytes. `localStorage` is not available in a worker; only small "rest an hour" flags may live there,
  read through `pageScope` with a safe default.
- A separate `tsconfig.sw.json` (lib `webworker`) typechecks the worker.
- **Check a built worker:** run `dist/sw.js` in a Node `vm` sandbox with a fake `self`. It must
  evaluate without error and register the `sync` and `periodicsync` listeners.

## B3. The worker (sw.ts), in full

```ts
self.addEventListener('sync', (e) => { if (e.tag === 'outbox') e.waitUntil(backgroundSend(Boolean(e.lastChance))); });
self.addEventListener('periodicsync', (e) => { if (e.tag === 'mqi-periodic') e.waitUntil(backgroundSend(true)); });

async function backgroundSend(lastChance: boolean) {
  // Any App window (on screen or in the background) sends instead: the two never work on the queue at once.
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (windows.length) { for (const c of windows) c.postMessage({ type: 'SYNC_NOW' }); return; }
  const { remaining } = await flushPendingSubmissions(true);
  // Work left and Chrome allows another try: fail, so Chrome retries later with its own backoff.
  if (remaining > 0 && !lastChance && self.navigator.onLine) throw new Error(`${remaining} still to send`);
}
```

The page answers `SYNC_NOW` by running a forced sync (`sync-triggers.ts`). The engine's Web Lock
(`navigator.locks`, `ifAvailable`) is the second guard against two runs.

## B4. When the page asks for a wake-up

- `requestBackgroundSend()` → `registration.sync.register('outbox')`. Called:
  - 2 s after every save or submit (`scheduleSync`);
  - at the end of every sync run that left work behind.

  Registering the same tag again is harmless, and it does nothing where Background Sync doesn't
  exist (iPhone).
- `registerPeriodicSend()` on App start: asks `permissions.query({name: 'periodic-background-sync'})`
  and registers `mqi-periodic` with `minInterval` 1 h only when the browser grants it (installed App).
  Chrome then wakes it about every 12 h at most; less often for an App used less.

## B5. Make the background run complete

- One item per request and small photos (≤ 320 KB, compressed on the phone) keep each wake-up short.
  Chrome gives a sync event a few minutes.
- Photos go **straight to storage** (one PUT to a one-time resumable upload link the server opened),
  so the server's time limit is not spent on bytes.
- The server records progress (MQI: Files register; BOQ: its `writing → uploaded → attached`
  ledger). A wake-up cut off halfway is finished by the next one without sending anything twice.

## B6. iPhone and "keep the screen on": make one opening enough

- **On opening, and whenever the App comes back to the foreground:** sync at once, forced. This
  includes the rescue check (3.6).
- **What the user sees** (`photos-waiting.ts`):
  - a live count, "N photos still on this phone", on Home and on the Sync screen;
  - the same count before Sign out, which warns if anything is unsent;
  - the number on the App icon (`navigator.setAppBadge`; iPhone home-screen App with
    notifications allowed, and computers).
- **"Send now" screen** (`SendPhotosNow.tsx`), optional and only to speed things up:
  - holds a Screen Wake Lock (`navigator.wakeLock.request('screen')`), asked again on
    `visibilitychange`;
  - sends again and again until nothing is left;
  - shows "N still to send", "No connection", "Sending is slow" or "All sent".

  Leaving the screen stops nothing that was already sent.
- Tell users plainly: **they don't need to keep the screen on.** Android sends by itself. iPhone
  sends whenever the App is opened with signal.

## B7. Testing it

- Chrome DevTools → Application → Service Workers → **Sync**: enter `outbox` to fire a sync event
  by hand. Use **Periodic Sync** with `mqi-periodic` the same way.
- Close every App tab first, to test the worker sending by itself. Leave one open to test the
  `SYNC_NOW` path.
- Unit-test the engine against `fake-indexeddb` with no `window`, so it runs the way the worker
  runs it.

---

# Part C — Loading: how MQI gets data on screen fast, online or not (added 2026-12-12)

## C1. The App itself

- The whole App shell is precached by the service worker and served cache-first. It opens with no
  signal.
- **Updates install themselves** (5.3): checked on open, on return to the foreground, on
  reconnecting and every 30 minutes. A waiting version is applied only where a reload can't cut off
  work (outside a form). `UPGRADE_REQUIRED` from the server applies it at once.

## C2. Reference data: downloaded before it is needed

- Right after sign-in, while online, `warmOfflineData()` downloads every list needed in the field
  (MQI: the campus list) into IndexedDB `meta`. It doesn't wait for the screen that uses it.
- Screens read the saved copy first, then refresh from the server in the background and save the
  new copy (`Find school`: `getCachedSchools()` → `schools.list` → `cacheSchools`).
- A **readiness line** on Home: "✓ Ready to work offline", when the App files are cached and the
  lists are saved. A **readiness check** shows persistent storage and free space.

## C3. Screens with server data: saved copy first, then fresh

The dashboard pattern (`pages/dashboard/page.tsx`):
1. Show the last copy saved on the phone at once (`getMeta('dashboard')`).
2. Ask the server; when the answer comes, show it and save it.
3. If the server can't be reached, keep the saved copy and say so in one line: "Showing the copy
   saved on this phone (date). The latest figures could not be loaded."

Lists the user changes (e.g. after a ruling or an approval) reload with the same call. The server
drops its cached copy on every write, so the change shows at once.

## C4. The server: answer from a cache, read only what is needed

- **Cache heavy answers** (MQI: dashboard 5 min, campus list 30 min) in the script cache. Split
  values larger than 100 KB into shards (`putSharded` / `getSharded`). **Drop the cached copy
  whenever the data changes** (`forgetDashboard` after a survey or ruling is written), so nobody
  waits 5 minutes to see their own change.
- **Read only the columns a screen needs**, neighbouring columns in one block read (`columnRows`:
  about 25 columns in a few reads, not one each).
- **One row per item, not the whole table.** MQI's photo upload used to read the whole 7,500-row
  register under the lock. Now it looks up one row, and the lock covers only the claim.
- **Big answers do the heavy work on the server once** and send the finished summary (`export.summary`).

## C5. Files with many photos (reports, galleries)

- Fetch photos **in batches**: ten per request, three requests at a time (`files.getMany`; Drive
  asked in parallel with `UrlFetchApp.fetchAll`).
- Fetch **previews**, not originals: about 1000 px from Drive's thumbnail link, then shrunk to
  900 px on the phone. The original is used only when Drive has no preview yet.
- Fall back one photo at a time for any photo the batch couldn't give, or when the server is older.
- Galleries load thumbnails **only when they scroll into view**, cached on the server for 6 h.

## C6. Show the work

- A small turning logo in the top corner while anything talks to the server or builds a file
  (`lib/busy.ts`, `track()`).
- **A progress bar per file being made**, under the Online tag (`lib/export/jobs.ts`,
  `components/DownloadProgress.tsx`):
  - each bar names the file and the step ("Fetching photos 34 of 120");
  - **one job per button:** a repeated tap while the file is being made is ignored;
  - other buttons start their own jobs, side by side;
  - a finished bar says "Ready" and goes; a failed one says so.
- A **network tag** (Online / Offline) in the corner of every screen.

---

# Part D — The BOQ App: what is already done, and what is left (as of 2026-12-12)

From the BOQ session's report on 2026-12-04 (commit `9837ac5`).

**Done:**
- §2.3: photo bytes in their own table;
- §2.5: database reconnect;
- §2.7: persistent storage and free space;
- §3.1: Web Lock;
- §3.3: error kinds with backoff;
- §3.5: triggers and the retry timer;
- §5.2 and Part B2–B4: Background Sync and Periodic Sync, with the same engine in the worker and
  `SYNC_NOW` sent to an open window;
- §5.3: updates that install themselves;
- §6.1: the server ledger.

**Skipped on purpose:** chunked uploads (BOQ photos are about 150 KB, sent in one request).

**Left to adopt, in order of value:**
1. **Self-healing rescue (3.6):** the phone compares against the server's list of what it still
   expects, and re-sends or reports. In MQI this is what recovered photos stuck by bugs and
   interrupted uploads.
2. **"Waiting" count and warnings (B6):** a count on Home and the Sync screen, the warning before
   Sign out, and the number on the App icon.
3. **Saved copy first, then fresh (C3), with the "showing the saved copy" line**, for every list
   screen (BOQ lists by role and status). This also covers "I can't see it": the line says when the
   list is old.
4. **Reference data warmed at sign-in, and the readiness line (C2).**
5. **Server: cache and column reads (C4)**, dropping the cache on every write so a submitted BOQ
   shows at once in the next role's list.
6. **Progress bars and one job per button (C6)** for BOQ PDF/Excel exports.
7. **"Send now" keep-awake screen (B6)**, optional.
