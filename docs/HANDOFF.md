# MQI v2 — Handoff for a new Claude session

Written 2026-11-11 after **W66**; updated 2026-11-14 after **W72**, 2026-11-17 after **W76**, 2026-11-21 after **W84**, 2026-11-23 after **W90**, 2026-11-29 after **W110** again 2026-11-29 after **W112**, and 2026-12-05 after **W124** (last commit `c0cb694`; all on `main`).
Read this first, then `README.md`, then the newest rows of `docs/parity-notes.md` (one row per work item W1–W124; it is the project's change log and decision record). The R&M Budget site (W78, reworked W91–W103 and W116–W120) has its own note: `docs/rm-budget.md` (written at W78; the W91–W103 and W116–W120 changes are in `parity-notes.md` and in §3 below).

---

## 1. What the project is

**TCF MQI v2**: an offline-first **Maintenance Quality Index** survey app for The Citizens Foundation (TCF) school campuses in Pakistan.

- An engineer or surveyor visits a campus. They walk floor by floor and record **locations** (each classroom, toilet, lab, room, corridor, facade, external development, roof, guardroom, canteen, UGWT). At each location they rate **item groups** from a rubric (Good / Ok / Poor / Very Poor / N/A, or OK / Unsafe for safety items) and attach photos.
- The app scores the campus: Functionality 45%, Safety 25%, Aesthetics 30%. It writes one sheet row per location to Google Sheets, uploads photos to Google Drive, and shows a network **dashboard**.
- The app also produces **downloads** of a survey: the campus report as PDF (W66, extended W68–W71) and as Excel (W67), and a short **minor items report for the Principal** (W70).
- It replaced v1 (`mja8291/tcf`, Next.js on Vercel). v2 keeps v1's sheet layout so existing analysis keeps working.

**Live**

| | Web | API (Apps Script deployment ID, same URL every deploy) | Current version |
|---|---|---|---|
| Production | https://tcfmqi.web.app | `AKfycbzTivMQLta6b4lNEjuiFFanlNN6f6A5RxYEhnN2rATS_Ey4ZivBgVfZ-c_3dzOUZYa3` | API @49 (rubric 2026-11-18) |
| Staging | https://tcfmqi-staging.web.app | `AKfycbwsqkM66cHVFVslpJfrRCpUP9GxCoDfRtq2dI1IOh_LFtncjHkwIrerl4ieNwLnIYGHhg` | API @49 (rubric 2026-11-18) |
| R&M Budget (W78) | https://tcfmqi-budget.web.app (staging https://tcfmqi-budget-staging.web.app) | same API as above | Cost Managers and Admins only (Reviewers see "under construction", W91; Verifiers have no access); no service worker |
| **Minor Defects Highlighted** (W107–W110) | https://tcfmqi.web.app/minor-defects | same API (`public.minorDefects`, `public.photo`) | **Open to anyone with the address, no sign-in** (the user chose a fully open page); for Operations staff |

- Android: a Trusted Web Activity `app.web.mqi_app_tcf.pk` (v1's Play Store listing reused; see `android/README.md` and `apps/web/env/.env.production`). **Signing is done by the user, never by Claude.**
- Repo: https://github.com/mja8291/MQI. It is **public**, so never commit personal data (names, emails, phone numbers) or secrets.

**Data (owned by `tcfengineeringdepartment@gmail.com`)**

| Spreadsheet | ID | Tabs that matter |
|---|---|---|
| **MQI Spreadsheet** (responses) | `1uLCnBNCUmy2skm6MS3uuxYhkRFc-Ad7eBwCSKvuT42o` | `MQI Assessment Rubrics` (source of truth for the rubric), `MQI Survey Responses` (one row per location, 141 columns), `MQI Survey Attachments` (photos), `Campus Survey Plan` (1531 campuses, drives the dashboard, W63), `R&M Plan 2026-27` (265 campuses, BOQ reminder, W64), `Removed trial responses` / `Removed trial attachments` (archive of the 15 deleted trial surveys) |
| **MQI v2 System** | `1--5O3CpOI4DXROURC6vyj6l-a6qrmcHgtEXmQ6Y5j1M` | accounts, ledgers, files |
| Schools list (v1, read only) | `1hfapS-fBBWB3kvOAzbYGau5V6aLazN129bxyblBaT-Q` | `Schools_Standardized` |
| Last Maintenance job sheet (engineering team, read only, W81) | `1EVrG7jv-J2U62yFceb-mc0IV_diZQxD5Y1Cg-t9WIqY` | first tab; the server reads 6 columns (Campus ID, Fiscal Year, Job Category, Status, Contractor, Assigned Engineer) |
| R&M Budget (W78) | created by the server on first budget use (property `BUDGET_SPREADSHEET_ID`) | Cycles, Scenarios, Campus Master, Imports, Region Zones |

Also in the MQI Spreadsheet: `SMS 2026` (campus master for the budget import, W78), `App Campus List Additions` (W73; row "Add 10-S AES Lal Pir Campus (Secondary)" added W80) and `HOCO Safety Rulings` (W123; created by the server with the first ruling; one row per decision, the latest per Campus ID is in force, "withdrawn" removes it).

**The user**: works in TCF's Engineering Department; an engineer, not a software developer. Write to them in plain words, keep answers short, and give clear yes/no decisions. They send requests as numbered lists, often with spreadsheets (`.xlsx`) or briefs (`.md`) from `D:\Working_Data\Downloads\`.

---

## 2. Architecture

```
packages/shared   everything both sides must agree on: rubric, scoring, Zod schemas, sheet row mapping,
                  read models (dashboard, survey lookup), campus plan, the report model (W66), API contract
apps/gas          the API: one Google Apps Script web app, TypeScript bundled by esbuild, deployed with clasp.
                  src/core/* (router, auth, sync, reads, responses, files, setup), src/adapters/{gas,memory}.ts,
                  src/dev/server.ts (the same server code on an in-memory Sheets/Drive fake, for dev and e2e)
apps/web          React 19 + Vite + React Router PWA, Tailwind v4, Dexie (IndexedDB), Workbox service worker,
                  Firebase Hosting. src/pages/*, src/lib/{offline,auth,export,image}, src/sw.ts, e2e/ (Playwright)
tools/fixtures    golden v1 parity fixtures and the v1 ⇄ v2 parity suite
android           TWA wrapper instructions
reference/        read-only clone of v1 at 0a4a75c (gitignored; CI clones it)
docs/             parity-notes.md (decision log per W item), migration/cutover/pilot/setup docs, this file
```

**Key decisions (and why)**

- **Offline first.** Surveyors work in campuses with poor signal. Drafts and photos live in IndexedDB (`apps/web/src/lib/offline/db.ts`). A sync queue sends the survey, then photos in resumable chunks. Nothing is lost if the app is closed.
- **One shared package.** Scoring, rubric and row mapping run identically on the phone, the server and the exports, so the numbers can never disagree.
- **Google Sheets as the database.** This kept v1's layout and lets the engineering team analyse data directly in Sheets. The API runs as the department account, so users never need Google access themselves.
- **Rubric versioning.** Each survey row stores `Rubric Version`. Frozen snapshots exist for every version (`packages/shared/src/rubric/items-*.ts`), and `rubricGroupsFor(version)` picks one. The current version is **`2026-11-13`** (`rubric/items.ts`, `RUBRIC_VERSION` in `rubric/rubric-version.ts`). History since W66: 2026-11-11 (W68: "*" items as in the sheet; roof access staircase/ladder/none), 2026-11-13 (W70: ladder 100%; basins/drains by room name). The last two snapshots (`items-v20261107.ts`, `items-v20261111.ts`) were generated as JSON from `items.ts` before each change (script idea: import RUBRIC_GROUPS with tsx and write it out).
  - **To bump the rubric:** freeze the current list, edit `items.ts`, bump `RUBRIC_VERSION`, add the version to `versions.ts`, then deploy the **server first** (clasp), then the web app. Old phones keep submitting under their old version and the server accepts them.
  - **Exception (W66, user's decision 2026-11-10):** the PDF report always re-scores with the **current** rubric. The user said: "As far as weightages are concerned you should follow update rubrics."
  - The Excel export and stored sheet scores still use the version the survey was submitted under.
- **Scoring rules** (`packages/shared/src/scoring.ts`):
  - Rating values: Good 100, Ok 75, Poor 50, Very Poor 25. N/A is excluded, and the remaining weights re-normalise.
  - An answer option can carry its own `score` (W68, `groupConditionScore`): **Access to roof area /tanks** at the Roof location offers Proper staircase (Good, 100) / Ladder (stored as Poor, **100** since W70; 50 under 2026-11-11) / None (stored as Very Poor, **0**) / N/A. Reports draw such answers by their score (`shownCondition`: Ladder is drawn as Good). The Review page's roof-access question is filled in from the Roof location's answer (W68).
  - **Major vs Minor** (`principalMaintained`): Minor = exactly the rubric sheet's "*" groups (W68): Access to roof area, Overflow Disposal, Distribution Board, all Functionality groups except Sewerage System and Internal Flooring, and Signage. Major/Minor scores are stored per survey (`Major Score`/`Minor Score`); the dashboard shows the stored ones (surveys before W68 were split with the old list), reports re-score.
  - Two-answer items (OK/Unsafe, Roof Access Available/Not Available, YES/NO) score 100 / 25 (`rubric/condition-overrides.ts`). The user confirmed YES 100%, NO 25%.
  - Combining locations: **Safety groups take the worst rating across locations; Functionality and Aesthetics take the average.**
  - Overall = weighted average over all groups with weight = category weight × group weight (equivalent to 0.45F + 0.25S + 0.30A when nothing is N/A).
  - Bands: Poor < 50, Average 50–67, Good 67–84, Excellent ≥ 84.
- **Derived items (W56).** "Slab + Screeding/Waterproofing thickness assessment" (Safety 10) and "Proper Overflow Disposal System" (Safety 4) are not picked at a location. They are computed from the drilling card and the Review page (`rubric/derived.ts`, `withDerivedScores`) and written onto Roof locations. The server re-checks them.
- **Location types.**
  - **Items can depend on the location's name** (W70, `onlyAtNames`, `groupAppliesAt`): Wash Basin/Taps and Sewerage System only at labs named Wet Lab or Bio/Chemistry Lab (not Dry Lab, DLP, Physics Lab) and at the Other Room named Pantry. `rubricGroupsForLocation(type, name)`; renaming a scored location drops ratings its new name doesn't have (W72). `ADDED_LATER` excuses a Pantry without them from phones not yet updated.
  - Guardroom has Toilet's items plus Distribution Board (W59).
  - Canteen has Other Room's items minus Green board (W58).
  - UGWT has Other Room's Safety items plus External Plumbing and Plaster (W58).
  - The legacy W56 type "Canteen & UGWT" is still accepted.
  - `ADDED_LATER` lets the server accept older phones without new items.
  - Guardroom, Canteen and UGWT are shared across an e-compound and pre-fill from a sibling campus (W60).
- **Campus list (W73).** The App's list is v1's school list (read only) **plus** the MQI Spreadsheet tab **"App Campus List Additions"** (`packages/shared/src/campus-additions.ts`, server cache key `schools.v5`, refreshed within 30 minutes). Rows: **Rename** (Campus ID + real name; the old name still finds it), **Other name** (extra search names, ";"-separated), **Add** (Campus ID, Name, Region, Area, E Compound No, School IDs, e.g. from the E-Compound sheet). Find school also searches other names, the e-compound number and the Campus ID ("Also known as …"). The staging server reads its own copy of the spreadsheet, which doesn't have this tab. Filled 2026-11-16 from the user's R&M structural survey list: 1 rename (Campus ID 1413 "Sherazi TBD Campus" → Syed Mohammad Hussain Memorial Campus), 45 other names, 5 campuses added (Altaf Agha Campus - II; GGPS Ali Garh, Hoti Khel, Khat Khali, Wattar).
- **Critically / Partially Unsafe (W74, `packages/shared/src/safety-levels.ts`).** Ceiling Unsafe asks Cracks and/or Seepage (same picker as Wall/Column's parts). Critically Unsafe = Concrete/Plaster Soundness Unsafe, Ceiling cracks, or Column Unsafe; any other Unsafe answer is Partially Unsafe; Wall alone still leaves a campus Safe (W56); a ceiling Unsafe from before W74 (no detail) counts as critical. Labels only: scores unchanged, no rubric version change. Shown on dashboard badges, the Safety result card (counts), and the report/Excel safety banner.
- **Accounts (W75).** Admins create accounts (`admin.users.create`: active at once, one-time password shown once, forced change at first sign-in) and delete them for good (`admin.users.delete`: removes the USERS and CREDENTIALS rows via `Table.remove`/`TablePort.removeRow`; not yourself or the only admin; submitted surveys stay). Manage users has folding sections (requests open, Access removed folded), search, and per-user actions on tap; Home's Manage users button shows the pending-request count.
- **Dashboard (W63/W65, W67–W71).** Rows: score over Safe/Unsafe, then three boxes **XLS / PDF / MIN** (W67, W70); Major/Minor per campus (always on wide screens, on tap on phones) and their averages (W68); a search box over the campus list (W71). The plan tab and the R&M Plan list **School IDs**; the app's campus list is keyed by **Campus ID**, so since W68 each campus carries its units' `schoolIds` and matching uses those (cache key `schools.v4`). "Not in App list" is 16 (it showed 53), and the R&M reminder covers all 265 campuses (it covered 186). Driven by the `Campus Survey Plan` tab. It shows one hierarchy: Total → Exempted (PSSP/PSRP + last 5 yr) | Assessed (Safe/Unsafe, with/without App) | Pending. Checks confirm the parts add up, and a region filter applies to everything. "Checking/Training" surveys (W62 `Survey Purpose` column) are left off the dashboard. The server caches the dashboard; `forgetDashboard` clears it after each write.
- **R&M Plan reminder (W64).** Campuses marked "Planned in this year" in the `R&M Plan 2026-27` tab show a "prepare the BOQ" reminder on Find school, Review and Done. The server's schools cache key became `schools.v3` (now `schools.v4`, W68) (`apps/gas/src/core/reads.ts`); bump it whenever the school list's shape changes.
- **Startup (W61).** Android users got stuck on the logo. The fix:
  - `public/boot.js` and `boot.css` show a startup screen with Try again / Repair.
  - `firebase.json` sends no-cache on `/` and routes, and doesn't rewrite missing `/assets/**` to HTML.
  - `vite:preloadError` reloads once.
- **Drilling check (W70).** With drilling YES, the drilled-hole photo ("Slab thickness recorded (mm)") is required: the Roof location can't be saved and Submit stays off until it is attached (`drillingPhotoMissing`). The Review page lists what is missing under a greyed-out Submit (W72).
- **Photos and storage (W67, W69).** Photos ≤ 450 KB each. Notices (`lib/photo-limits.ts`): amber past 60 photos per survey, red past 100; a hint from the 4th photo on one item; amber below 200 MB free for the app, red below 50 MB. Nothing is blocked. "Save all photos to phone" remembers saved photos and skips them (Chrome on Android asks "Download file again?" per duplicate file: a 153-photo survey once queued 153 pop-ups); asks first above 20.
- **Working sign (W70).** `lib/busy.ts` counts every API call (`rawCall`) and report download; the corner Online/Offline tag (W67, `components/NetworkTag.tsx`) then shows a turning TCF logo (`components/ui/WorkingLogo.tsx`), as does the Sign in button.
- **PDF campus report (W66).**
  - Model: `packages/shared/src/report/model.ts` (`buildReportModel`, `reportSourceFromFound`). Rules and colours: `report/config.ts` (thresholds 260 mm, 110 mm, 3 mm, `UNSAFE_SOLID_EXCEPTIONS`).
  - Renderer: `apps/web/src/lib/export/report-pdf.ts` (pdf-lib, A4 landscape, vector charts, Helvetica). Browser side: `apps/web/src/lib/export/report.ts` (photo loading and shrinking).
  - Page order now (W68–W71): 1 summary (safety alerts first, gauge, category cards **Safety first**, no survey ID anywhere — footers show campus · date); 2 points lost; 3 **Major and minor items** (score cards, minor shortcomings count, chart); 4 **Minor items by location** (Poor/Very Poor highlighted; includes a "Roof · upkeep" row from the Review page's roof clean / rain spouts answers, W71); 5–6 matrices; 7 structural panel; 8 **Drilling check** (per hole: total slab + screed vs 260 mm and screed vs 110 mm, standard vs actual cross-sections to scale); 9 **Questionnaire and scoring** (the pre-App "ACM individual form" table); photos grouped **Safety → Minor → Major → Site checks**, worst first; methodology and data quality. The item-profile line graph was removed (W70).
  - Photos load 4 at a time with one retry each (W67, W71); photos that can't be loaded get a red notice page, and the reasons go to the ErrorLog tab (`reportPhotoLoader`); a survey with no photos on the server says so.
  - **Excel** (W67, `report-xlsx.ts`): Summary, Score by group, Major and minor, Matrix by item, Matrix by location, Structural, Questionnaire, Photos, Notes, then v1's formula sheet last (unchanged, v1 parity).
  - **Minor items report for the Principal** (W70, `renderMinorReportPdf`): minor items rated Poor/Very Poor by location (plus roof upkeep), and their photos only. "MIN" box on dashboard rows, button on the Done screen.
  - The offline draft download (`draft-export.ts`) builds the same report from the phone.
  - `surveys.get` now returns the current rubric's columns and the unsafe parts per location.
- **Suggested structural type (W104).** Options now include **LGS (Light Gauge Structure)**, **LGS (Light Gauge Structure) + RCC (Hybrid)** and **Other (Mention)**; Other opens a box and is stored as `Other: <words>` (`BUILDING_STRUCTURE_OPTIONS`, `BUILDING_STRUCTURE_OTHER_PREFIX` in `rubric/content.ts`; schema in `survey.ts`; Review page). No rubric version change.
- **Minor Defects Highlighted page (W107, redesigned W109, W110)** — `apps/web/src/pages/minor-defects/` (`page.tsx`, `CampusRow.tsx`, `Viewer.tsx`, `photos.ts`), shared `packages/shared/src/minor-defects.ts`.
  - **Public:** `/minor-defects` is in `PUBLIC_PATHS` (`lib/auth/client.tsx`); the server actions `public.minorDefects` and `public.photo` are in `PUBLIC_ACTIONS`. No staff names are sent. `public.photo` serves **only** photos the list shows (minor-item defect photos and roof upkeep), throttled to 600 a minute.
  - **Data:** each campus's latest actual survey (training left out), built with the PDF report's rules (`buildReportModel`): minor (*) items rated Poor/Very Poor, plus the roof upkeep answers renamed **Rain spouts unclear (blocked)** and **Roof unclean (dirt/vegetation)** (place Roof, rated Poor) which come **first**; photos ordered rain spouts → roof → minor Safety items (`safety` flag) → Very Poor → Poor. Location (town, city) from the campus list. Server cache key **`public.minor.v3`**, 10 minutes; the first build reads the whole responses tab (about 20 s).
  - **Page:** title "Minor Defects Highlighted", subtitle "Minor Items highlighted in the MQI Drive to be maintained at School level." (the user's words; no totals cards). Three columns per campus: campus and location (area); defects **by item** with Very Poor/Poor counts (no places); photo thumbnails with captions (5, the 5th carrying "+N more photos"). Filters Region, Area, Defect item, search, sort, all kept in the address (Copy link); CSV of the view. Rows render 20 at a time.
  - **Light:** thumbnails are Drive's own previews at 480 px (`drive.thumbnail` → Drive API `thumbnailLink`, `=s480`, about 36 KB against 171 KB; kept 6 h under `pthumb:<id>`; falls back to the photo), loaded as they come into view, 4 at a time. The viewer loads the full photo, ← → through a campus's photos, Download "Campus - Place - Item (n).jpg", right-click → Save image.
- **Photo upload load (W108).** Each upload used to take the server lock 3–4 times, so all phones' photos went through one at a time (about a dozen a minute; 136 "Photo upload stuck … TIMEOUT" ErrorLog lines). Now only the **claim** takes the lock; every later write is that photo's own Files row (rows are only appended), and a folder already made is found from the cache without the lock (`drive.cachedFolder`). The phone waits 90 s per chunk (`SLOW_ACTIONS` in `lib/api.ts`).
- **Photos no longer on the phone (W108).** When a phone's queue is empty (at most every 6 h, `reconcilePhotos` in `offline/sync.ts`) it asks `files.mine` for its photos the server still expects: one it still has goes back in its queue; one it doesn't is reported with `files.notOnPhone` → Files state **`missing`** (also reported when found gone during upload). Manage users → Photos waiting shows them in red as "no longer on the phone and can't be sent (file from a draft report or mark lost)"; `files.status` answers `missing` and the phone treats it as settled. The panel has a **Surveyor** filter for a private screenshot (W106).
- **Photo sync since W111–W112 (the user's "only pain point").** How a photo travels now:
  1. Taken: shrunk on the phone to about **280 KB (max 320 KB)**, 1600 px (W111 A4; was 400/450 KB). Stored in `photoBytes`.
  2. Answers first (`sync.push`, one survey per call), then photos, three at a time.
  3. **Straight to Google Drive (W111 B6):** `files.directStart` claims the photo and opens a one-time Drive resumable-upload link **with the App's Origin** (only `https://tcfmqi(-staging).web.app` or localhost); the phone PUTs the bytes to Google; `files.directDone` checks the Drive file's size and records it exactly as `files.upload` would (Files row, attachments-tab row, done). Proven on staging: a browser PUT to a link opened with the App's Origin is accepted; without the Origin it is refused. Hosting CSP `connect-src` includes `https://www.googleapis.com` (firebase.json, both sites). Any trouble (an old page still on the old CSP, a proxy, a Drive error) falls back to `files.upload` and the direct route rests an hour (`mqi-direct-upload-off`, logged once to ErrorLog).
  4. **With the App closed (W112, Chrome on Android incl. the Play app):** whenever work is left the page registers Background Sync tag `outbox`; Chrome wakes the service worker when there is a connection and **the worker runs the same sync engine itself** (sw.ts → `flushPendingSubmissions`) **only when no MQI window exists**; if any MQI window exists (on screen or in the background) it is told to send instead, so page and worker never work on the queue at once. Work still left and Chrome allows another try → the event fails so Chrome retries. **Periodic Background Sync** `mqi-periodic` (installed App): minInterval asked 1 h; Chrome wakes a site App at most about every 12 h. Not on iPhone.
  5. Seen by the surveyor (W111 A1/A2): "N photos are still on this phone, not yet sent" on Home and Sync Pending (counts photos of surveys whose answers haven't gone too), in the Sign-out warning, and the number on the app icon where allowed (`navigator.setAppBadge`: iPhone home-screen app with notifications, computers; not Android). **Send photos now** screen: keeps the phone awake (Screen Wake Lock), sends until nothing is left, shows "N still to send" / "No connection" / "Sending is slow" / "All photos sent".
  6. **Automatic rescue (W122):** on every sync with signal (always on opening the App, when signal comes back and on Sync now; otherwise at most every 15 minutes) the phone asks `files.mine` which of its photos the server still expects and, per photo: queued → left; on the phone with its survey → queued again; on the phone but its survey has left → sent straight away, three at a time; not on the phone → `files.notOnPhone`. Its answer per survey goes to the admin panel (`files.rescueDone`) when something was found. **The admin Rescue button is gone**; the panel shows "Automatic rescue, phone answered …". Code: `rescuePhotos` in `lib/offline/sync.ts`. Before W122 (kept for older Apps): Manage users → Photos waiting more than a day (W90/W106/W108) had **Rescue photos** per survey (W111): `files.rescue` stores the request (Script Property `rescue:<ownerId>`), `sync.pull` returns it to that phone (`rescue`), the phone resends every expected photo it still has (also ones it thought were sent; sent at once if the survey itself left the phone) and reports the rest; its answer ("N sent again · M not on the phone") comes back with `files.rescueDone` (Script Property `rescueStatus:<surveyId>`) and shows in the panel. Answered at the next background wake too.
  7. **Daily reminder email (W111 A3):** `dailyPhotoReminder` (Apps Script time trigger, 9–10 am Pakistan time) emails each surveyor whose photos have waited over a day (their surveys, the three steps) and `ADMIN_EMAIL` a summary (`apps/gas/src/core/reminders.ts`). **Not active until the owner runs `installDailyReminder` once in each Apps Script project** (see §3 next steps). Manifest scopes added: `script.send_mail`, `script.scriptapp`.
  - **Still not possible:** sending from an **iPhone** with the App closed (no Background Sync in Safari). A phone notification ("tap to send") would need Firebase Cloud Messaging (about 2–3 days; offered, not ordered). A native Android app (Capacitor) is no longer needed after W112.

---

## 3. Status

**Done and deployed (prod API @49, staging @49, both web apps; budget sites since W78, last W120):** W1–W124. Highlights from the latest sessions:

| Item | What |
|---|---|
| W55 | Soffit risk factor; mm/inch drilling depths; N/mm² on the Schmidt Hammer; at least one level besides External and Roof |
| W56 | Rubric sheet 2026-11-07 (weights, 2 derived Safety groups); Guardroom/Canteen & UGWT; dashboard Unsafe flag |
| W57 | Dashboard reads production in 5 reads instead of 25 |
| W58–W60 | Canteen/UGWT items; Distribution Board at Guardroom; sibling pre-fill |
| W61 | Android stuck-on-logo fix |
| W62 | Survey Purpose (actual assessment vs checking/training); 15 trial surveys archived and removed |
| W63–W65 | Dashboard from the campus survey plan, then a full redesign |
| W64 | R&M Plan 2026-27 BOQ reminder |
| W66 | PDF campus report redesign, plus the by-location matrix |
| W67 | Online/Offline tag; low-storage and too-many-photos notices; Excel as a campus report; PDF photos 4 at a time; dashboard row XLS/PDF boxes |
| W68 | Rubric 2026-11-11: sheet "*" items, roof access staircase/ladder/none; Major/Minor pages, minor items by location and the pre-App questionnaire table in PDF and Excel; dashboard Major/Minor; School ID matching; photos grouped Safety/Minor/Major |
| W69 | "Save all photos" skips photos already saved (153 "Download again?" pop-ups) |
| W70 | Working sign; rubric 2026-11-13 (ladder 100%, basins/drains by room); drilled-hole photo required; no line graph, no survey ID, Safety first; drilling standard vs actual page; minor items report for the Principal |
| W71 | Report photos retried, missing photos noticed and logged; roof upkeep with the minor items in both reports; dashboard search |
| W72 | Pre-training audit: Review page says why Submit is off; renaming drops ratings the new name doesn't have |
| W73 | Campus list completed from the "App Campus List Additions" tab (renames, other names, added campuses); Find school searches other names, e-compound and Campus ID; one survey moved to its real campus |
| W74 | Ceiling Unsafe asks cracks/seepage; Critically vs Partially Unsafe on the dashboard and in reports |
| W75 | Manage users: create and delete accounts, folding sections, search; request count on Home |
| W76 | Photo reads look up one row (report photos stopped timing out); audit of W73–W75 |
| W77 | Rubric 2026-11-18: LED/TV/UPS only at the DLP lab, Art Room, Art Room/Library and Library (2026-11-13 frozen) |
| W78 | **R&M Budget site** (separate site, role Cost Manager): SMS 2026 import, cycles (FY Jul–Jun), scenarios (clone, compare), categories by precedence with e-compound siblings, caps/TBD/waitlist, assumption register, budget book in Excel (live formulas), PPT, PDF. See `docs/rm-budget.md` |
| W79 | Find school matches words in any order, best matches first |
| W80 | Data fix: three surveys moved to their real campuses; new campus 10-S AES Lal Pir Campus (Secondary) |
| W81 | Report photo captions centred and measured (no overlap); campus details on page 1 (location, cluster, e-compound, siblings, donor, build year, programme, school type) and **last maintenance** from the engineering job sheet (an Emergency also shows the last Regular/Special job); sent per campus (`campus.details`), not kept on phones |
| W82 | Audit of simultaneous requests: lock release commits sheet writes (`SpreadsheetApp.flush`; one survey had been written twice, removed), photo folders and budget actions under the lock |
| W83 | **Photo sync fix:** 774 photos of 14 surveys were stuck; each upload read the whole Files register (7,500 rows) under the lock. Now one row per photo (`Table.patch/keys/insertMany`); a slow answer (`TIMEOUT`) holds back only its survey; backoff max 10 min |
| W84 | Export: **Tracker** and **Detail** sheets (worked out on the server, `export.summary`) plus **Descriptive** (the responses tab); reports named "Campus - Area - date"; queue says "Answers received (on the dashboard)"; dashboard says when it shows the phone's saved copy |
| W85 | Concrete/Plaster Soundness Unsafe asks **Slab, Beam, Column, Wall**: slab = Critically Unsafe, the rest Partially Unsafe; every earlier soundness Unsafe counts as Partially Unsafe (`safety-levels.ts`) |
| W86 | Report page 1: the safety banner takes only the room the speedometer leaves; extra alerts go on a "Safety alerts" page. Photo captions (PDF) and the Excel Photos sheet show the surveyor's note. Sync diagnostics: each stuck survey writes "Photo upload stuck — survey, photo, code, phone" to ErrorLog; the server logs LOCK_TIMEOUT at most once a minute; a photo is read three ways before giving up, and an unreadable photo no longer blocks its survey |
| W87 | iPhone: Safari refused to save "sent" on a photo row holding a days-old Blob ("Error preparing Blob/File data…"); the photo is read and stored again as a fresh copy |
| W88 | iPhone: after that refused write Safari couldn't find the other photos ("NotFoundError"), so each run sent 3 photos a survey. Progress always saved with a fresh copy; an unreadable photo is retried after reconnecting to storage (`reconnectDb`) |
| W89 | New action **files.status**: the phone asks about a photo it can't read or no longer has; "done" or **"lost"** (Files state set by QA/QC) takes it off the queue and frees the survey. the surveyor's photos rescued (see below) |
| W90 | **Prevention:** photo bytes stored as plain data in their own table `photoBytes` (Dexie v3), written once and never rewritten (older photos move over when first touched); the App asks for persistent storage; **Manage users** opens with "Photos waiting more than a day" (action `files.stalled`, admins) |
| W91 | **R&M Budget settings:** funding source removed; caps optional (blank = not applied); live Rate/Campuses/Budget with **Pull latest MQI**; List view include/exclude per campus; TBD by region (dropdown); totals. Reviewers see "under construction" |
| W92 | Budget: **Sibling R&M Plan campuses** (on the R&M Plan list, sharing an e-compound, in no category) costed by their own MQI |
| W93 | Report page 1: the Critically Unsafe box shows at most 6 lines and continues on page 2 (web PDF) |
| W94–W99 | Budget settings: Siblings column removed, TBD and Cap columns fold; band breakdown under the Unsafe categories; sibling rows split by MQI band / survey plan; any campus category can be removed; siblings moved out of the categories table into their own table; wording ("not in any category", "MQI known") removed |
| W100–W102 | Budget siblings: **one simplified table**; siblings of shortlisted campuses shown **by their own MQI band** (Poor, Average, Good, Excellent, No survey), each band with an optional rate (blank = the main campus's category rate, editable). The user: siblings are coupled with their main campus; Critically/Partially Unsafe would already be covered |
| W103 | **Budget cut:** enter "Budget cut required (Rs M)"; whole campuses (with their siblings) are taken out, bottom category first, highest MQI first, **Unsafe categories never**, landing closest to the target; "Budget cut: trade-off campuses" summary (`applyBudgetCut` in `packages/shared/src/budget/engine.ts`) |
| W104 | Structural type: **LGS**, **LGS + RCC (Hybrid)**, **Other (Mention)**. Data: six of one surveyor's surveys (17 and 21 Nov) set to LGS in column CD at the user's request (the two 5 Nov ones left Load-Bearing) |
| W105 | Data: two surveys filed under fake campuses moved (GGPS DALU GURO KAY → Shirin Sultan Dossa Campus - XXVII 284; GGPS ACHAL KAY → The Merali Foundation Awan Dhai Wala 1187). Campus list: **Rename 1187** (v1 had "Aisha Ahmed Shafi & Mariam Abdur Rehman Campus") and **Add 1045-II Nafees Yasin Malik Campus II** (School IDs 2324; 1432) |
| W106 | Photos waiting more than a day: **Surveyor** filter (only their surveys, their count, the instruction addressed to them) |
| W107 | **Minor defects page, no sign-in** (`/minor-defects`) |
| W108 | **Photo uploads under load** (lock only for the claim; 90 s per chunk) and **photos no longer on the phone** (`files.mine`, `files.notOnPhone`, state `missing`, shown apart in the admin panel) |
| W109 | Minor defects page redesigned: three columns, item filter, CSV, Drive-preview thumbnails loaded in view, photo viewer |
| W110 | "Minor Defects Highlighted" title and subtitle, no cards; rain spouts unclear and roof unclean first, then minor Safety photos |
| W111 | **Photo sync batch:** photos straight to Google Drive with fallback (B6), smaller photos (A4), photos-waiting count, icon number and Sign-out warning (A2), **Send photos now** keep-awake screen (A1), **Rescue photos** from the admin panel, **daily reminder email** (A3, needs the owner's one-time install) |
| W112 | **Sending with the App closed** (Chrome on Android, the Play app too): Background Sync wakes the service worker, which sends the queue itself; Periodic Background Sync as a twice-a-day safety net |
| W113 | Manage users: a new temporary password shows **in that user's row** (it showed at the top of the page, out of sight) |
| W114 | Photo upload: an empty server answer is retried as a busy server (was a crash "reading 'done'") and logged with the call's name; direct-upload calls wait 90 s |
| W115 | Minor defects page: each campus row opens with **Show more** and folds back with **Show less** |
| W116 | Budget: section B "R&M Plan siblings" removed; only siblings of shortlisted campuses are costed (`rmPlanSiblings` kept in the schema, retired) |
| W117 | **Budget site in the manner of Odoo:** sticky control panel, stat buttons, List / Cards / Chart views of the categories, budget make-up bar, regions folding by zone, Settings section menu (`apps/budget/src/components/odoo.tsx`) |
| W118 | **Budget cut order:** across Main Stream, every Good campus first, then Average, then Poor (highest MQI first in each), each with its e-compound siblings; Unsafe never. **Implement / Revert** button (`budgetCutApplied`; greys the Main Stream and sibling tables). "Campus categories" renamed **Main Stream** |
| W119 | Budget Settings: the section menu folds away and back |
| W120 | Budget cut **by an amount or down to the overall ceiling** (`budgetCutMode`); cut campuses summarised by **Main Stream / sibling and MQI band**, each line with a List view, plus the whole cut in cut order (`apps/budget/src/components/BudgetCut.tsx`) |
| W121 | **Campus report export faster:** photos fetched ten per server call as Drive previews (new action `files.getMany`, Drive asked in parallel), three calls at a time; falls back to `files.get` per photo |
| W122 | **Automatic photo rescue** on every sync with signal; the admin Rescue button replaced by its status (see §2) |
| W123 | **Verifier (HOCO) role** (`VERIFIER`, permission `safetyReview`): rule a campus Critically / Partially Unsafe or Safe with a remark, or withdraw; mark a campus not surveyed as Unsafe. Owner's choices: the ruling counts **everywhere** (dashboard Safe/Unsafe totals, Critically Unsafe count, R&M Budget Unsafe categories), **stays when the campus is surveyed again**, and covers App surveys, **Done without App** campuses and campuses **not surveyed**. Observation kept on record (mild colour, "Ruled out by HOCO"). Dashboard **HOCO safety review** panel (pending count, filters Unsafe type / review status / source); Admins get it with the **HOCO consultation** switch (kept per phone). Action `safety.rule`; tab `HOCO Safety Rulings` |
| W124 | **Report download progress bars** under the Online tag, one per report ("Fetching photos 34 of 120"); a repeated tap on the same button is ignored, other buttons make their own reports side by side (`lib/export/jobs.ts`, `components/DownloadProgress.tsx`) |

**In progress / waiting on the user**
- **Training sessions** with surveyors started 2026-11-14. Expect feedback and quick fixes. Trainees should open the app once with signal before going on site (Home: "✓ Ready to work offline").
- **Report photos** (W71): the user confirmed photos show in a report downloaded from the live dashboard after W71. If they go missing again, read the ErrorLog tab ("Campus report: N of M photos not loaded — …").
- **Umeed Ka Chiragh Campus** (survey 2026-11-13 13:44 UTC) has **no photos** on the server; its surveyor's phone may still hold them (Sync Pending).
- **R&M-list campuses (21 yellow rows in `R&M-list-vs-App-review-2026-11-16.xlsx`, "MQI App" folder above the repo) — ON HOLD by the user (2026-11-28: "keep this for some other time").** Matched on 2026-11-28 by School ID across the Campus Survey Plan, the E-Compound sheet and v1's list, but **not written**: 10 other names (Madiha Ilyas Sekha → 1399; NJ- Shah Abdul Latif Bhittai → 494; Sacha Soda → 687; Al Moiz → 1283; Yaqout → 337; Crescent Steel Ibrahim Hyderi → 71; Javat Foundation → 1143; Dr. Azimna → 1144, the one by spelling only), 1 rename (Attock Cement Sakran = 1361 TBD), 5 adds (1469 Anisa Abaumer Gandhi, 1576 Syed Kumail Zaidi TBD, 1558 Sarfaraz & Shagufta — inactive in v1; 680 GGPS Shala Khel, North West/Nowshera, GK/04/16, School ID 1039; 1560 = Halima & Abid Jaffery, v1 placeholder "TCF Build 27 Naushero Feroz", Upper Sindh/Gambat). No ID anywhere: Lakson Group Campus II, SSDF Dada I/II, Mudassir Sheikha Nabi Bux Soomro I/II. Merali (1187) and Nafees II (1045-II) were done in W105. The user's SMS export `Book SMS.xlsx` (OneDrive Documents) is the best source of Campus/School IDs.
- **Data correction done 2026-11-16:** survey `01a1e2b5-b03d-782a-80c1-d0384341305b` was filed under GPS KHURSHID ABAD (Campus ID 839) but done at Syed Mohammad Hussain Memorial Campus; moved to Campus ID 1413 / North / Sheikhupura in the response rows 2144–2168, the System Surveys register row 112, and its Drive folder (renamed and moved under North). The now-empty Drive folder "GP Central Punjab" was left in place.
- **Stuck photos (W83, deployed 2026-11-21):** 774 photos of 14 surveys (16–20 Nov) were still "pending" in the Files register; they go up once the App is opened online. Since W90 the list is on **Manage users → Photos waiting more than a day**.
- **One surveyor's iPhone (W86–W89, 2026-11-22):** 7 surveys, 211 photos, stuck since 18–20 Nov. All are now on the server: 195 originals from his phone after W87/W88, and **16 Uch Power II photos filed from his draft PDF** (900 px copies, Drive folder "Recovered from draft PDF (900 px)" in that survey's folder; Files rows 6631–6646 marked done; photos-tab rows 8858–8873). The extracted photos and the matching plan are in two subfolders of `tools/fixtures/raw/` (git-ignored raw data; delete when no longer needed). His Sync Pending should empty the next time he opens the App online (W89).
- **Photos waiting (29 Nov, before W108 reached phones):** 675 photos "pending" across about 10 surveys, e.g. Fazalillahi Campus-II 151, Roshan Basti 199, JDW Sugar Mills 82, The Shoaib Campus 52, Merali Awan Dhai Wala 40 (none received), Shah Faisal - Sindh Police 13. W108 should clear the slow ones; photos a phone no longer has will turn into "no longer on the phone" once that phone opens the App with nothing left to send (e.g. GBPS Waso Kalhoro (M): 3, two of them Review-page photos).
- **Four empty Drive folders** "Recovered from draft PDF (900 px)" (in the M.R. & Hamida, Mudassir, TCF Girls Uch and UCH IV survey folders) are owned by the user's personal account; Claude couldn't trash them. The user removes them.
- **Marking a photo lost:** if a photo can't be recovered (no phone copy, no PDF), set its Files row state (K) to `lost`, with the user's OK. The phone then drops it from its queue (W89) and it leaves the "waiting" list (W90).
- **R&M Budget (W78):** live, but nobody has signed in yet. An admin must give someone the Cost Manager role; the first "Import campuses" creates the R&M Budget spreadsheet (not yet tried live). Build 2 (regional review, approvals) and Build 3 (phasing, BOQ release) are not started.
- **Data corrections done:** 2026-11-19/20 (W80) surveys `01a1f242…` → Sardar Yasin Malik Campus VI (1056), `01a1edae…` → GBPS Ghazi Khan Markhand (M) (1278), `01a1edc1…` → AES Lal Pir Campus (Secondary) (10-S), with their Drive folders; 2026-11-20 (W82) the duplicate copy of `01a1d635…` (Mian Salahuddin Campus) removed.
- **Duplicate photo folders** from before W82 (e.g. 3 copies for `01a1edc1…` on 18 Nov) are left as they are; photos open by file ID. Merge only if the user asks.
- `APP_PROFILE.md` and `APP_SCHEMA.json` (repo root, untracked) were written for the user's integration planning on 2026-11-18; not committed.
- `EvalError … 'unsafe-eval'` from one surveyor's phone on `/survey/locations/category` (ErrorLog, 19 and 21 Nov) is not investigated yet.
- None of W67–W124 has been tried on a real phone by Claude (the user and surveyors use them).
- **Google Play rejected an Android update (2026-11-28):** no sign-in details for Google's reviewers. Advised the user: create a dedicated Surveyor account in Manage users, set its password once by signing in, put it in Play Console → App content → App access with short instructions (choose purpose **Training**), resubmit, and keep the account active. Claude did not create it (passwords stay with the user). **Since then:** the Google reviewer account exists and stays **Admin** (the user's decision); its temporary password was handled by the user.
- **Drive photo folders of the W105 surveys:** the DALU GURO KAY folder was renamed and moved under North by the user. The Merali survey has no photos.
- **Budget (W91–W120):** still nobody but admins has used it live; the Excel book does not list the budget-cut trade-off campuses yet. A Rs 200 M cut falls short on the current data: all non-Unsafe Main Stream is worth only about Rs 14.72 M (W118/W120 explain it on the page).
- **Photos waiting (2026-12-01):** 565 pending across 11 surveys. W122 makes each phone rescue its own as soon as it opens the App with signal; the surveyors with stuck photos were to be asked to open the App once.
- **Verifier (W123):** nobody has the role yet; an admin gives it on Manage users. The `HOCO Safety Rulings` tab appears with the first ruling. Campus PDF/Excel reports still show the survey's own observation (by design); the ruling shows on the dashboard and counts in the budget. A "Done without App" campus the App's campus list doesn't know can't be ruled on.
- **Offline/sync playbook** for other apps: `docs/offline-sync-playbook.md` (written 2026-12-03; Parts B–D added 2026-12-12: sending with the App closed, loading, and what the BOQ App has left to adopt). The BOQ App session applied the first part (its commit `9837ac5`).

**Exact next steps (in order)**
1. **ON HOLD by the user — the daily reminder email.** When the user asks, the account owner activates it once per project: open the Apps Script project (staging, then production), choose the function **installDailyReminder**, Run, and accept the two new permissions (send email as the account; run on a schedule). Until then nothing is emailed; everything else works. The production server was deployed with the new scopes and answers normally (checked 2026-11-29).
2. Check **Manage users → Photos waiting more than a day** a day after W111/W112: counts should fall (direct uploads, background sending), photos phones no longer have should show as "no longer on the phone", and the automatic rescue answers (W122) should appear. Those not on the phone need QA/QC (file from a draft PDF, or mark `lost` with the user's OK). Then the user's next request. Next work item: **W125**.
3. Open user-side follow-ups (remind, don't do):
   - The **16 "Survey with App" campuses not in the App list** (W68 workbook `MQI-campus-school-list-2026-11-11.xlsx`, in the folder above the repo): partly covered by W73 (e.g. GGPS Ali Garh); the rest can be added through the "App Campus List Additions" tab once the user gives the details.
   - Trash the 17 trial photos in Drive as the owner account. Claude had no permission; the links are in `Removed trial attachments`.
   - Test on real phones (`docs/pilot-checklist.md`).
4. Optional, only if asked: embed a real font in the PDF (needs `@pdf-lib/fontkit` plus a TTF). Helvetica is used instead, and all symbols are vector shapes.

---

## 4. Known bugs and gotchas

**Product**
- **Deploying while other work is uncommitted:** builds use the working tree. To ship an earlier commit without unfinished changes, deploy from a separate checkout: `git worktree add --detach <scratch>/wNN <commit>`, copy `apps/gas/.clasp.*.json` into it, `npm ci`, deploy from there, then `git worktree remove --force` (done for W73). Don't stash or reset the main folder.
- **Campus names and IDs:** the App's `schoolId` is the **Campus ID**; plan tabs list **School IDs** (units). Two campuses can share a number across the two series, so never match a School ID against a Campus ID. Before adding a campus, check its Campus ID isn't already in the list under another name (two "missing" campuses, DFW Campus I and Noor Souriya, were existing IDs under other names).
- **Drive folders:** creating files through the Drive connector makes them owned by the user's personal account, not the department account. Prefer renaming/moving existing department-owned folders.
- **Rubric sheet edits (MQI Assessment Rubrics tab):** the app doesn't read this tab (it is the human source of truth); keep it in step when asked (row 10, roof access, was updated for W68 and W70). With the Sheets `updateCells` request, the `fields` mask applies to **every cell in the range**: a cell sent as `{}` gets those fields cleared. Send only the cells you change. (This blanked row 10's labels once; they were restored the same minute.)
- **PDF fonts:** text the Helvetica font can't draw (e.g. Urdu) is replaced with `?` by `safe()` in `report-pdf.ts`.
- **Older surveys in the PDF:** re-scoring with the current rubric gives different numbers from the sheet. For the fixture: stored 76/81/61/83, re-scored 78/79/67/83. The methodology page lists the differences, which is intended.
- **Online PDF needs the API:** unsafe parts (Column/Wall) only reach the online PDF from API @18/@20 onward. Older phones get them only after the API deploy.
- **The v1 parity suite** (`tools/fixtures/src/v1-parity.test.ts`) no longer compares PDFs (removed in W66, by design). It runs only when `reference/` is present (`MQI_V1_PRESENT=1`).

**Environment and tooling (the new Windows PC, since 2026-11-11)**
- **Shells:** Git Bash and PowerShell. **No Python, no Java.** Use `node` scripts (`npx tsx` runs TS scripts; name them `.mts` for top-level await), or the Edit tool.
- **Quoting:** `node -e` with template literals or `${…}` inside bash breaks often (bash substitutes them). Write the script to a scratch file with the Write tool, or use the Edit tool. A failed `node -e` usually wrote nothing, but check.
- **Signed in on this PC:** Firebase CLI 15.27 (global) and clasp, both as the department account. If a login expires: run `firebase login --interactive` (pipe `n` answers in for its Y/n prompts) or `npx clasp login` (from `apps/gas`) in the background and give the user the printed accounts.google.com link. The Terminal panel tool can't type into the user's terminal here (EPERM). Firebase usage sharing is off.
- **Firebase deploy** sometimes prints "Deploy complete!" followed by "An unexpected error has occurred": the deploy itself worked. Always verify by comparing the live `index.html` with `dist/index.html` (retry a few times for the CDN) and grepping the built assets for the deployment ID.
- **Playwright** Chromium and headless shell are installed. The full e2e suite takes 9–25 minutes here; `offline-matrix` test 4 (60 photos) once timed out in a full run and passed alone.
- **Public data downloads:** the MQI Spreadsheet, the schools list and the E-Compound sheet are link-shared, so `curl …/export?format=csv&gid=…` fetches a tab without going through the Sheets connector (no context cost). The MQI v2 System sheet is not shared: use the Sheets connector.
- **Viewing a PDF here:** put a pdf.js viewer HTML (cdnjs `pdf.js/3.11.174`) and the PDF in `apps/web/public/__pdfview/` (untracked), start the `web` dev server, open `/__pdfview/index.html?f=x.pdf&p=N`, and **delete the folder before any build** (it would be precached). Starting an ad-hoc node server was refused by the permission classifier.
- **Don't build concurrently:** never run a staging/prod build while `npm run e2e` is running. Both use `apps/web/dist`, and staging once received the e2e build. Verify the API after each web deploy by grepping the deployed `api-*.js` for the deployment ID (prefix `AKfycbwsqk…` = staging, `AKfycbzTiv…` = prod).
- **Firebase EPERM:** `firebase deploy` failed when the shell's working directory was inside `dist/assets`. Run deploys from the repo root.
- **No `gh` CLI.** Read CI with `curl -s "https://api.github.com/repos/mja8291/MQI/actions/runs?per_page=3"`. CI run #42 once failed with a GitHub internal server error; an empty commit re-ran it.
- **Flaky e2e:** `e2e/robustness.spec.ts` test 1 is occasionally flaky (passes on retry). A full e2e run takes about 16 minutes.
- **Staging and prod need a sign-in.** Claude must not enter passwords on hosted sites. Verify deploys by fetching the built assets (e.g. grep the `report-pdf-*.js` chunk for expected strings). For UI checks use local dev (`npm run dev:api` + `npm run dev`) with the dev logins.
- **Dashboard cache:** the server caches dashboard reads. If new rows don't show, `forgetDashboard` must run (it does after every sync write). The phone shows its saved copy first; since W84 it says so when the fresh one can't load.
- **The server's one lock (W82/W83):** keep work under `withLock` short, and never read a whole big tab inside it. The Files register passed 7,500 rows: use `Table.lookup`/`patch` (one row by text search), `keys` (one column) and `insertMany` (one write). `SpreadsheetApp.flush()` runs before every lock release so the next request sees the writes.
- **Server-side caches:** campus list `schools.full.v1` (phones get it without the report-only fields: cluster, donor, programme, year, unit types, unit IDs), last maintenance `maintenance.v1` (30 min), export summary `export.summary.v1` and dashboard (5 min).
- **CI:** `apps/budget/e2e/budget.spec.ts` once failed on CI (a retry found leftover scenarios; the source total read 10.00). Fixed in `ac87166` by finding scenarios by address; watch for it.
- **iPhone (Safari) storage, W86–W90:** never keep a Blob in a row that is later updated: Safari may refuse the rewrite days later and then fail to find other Blobs. Photo bytes live in `photoBytes` (plain ArrayBuffer, put once, only deleted); photo rows hold metadata only. Dexie `update` deep-clones a row and turns an ArrayBuffer field into `{}`, which is why the bytes have their own table. Read a photo with `loadPhoto`/`getPhoto`, delete with `deletePhotos`.
- **Google Drive connector = engineering account** (since 2026-11-22). The user's personal Drive is full: uploads through it fail with "storage quota exceeded". Google Sheets stays on the user's account. A connector switched on claude.ai doesn't reach a running session; the user reconnects it with /mcp in that session.
- **The Drive connector can't rename or move the App's photo folders** (its write access covers only files it created, even after a reconnect). Ask the user to do it in Drive, or to sign in in the built-in browser. Reading and searching work.
- **Public pages and the PWA:** a page in `PUBLIC_PATHS` opens without sign-in; a phone or browser that had the page before gets a new build only after a reload (service worker). The Minor defects list is cached 10 min on the server (`public.minor.v*`): bump the key when its shape changes.
- **Checking the live Minor defects page from the built-in browser:** when the pane is hidden the page isn't drawn, so in-view loading (thumbnails, rows) never starts. Check the server directly from the page with `fetch(<script.google URL>, {action:'public.photo', payload:{attachmentId, size:'thumb'}})` (the URL is in `performance.getEntriesByType('resource')`).
- **Service worker code (W112):** sw.ts now imports the sync engine. A classic service worker can't use `import()` or `import.meta`: never load code on demand (`import('…')`) anywhere in the sync chain (`lib/offline/sync.ts`, `db.ts`, `api.ts`, `observability.ts`), or Vite adds a loader with `import.meta` and the worker won't start (the App then never becomes "Ready to work offline"). Page-only things (window, document, localStorage) are reached through `pageScope` in sync.ts; the page triggers live in `lib/offline/sync-triggers.ts`. Check a built worker quickly: run `dist/sw.js` in a Node `vm` sandbox with a fake `self` (it must evaluate and list the `sync`/`periodicsync` listeners). `tsconfig.sw.json` extends the main config with `exclude: []`.
- **Direct upload needs the CSP:** a page loaded before W111 keeps the old `connect-src` (from its service-worker cache) until it updates; its direct uploads fail and fall back to `files.upload` for an hour. Harmless, by design.
- **The server lock and photos (W108):** don't add lock-held work to `files.upload` after the claim; a photo's own row is written without the lock. The Files register is past 11,400 rows.
- **The auto-mode permission check** refuses some commands: a `node -e` script containing `splice` (looked like a removal), and running a pdf.js render from Playwright. Use the Edit tool, or a script file.

---

## 5. Important file paths

| What | Path |
|---|---|
| Current rubric (groups, weights, locations, location types, cards) | `packages/shared/src/rubric/items.ts` |
| Rubric version and frozen snapshots | `packages/shared/src/rubric/rubric-version.ts`, `rubric/items-v*.ts`, `rubric/versions.ts` |
| Rubric texts (questions, risk factors, guidance, purpose) | `packages/shared/src/rubric/content.ts` |
| Derived items | `packages/shared/src/rubric/derived.ts` |
| Scoring | `packages/shared/src/scoring.ts` |
| Types (DrillingCheck, SiteChecks, ColumnCheck …) | `packages/shared/src/types.ts` |
| Survey schema and rules | `packages/shared/src/survey.ts` |
| Sheet mapping, dashboard, survey lookup (`foundSurveyFromRows`) | `packages/shared/src/sheets.ts`, `read-models.ts` |
| Campus plan / R&M plan | `packages/shared/src/campus-plan.ts` |
| API contract | `packages/shared/src/api.ts` |
| PDF report model, config, fixture | `packages/shared/src/report/{model,config,fixture-01a1911f}.ts`, tests `packages/shared/src/w66.test.ts` |
| PDF renderer, browser glue, tests | `apps/web/src/lib/export/{report-pdf,report}.ts`, `report-pdf.test.ts` |
| Downloads (submitted / draft) | `apps/web/src/lib/export/submitted.ts`, `draft-export.ts` |
| API server | `apps/gas/src/core/*.ts`, tests `apps/gas/src/core/server.test.ts`, dev fake `apps/gas/src/dev/server.ts` |
| Dashboard UI | `apps/web/src/pages/dashboard/page.tsx`, `apps/web/src/components/dashboard/*` |
| Survey screens | `apps/web/src/pages/survey/*`, state `apps/web/src/lib/survey-context.tsx` |
| Offline store | `apps/web/src/lib/offline/db.ts`, `sync.ts` |
| Startup screen | `apps/web/public/boot.js`, `boot.css`, `apps/web/src/lib/boot.ts` |
| Hosting headers/CSP | `firebase.json` |
| Env per environment | `apps/web/env/.env*` |
| Excel campus report, principal's minor report | `apps/web/src/lib/export/report-xlsx.ts`, `renderMinorReportPdf` in `report-pdf.ts` |
| Photo/storage notices, working sign, network tag | `apps/web/src/lib/photo-limits.ts`, `lib/busy.ts`, `components/NetworkTag.tsx`, `components/survey/PhotoLoadNotice.tsx` |
| Save photos to phone | `apps/web/src/lib/photos-to-phone.ts`, `components/survey/SavePhotosButton.tsx` |
| Campus list additions, safety levels | `packages/shared/src/campus-additions.ts`, `packages/shared/src/safety-levels.ts` |
| Manage users | `apps/web/src/pages/admin/page.tsx`, server `apps/gas/src/core/auth.ts` (`createUser`, `deleteUser`) |
| Campus details and last maintenance for reports (W81) | `packages/shared/src/campus-maintenance.ts`, `reportCampus` in `report/model.ts`, server `campusDetails` in `apps/gas/src/core/reads.ts`, phone `apps/web/src/lib/export/campus.ts` |
| Export workbook: Tracker, Detail, Descriptive (W84) | `packages/shared/src/export/campus-summary.ts` (server-side `exportSummary` in `reads.ts`), `apps/web/src/lib/export/all-responses-workbook.ts` |
| Photo upload and sync (W83–W90, W106, W108, W111, W112) | server `apps/gas/src/core/files.ts` (`upload`, `status`, `stalled`/`stalledSurveys`, `mine`, `notOnPhone`, `directStart`, `directDone`, `rescue`, `rescueDone`), `reminders.ts` (`sendPhotoReminders`), `main.ts` (`dailyPhotoReminder`, `installDailyReminder`), `sync.ts`, `system.ts` (`Table.patch/keys/insertMany`), `adapters/gas.ts` (`cachedFolder`, `thumbnail`); phone `apps/web/src/lib/offline/sync.ts` (`uploadDirect`, `savePhotoProgress`, `readPhotoPart`, `settledOnServer`, `reconcilePhotos`, `rescuePhotos`, `requestBackgroundSend`, `registerPeriodicSend`), `offline/sync-triggers.ts`, `offline/photos-waiting.ts`, `src/sw.ts` (background sending), `components/home/{SendPhotosNow,PhotosWaitingBanner}.tsx`, `lib/image/targets.ts` (photo size), `offline/db.ts` (`photoBytes`, `putPhoto`, `loadPhoto`, `deletePhotos`), `lib/api.ts` (`TIMEOUT`, `SLOW_ACTIONS`); admin panel `components/admin/StalledUploads.tsx` (surveyor filter) |
| Minor Defects Highlighted page (W107–W110) | `apps/web/src/pages/minor-defects/{page,CampusRow,Viewer,photos}`, shared `packages/shared/src/minor-defects.ts`, server `minorDefectsPublic` / `publicPhoto` in `apps/gas/src/core/reads.ts`; tests `packages/shared/src/w107.test.ts`, `apps/web/e2e/w107.spec.ts` |
| Structural type options (W104) | `packages/shared/src/rubric/content.ts`, `survey.ts`, `apps/web/src/pages/survey/review/page.tsx`; test `packages/shared/src/w104.test.ts` |
| R&M Budget site (W78) | `apps/budget/`, engine `packages/shared/src/budget/` (`applyBudgetCut` in `engine.ts`, W118/W120; `joinCampusSurveys` takes HOCO rulings, W123), server `apps/gas/src/core/budget.ts`; Odoo-style pieces `apps/budget/src/components/odoo.tsx` (W117/W119), `Dashboard.tsx`, `BudgetCut.tsx` (W120), `SettingsEditor.tsx`; notes `docs/rm-budget.md` |
| HOCO rulings (W123) | shared `packages/shared/src/safety-review.ts` (`effectiveLevel`, `rulingKind`, `parseRulings`), `permissions.ts` (`VERIFIER`, `safetyReview`), `campus-plan.ts` (`planCampusIds`, breakup counts); server `apps/gas/src/core/safety.ts` (`safety.rule`), `reads.ts` (`safetyRulings`, rulings on the dashboard); web `apps/web/src/components/dashboard/HocoReview.tsx`, `SchoolRow.tsx`; tests `safety-review.test.ts`, `server.test.ts` W123, `e2e/w123.spec.ts` |
| Report downloads (W121, W124) | `apps/web/src/lib/export/submitted.ts` (one job per report), `jobs.ts` (tracker), `components/DownloadProgress.tsx` (bars), `report.ts` (`serverPhotoBatcher`), `report-pdf.ts` (`onPhoto`); server `files.getMany` in `files.ts`; tests `w121.test.ts`, `jobs.test.ts`, `e2e/w124.spec.ts` |
| Decision log | `docs/parity-notes.md` |

**Local-only files (not in git; copy them when moving PCs)**
- `apps/gas/.clasp.staging.json` and `apps/gas/.clasp.prod.json`: the Apps Script script IDs. Deploys fail without them.
- `tools/fixtures/raw/`: raw production exports.
- `reference/`: the v1 clone (re-clonable).
- `~/.claude/` (Claude memory and history).
- The Android keystore: kept by the user.

---

## 6. Run, test, deploy

Requires Node 22+ (new PC: Node 26.13, Firebase CLI 15.27 global, clasp 3.4 local).

**Run locally**

```bash
npm install
```

```bash
npm run dev:api
```

```bash
npm run dev
```

The API runs at http://localhost:8787 on an in-memory fake, and the web app at http://localhost:5173. Dev logins (local fake only): `admin@tcf.test`, `surveyor@tcf.test`, `reviewer@tcf.test`, `costs@tcf.test` (Cost Manager), `verifier@tcf.test` (Verifier, W123), password `mqi-dev-pass-1`.

**Test**

```bash
npm run check
```

That is typecheck, lint, unit tests and build. Single projects:

```bash
npx vitest run --project shared
```

`--project web` and `--project gas` work the same way. End-to-end tests (Playwright on the production build, about 16 minutes; first time run `npx playwright install chromium`):

```bash
npm run e2e
```

Write the fixture PDF for review:

```bash
cd apps/web && REPORT_OUT=/path/report.pdf npx vitest run src/lib/export/report-pdf.test.ts
```

**Deploy.** Always staging first, then check GitHub CI is green, then production, and only when the user says so.

```bash
npm run push:staging -w @mqi/gas
```

```bash
cd apps/gas && npx clasp -P .clasp.staging.json deploy -i AKfycbwsqkM66cHVFVslpJfrRCpUP9GxCoDfRtq2dI1IOh_LFtncjHkwIrerl4ieNwLnIYGHhg
```

```bash
npm run deploy:staging -w @mqi/web
```

Production:

```bash
npm run push:prod -w @mqi/gas
```

```bash
cd apps/gas && npx clasp -P .clasp.prod.json deploy -i AKfycbzTivMQLta6b4lNEjuiFFanlNN6f6A5RxYEhnN2rATS_Ey4ZivBgVfZ-c_3dzOUZYa3
```

```bash
npm run deploy:prod -w @mqi/web
```

`deploy -i <id>` updates the existing deployment, so the URL never changes. Run web deploys from the repo root. Afterwards, check that the deployed `api-*.js` contains the right deployment ID.

R&M Budget site (W78; deploy only when it changed; it uses the same API):

```bash
npm run deploy:staging -w @mqi/budget
```

```bash
npm run deploy:prod -w @mqi/budget
```

Budget dev: `npm run dev:api` plus `npm run dev -w @mqi/budget` (port 5174); dev login `costs@tcf.test` (Cost Manager). Budget e2e: `npm run e2e -w @mqi/budget`.

**Conventions**
- Each change is a numbered work item (next: **W125**). Add a row to `docs/parity-notes.md`, add tests (`packages/shared/src/wNN.test.ts`, `server.test.ts` cases, `apps/web/e2e/wNN.spec.ts` as fits), and write the commit message as one plain sentence ending with `(WNN)`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Work on `main` (the user's setup; there are no PRs).

---

## 7. Always / never (from the user)

**Always**
- **Get explicit approval before every production deploy.** The user says "Deploy both" / "Deploy to staging and production" / "Go-ahead for deployment". Approval for one change doesn't carry to the next.
- **Check that GitHub CI passed** for the pushed commit before deploying to production.
- Deploy staging before production.
- **Push to GitHub when work is committed.** The user said "Allow pushes".
- Confirm before any permanent deletion, and archive first. The trial-survey removal used "Archive, then remove": rows were copied to the `Removed trial …` tabs first.
- Follow the **updated rubric's weights** (sheet `MQI Assessment Rubrics`) wherever weights are shown or scored for reports.
- Use plain language, short answers, and say what's not done or not verified.
- **Keep the rubric sheet in step** when the user asks (they asked for W68 and W70), editing only the cells that change.
- The user's usual approval is "Deploy both" (staging and production, after the tests and GitHub CI pass). Approval covers that change only.

**Never**
- **Never use, store or enter the Android keystore passwords** the user once shared. Signing stays on the user's side.
- **Never sign out of accounts or change credentials**, and never enter passwords into hosted sites.
- **Never touch v1:** the old repo `mja8291/tcf`, its Vercel project, v1's production spreadsheet and Drive folder are read only. No commits, pushes, deploys or write commands there.
- **Never edit v2 production data** (sheets, Drive) unless the user explicitly asks for that specific change. Past examples: deleting the 15 trial surveys, adding the plan tabs, adding the Survey Purpose column.
- **Never commit personal data or secrets** to the public repo. Test fixtures are anonymised ("Engineer A", no emails).
- **Never run a staging/prod build while e2e is running.**
- Never deploy to production without the user's go-ahead in that conversation.
