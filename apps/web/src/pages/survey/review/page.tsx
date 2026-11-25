
import { RmPlanReminder } from "@/components/survey/RmPlanReminder";
import { useEffect, useMemo, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { ScreenShell } from "@/components/ui/ScreenShell";
import { TopBar } from "@/components/ui/TopBar";
import { Gauge } from "@/components/ui/Gauge";
import { CategoryBar } from "@/components/ui/CategoryBar";
import { Field } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";
import { BottomBar } from "@/components/ui/BottomBar";
import { useSurvey } from "@/lib/survey-context";
import { useAuth } from "@/lib/auth/client";
import { RUBRIC_VERSION, drillingPhotoMissing, itemsCovered, roofAccessFromLocations, surveyPurposeText, withDerivedScores } from "@mqi/shared";
import { CATEGORIES, CRITICAL_ITEMS, ratingBand, scoreSurvey } from "@/lib/scoring";
import { isLocationComplete } from "@/lib/data/items";
import {
  BUILDING_STRUCTURE_OPTIONS,
  BUILDING_STRUCTURE_OTHER,
  BUILDING_STRUCTURE_OTHER_PREFIX,
  BUILDING_STRUCTURE_QUESTION,
  CENTER_BEAM_OPTIONS,
  CENTER_BEAM_QUESTION,
  oathText,
  OVERFLOW_OPTIONS,
  OVERFLOW_HINT,
  OVERFLOW_QUESTION,
  POWER_SUPPLY_OPTIONS,
  RISK_FACTOR_OPTIONS,
  RISK_FACTOR_OTHER,
  RISK_FACTOR_QUESTION,
  ROOF_ACCESS_TYPE_OPTIONS,
  ROOF_ACCESS_TYPE_QUESTION,
  STRUCTURAL_CONCERN_OPTIONS,
  STRUCTURAL_CONCERN_QUESTION,
  YES_NO_OPTIONS,
} from "@/lib/data/content";
import {
  SITE_PHOTO_DRILLING_POINT,
  SITE_PHOTO_RAIN_SPOUTS,
  SITE_PHOTO_ROOF_CLEAN,
  SITE_PHOTO_SLAB_THICKNESS,
  emptyDrillingCheck,
  emptySiteChecks,
  isDrillingCheckComplete,
  isSiteChecksComplete,
} from "@/lib/types";
import type {
  BuildingStructure,
  CenterBeam,
  DrillingCheck,
  PhotoAsset,
  PowerSupply,
  SiteChecks,
  StructuralConcern,
  TypeOfStructure,
} from "@/lib/types";
import { ReviewPhotoField } from "@/components/survey/ReviewPhotoField";
import { buildSubmission, checkSubmission, countUnresolvedPhotos } from "@/lib/submit";
import { queueSurvey } from "@/lib/offline/db";
import { scheduleSync } from "@/lib/offline/sync";
import { cancelSubmitting, discardSubmittedDraft, markSubmitting, saveDraft } from "@/lib/draft";
import { formatDuration } from "@/lib/format-duration";
import { buildDraftExcelBlob, buildDraftPdfBlob, downloadBlob, draftExportFilenameBase } from "@/lib/export/draft-export";
import { FileSpreadsheet, FileText } from "lucide-react";
import { SavePhotosButton } from "@/components/survey/SavePhotosButton";
import { draftPhotoCopies } from "@/lib/photos-to-phone";
import { usePhotoSaving } from "@/lib/photo-saving";

export default function ReviewPage() {
  const { user } = useAuth();
  const router = useRouter();
  const {
    state,
    hydrated,
    setPowerSupply,
    setStructuralConcern,
    setBuildingStructure,
    setCenterBeam,
    setDrillingCheck,
    setSiteChecks,
    setComplaints,
    prunePhotos,
  } = useSurvey();
  const photoSaving = usePhotoSaving();
  const [powerSupply, setLocalPowerSupply] = useState<PowerSupply | "">(state.powerSupply);
  const [structuralConcern, setLocalStructuralConcern] = useState<StructuralConcern | "">(state.structuralConcern);
  const [buildingStructure, setLocalBuildingStructure] = useState<BuildingStructure | "">(state.buildingStructure);
  const isOtherStructure = buildingStructure.startsWith(BUILDING_STRUCTURE_OTHER_PREFIX);
  /** W104: "Other" counts as answered only once the type is mentioned. */
  const structureAnswered = Boolean(buildingStructure) && !(isOtherStructure && !buildingStructure.slice(BUILDING_STRUCTURE_OTHER_PREFIX.length).trim());
  // No longer asked (W17); an older draft's answer is still carried through.
  const typeOfStructure: TypeOfStructure | "" = state.typeOfStructure;
  const [centerBeam, setLocalCenterBeam] = useState<CenterBeam | "">(state.centerBeam);
  // Spread over the empty shapes so a draft saved before a field existed
  // (e.g. slabAssessment) opens with it blank rather than undefined.
  const drilling: DrillingCheck = { ...emptyDrillingCheck(), ...state.drillingCheck };
  const hasRoof = state.scoring.locations.some((l) => l.type === "Roof");
  // W68: roof access is asked at the Roof location; its answer fills this page's question (still changeable here).
  const roofAccessAtRoof = roofAccessFromLocations(state.scoring.locations);
  const [site, setSite] = useState<SiteChecks>(() => ({
    ...emptySiteChecks(),
    ...state.siteChecks,
    ...(roofAccessAtRoof ? { roofAccessType: roofAccessAtRoof } : {}),
  }));
  const [complaints, setLocalComplaints] = useState(state.complaints);
  // v2 (W39): every answer here goes into the survey as it changes, so autosave keeps it
  // (a reload or kill on this page no longer loses Review answers). Setters via a ref: their
  // identity changes with every state change, and re-running on that would loop.
  // Only changed values are written: opening Review must not count as activity (that would
  // resume a paused timer).
  const persistRef = useRef({ state, setPowerSupply, setStructuralConcern, setBuildingStructure, setCenterBeam, setSiteChecks, setComplaints });
  persistRef.current = { state, setPowerSupply, setStructuralConcern, setBuildingStructure, setCenterBeam, setSiteChecks, setComplaints };
  useEffect(() => {
    const p = persistRef.current;
    const st = p.state;
    if (powerSupply && powerSupply !== st.powerSupply) p.setPowerSupply(powerSupply);
    if (structuralConcern && structuralConcern !== st.structuralConcern) p.setStructuralConcern(structuralConcern);
    if (buildingStructure && buildingStructure !== st.buildingStructure) p.setBuildingStructure(buildingStructure);
    if (centerBeam && centerBeam !== st.centerBeam) p.setCenterBeam(centerBeam);
    if (JSON.stringify(site) !== JSON.stringify({ ...emptySiteChecks(), ...st.siteChecks })) p.setSiteChecks(site);
    if (complaints !== st.complaints) p.setComplaints(complaints);
  }, [powerSupply, structuralConcern, buildingStructure, centerBeam, site, complaints]);
  const [oath, setOath] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<"excel" | "pdf" | null>(null);

  useEffect(() => {
    // See survey/locations/page.tsx's matching effect for why this waits.
    if (!hydrated) return;
    if (!state.school || !state.started) {
      router.replace("/survey/find-school");
      return;
    }
    // Defense in depth — the Floor Level page already blocks navigating here
    // with an incomplete location, but don't trust only client-side button
    // state to guarantee that (e.g. a direct URL visit).
    const incomplete = state.scoring.locations.length === 0 || state.scoring.locations.some((l) => !isLocationComplete(l));
    if (incomplete) router.replace("/survey/locations");
  }, [hydrated, state.school, state.started, state.scoring.locations, router]);

  // v2 (W22): rubric groups scored at least once.
  // W56: with the items scored from the drilling card and the overflow answer on this page.
  const scoredLocations = useMemo(
    () => withDerivedScores(state.scoring.locations, drilling, site),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.scoring.locations, drilling.done, drilling.slabAssessment, drilling.extraHoles, site.overflowDisposal]
  );
  const coverage = itemsCovered(scoredLocations, RUBRIC_VERSION);
  const result = useMemo(() => scoreSurvey(scoredLocations), [scoredLocations]);

  // A snapshot, not a live tick — Date.now() can't be called during render
  // (react-hooks/purity), and setState can't be called synchronously in an
  // effect body (react-hooks/set-state-in-effect), so the read+set is
  // deferred a microtask out via queueMicrotask. This recap row doesn't need
  // to update every second the way the persistent timer bar does.
  const [elapsedSeconds, setElapsedSeconds] = useState<number | null>(null);
  useEffect(() => {
    if (!state.startTime) {
      queueMicrotask(() => setElapsedSeconds(null));
      return;
    }
    const startTime = state.startTime;
    const pausedAt = state.pausedAt;
    const pausedSeconds = state.pausedSeconds;
    queueMicrotask(() => {
      const pausedTotal = pausedSeconds + (pausedAt ? (Date.now() - new Date(pausedAt).getTime()) / 1000 : 0);
      setElapsedSeconds(Math.max(0, Math.round((Date.now() - new Date(startTime).getTime()) / 1000 - pausedTotal)));
    });
  }, [state.startTime, state.pausedAt, state.pausedSeconds]);

  if (!state.school || !state.started) return null;

  const band = ratingBand(result.overall);
  // Round 3 Task 8: photos upload individually as soon as they're attached
  // (see use-photo-upload-handlers.ts), not bundled into this submit — but
  // that means a photo can still be mid-upload, or stuck in "error", by the
  // time the surveyor reaches Review. "uploading" still blocks Submit (it'd
  // otherwise race that upload's own state update) — but "error" no longer
  // does: with no connectivity at all for the whole visit, *every* photo
  // attach fails immediately, and forcing that surveyor to strip every
  // photo just to submit would defeat the entire point of the offline
  // queue. A failed photo now travels with the submission as a
  // PendingPhotoUpload instead (see submit.ts/offline/sync.ts) and finishes
  // uploading whenever the queue next gets a connection — going back to
  // retry or remove it here is still offered, just no longer required.
  // Last-page photos only count while the answer that asked for them still
  // stands — switch "Roof clean" back to Yes, or the drilling check to NO,
  // and a photo taken for the other answer is left behind, not submitted.
  const reviewPhotos: Record<string, PhotoAsset[]> = {};
  const keepPhotos = (key: string, applies: boolean) => {
    if (applies && state.reviewPhotos[key]?.length) reviewPhotos[key] = state.reviewPhotos[key];
  };
  keepPhotos(SITE_PHOTO_ROOF_CLEAN, site.roofClean === "No");
  keepPhotos(SITE_PHOTO_RAIN_SPOUTS, site.rainSpoutsClear === "No");
  keepPhotos(SITE_PHOTO_DRILLING_POINT, drilling.done === "YES");
  keepPhotos(SITE_PHOTO_SLAB_THICKNESS, drilling.done === "YES");

  const { uploading: photosUploading } = countUnresolvedPhotos([
    ...state.scoring.locations.map((l) => l.photos),
    reviewPhotos,
  ]);
  const canSubmit =
    oath &&
    Boolean(powerSupply) &&
    Boolean(structuralConcern) &&
    structureAnswered &&
    Boolean(centerBeam) &&
    (!hasRoof || (isDrillingCheckComplete(drilling) && !drillingPhotoMissing(drilling, reviewPhotos))) &&
    isSiteChecksComplete(site, reviewPhotos) &&
    !submitting &&
    photosUploading === 0;

  // W72: when Submit is off, say why — especially what lives on another page (the Roof location's
  // drilling card and its now-required hole photo), so nobody is stuck on a grey button.
  const drillingIncomplete = hasRoof && !isDrillingCheckComplete(drilling);
  const drillingPhotoNeeded = hasRoof && !drillingIncomplete && drillingPhotoMissing(drilling, reviewPhotos);
  const submitBlockers: string[] = [
    ...(drillingIncomplete ? ["Complete Drilling & observation at the Roof location."] : []),
    ...(drillingPhotoNeeded ? ["Add the photo of the drilled hole at the Roof location (Drilling & observation)."] : []),
    ...(!powerSupply || !structuralConcern || !buildingStructure || !centerBeam ? ["Answer every question on this page."] : []),
    ...(buildingStructure && !structureAnswered ? ["Mention the structural type (Other)."] : []),
    ...(!isSiteChecksComplete(site, reviewPhotos) ? ["Answer the roof & drainage questions, with a photo where the answer is No."] : []),
    ...(photosUploading > 0 ? ["Wait for photos to finish saving."] : []),
    ...(!oath ? ["Tick the declaration at the bottom."] : []),
  ];

  // Once Submit is tapped and actually accepted — synced immediately, or
  // queued for later — the assessment is done, not still a draft: nothing
  // deleted the autosaved draft record before this (autosave keeps writing
  // it right up through this page, submission included), so without this
  // an already-submitted survey kept showing on Home as if it were still
  // waiting to be finished, alongside its own real "queued, waiting to
  // sync" state if it went offline — confusing and easy to mistake for
  // duplicate, unfinished work. Not called on a real failure (res.ok false
  // below) — that one genuinely needs the draft kept so nothing's lost.
  async function clearDraft() {
    if (!state.surveyId) return;
    await discardSubmittedDraft(state.surveyId);
  }

  async function submit() {
    if (
      !canSubmit ||
      !powerSupply ||
      !structuralConcern ||
      !buildingStructure ||
      !structureAnswered ||
      !centerBeam ||
      !state.school ||
      !state.started
    )
      return;
    setSubmitting(true);
    setError(null);
    setPowerSupply(powerSupply);
    setStructuralConcern(structuralConcern);
    setBuildingStructure(buildingStructure);
    setCenterBeam(centerBeam);
    // Switching the answer back to "NO" after filling the details in must not
    // send them along — a check that wasn't done has no thickness to report.
    const drillingCheck: DrillingCheck =
      drilling.done === "YES"
        ? { ...drilling, ...(drilling.totalDepthMm !== undefined ? { totalDepthMm: drilling.totalDepthMm.trim() } : {}), slabThicknessMm: drilling.slabThicknessMm.trim(), screedThicknessMm: drilling.screedThicknessMm.trim() }
        : { ...emptyDrillingCheck(), done: "NO" };
    setDrillingCheck(drillingCheck);
    // The "Any other" text only travels with "Any other" ticked.
    const siteChecks: SiteChecks = {
      ...site,
      riskFactorOther: site.riskFactors.includes(RISK_FACTOR_OTHER) ? site.riskFactorOther.trim() : "",
    };
    setSiteChecks(siteChecks);
    setComplaints(complaints);

    // v2: the survey and its outbox entry are committed on the phone in one transaction and the
    // screen moves on at once; the sync engine sends it (now if online, later if not).
    const submission = await buildSubmission(
      {
        ...state,
        school: state.school,
        powerSupply,
        structuralConcern,
        buildingStructure,
        typeOfStructure,
        centerBeam,
        drillingCheck,
        siteChecks,
        reviewPhotos,
        complaints,
      },
      result
    );
    // W46: photos whose bytes are no longer on the phone come out of the survey, and the user retakes them.
    if (submission.lostPhotoIds.length) {
      prunePhotos(submission.lostPhotoIds);
      const n = submission.lostPhotoIds.length;
      setError(`${n === 1 ? "1 photo is" : `${n} photos are`} no longer on this phone (an app fault). They are now marked as lost: tap Submit again to send the survey, or retake them first if you are at the site.`);
      setSubmitting(false);
      return;
    }
    const issues = checkSubmission(submission);
    if (issues.length) {
      setError(issues[0]!.message);
      setSubmitting(false);
      return;
    }
    // W51: one last full save before queuing starts. From markSubmitting on, nothing writes the
    // draft; if the app is killed before the survey is queued, the draft must be complete (the
    // robustness probe found it a few seconds behind, missing the last location).
    await saveDraft(state).catch(() => undefined);
    markSubmitting(submission.survey.id);
    try {
      await queueSurvey(submission.survey, submission.attachments);
    } catch {
      cancelSubmitting(submission.survey.id);
      setError("Couldn't save the survey on this phone. Keep the app open and tap Submit again. If it keeps failing, download the Excel or PDF copy below before closing the app, and free some storage.");
      setSubmitting(false);
      return;
    }
    await clearDraft();
    scheduleSync(0);
    // W64: the Done screen repeats the R&M Plan 2026-27 reminder.
    router.push(`/survey/done?queued=1&id=${encodeURIComponent(submission.survey.id)}${state.school?.rmPlanned ? "&rm=1" : ""}`);
  }

  // Round 3 Task 9 — a fallback for when Submit itself is failing: an
  // offline-capable, no-server-round-trip download of everything scored so
  // far, so the surveyor's work isn't trapped in the app. Available
  // whenever, not gated on the oath/power-supply Submit requires.
  async function exportAs(kind: "excel" | "pdf") {
    if (!state.school || !state.started || exporting) return;
    setExporting(kind);
    try {
      const filename = `${draftExportFilenameBase(state)}.${kind === "excel" ? "xlsx" : "pdf"}`;
      const params = {
        state,
        result,
        powerSupply: powerSupply || "",
        structuralConcern: structuralConcern || "",
        buildingStructure: buildingStructure || "",
        typeOfStructure: typeOfStructure || "",
        centerBeam: centerBeam || "",
        drillingCheck: drilling,
        siteChecks: site,
        complaints,
      };
      const blob = kind === "excel" ? await buildDraftExcelBlob(params) : await buildDraftPdfBlob(params);
      downloadBlob(blob, filename);
    } finally {
      setExporting(null);
    }
  }

  return (
    <ScreenShell>
      <TopBar
        title="Review and submit"
        onBack={() => router.push("/survey/locations")}
      />

      <div className="space-y-0.5 mb-4">
        <RecapRow k="School" v={state.school.name} />
        <RecapRow k="Engineering Staff" v={state.apm || "—"} />
        <RecapRow k="ASM" v={state.asm || "—"} />
        <RecapRow k="Principal" v={state.principal || "—"} />
        <RecapRow k="Purpose" v={surveyPurposeText(state.purpose)} />
        <RecapRow k="Locations recorded" v={String(state.scoring.locations.length)} />
        <RecapRow k="Items covered" v={`${coverage.covered} of ${coverage.total} (${Math.round(coverage.percent)}%)`} />
        {elapsedSeconds !== null ? <RecapRow k="Time on assessment" v={formatDuration(elapsedSeconds)} /> : null}
      </div>

      <div className="rounded-2xl bg-brand-deep text-white p-4.5 text-center mb-4">
        <div className="text-xs opacity-75 mb-1">Overall MQI score</div>
        <div className="font-display text-[32px] font-semibold">
          {result.overall === null ? "—" : `${Math.round(result.overall)}%`}
          {band ? <span className="text-base font-normal opacity-80 ml-2">{band}</span> : null}
        </div>
      </div>

      <div className="flex items-center gap-3.5 mb-4">
        <Gauge score={result.overall} size={64} />
        <div className="flex-1">
          {CATEGORIES.map((cat) => (
            <CategoryBar key={cat} category={cat} score={result.categories[cat].score} />
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 mb-4">
        <div className="rounded-xl border border-border bg-card p-3">
          <div className="text-[11px] text-ink-faint mb-0.5">Major score (Engineering)</div>
          <div className="font-display text-lg font-semibold text-brand-deep">
            {result.major === null ? "—" : `${Math.round(result.major)}%`}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-3">
          <div className="text-[11px] text-ink-faint mb-0.5">Minor score (School staff)</div>
          <div className="font-display text-lg font-semibold text-brand-deep">
            {result.minor === null ? "—" : `${Math.round(result.minor)}%`}
          </div>
        </div>
      </div>

      <div className="mb-4">
        <div className="text-xs font-semibold text-brand-deep uppercase tracking-wide mb-2">Critical items</div>
        <div className="rounded-2xl border border-border bg-card divide-y divide-border">
          {CRITICAL_ITEMS.map((name) => {
            const score = result.criticalItems[name];
            return (
              <div key={name} className="flex justify-between items-center px-3.5 py-2.5 text-[13px]">
                <span className="text-ink-soft">{name.replace(" *", "")}</span>
                <span className="font-semibold text-ink">{score === null || score === undefined ? "—" : `${Math.round(score)}%`}</span>
              </div>
            );
          })}
        </div>
      </div>

      <Field label="Power supply">
        <select
          value={powerSupply}
          onChange={(e) => setLocalPowerSupply(e.target.value as PowerSupply)}
          className="w-full rounded-[10px] border border-border bg-white px-3 py-3 text-base text-ink"
        >
          <option value="">Select power supply</option>
          {POWER_SUPPLY_OPTIONS.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </Field>

      <Field label={STRUCTURAL_CONCERN_QUESTION}>
        <select
          value={structuralConcern}
          onChange={(e) => setLocalStructuralConcern(e.target.value as StructuralConcern)}
          className="w-full rounded-[10px] border border-border bg-white px-3 py-3 text-base text-ink"
        >
          <option value="">Select an answer</option>
          {STRUCTURAL_CONCERN_OPTIONS.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </Field>

      <Field label={BUILDING_STRUCTURE_QUESTION}>
        <select
          value={isOtherStructure ? BUILDING_STRUCTURE_OTHER : buildingStructure}
          onChange={(e) =>
            setLocalBuildingStructure(
              e.target.value === BUILDING_STRUCTURE_OTHER ? (`${BUILDING_STRUCTURE_OTHER_PREFIX}` as BuildingStructure) : (e.target.value as BuildingStructure),
            )
          }
          className="w-full rounded-[10px] border border-border bg-white px-3 py-3 text-base text-ink"
        >
          <option value="">Select structural type</option>
          {BUILDING_STRUCTURE_OPTIONS.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
          <option value={BUILDING_STRUCTURE_OTHER}>{BUILDING_STRUCTURE_OTHER}</option>
        </select>
        {/* W104: "Other (Mention)": the surveyor names the structural type. */}
        {isOtherStructure ? (
          <input
            type="text"
            placeholder="Mention the structural type"
            aria-label="Mention the structural type"
            maxLength={200}
            value={buildingStructure.slice(BUILDING_STRUCTURE_OTHER_PREFIX.length)}
            onChange={(e) => setLocalBuildingStructure(`${BUILDING_STRUCTURE_OTHER_PREFIX}${e.target.value}` as BuildingStructure)}
            className="mt-2 w-full rounded-[10px] border border-border bg-white px-3 py-3 text-base text-ink"
          />
        ) : null}
      </Field>

      <SectionLabel>Visual inspection</SectionLabel>

      {/* v2 (W17): "Type of Structure (visual inspection)" removed — it repeated the structural type question above. */}
      <Field label={CENTER_BEAM_QUESTION}>
        <select
          value={centerBeam}
          onChange={(e) => setLocalCenterBeam(e.target.value as CenterBeam)}
          className="w-full rounded-[10px] border border-border bg-white px-3 py-3 text-base text-ink"
        >
          <option value="">Select an answer</option>
          {CENTER_BEAM_OPTIONS.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </Field>

      <Field label={ROOF_ACCESS_TYPE_QUESTION}>
        {roofAccessAtRoof ? (
          <p className="-mt-1 mb-1.5 text-[11.5px] text-ink-soft" data-testid="roof-access-from-roof">
            {site.roofAccessType === roofAccessAtRoof ? "Filled in from your answer at the Roof location." : `At the Roof location you answered "${roofAccessAtRoof}".`}
          </p>
        ) : null}
        <select
          value={site.roofAccessType}
          onChange={(e) => setSite({ ...site, roofAccessType: e.target.value as SiteChecks["roofAccessType"] })}
          className="w-full rounded-[10px] border border-border bg-white px-3 py-3 text-base text-ink"
        >
          <option value="">Select an answer</option>
          {ROOF_ACCESS_TYPE_OPTIONS.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </Field>

      <SectionLabel>Roof &amp; drainage</SectionLabel>

      <Field label={OVERFLOW_QUESTION}>
        <select
          value={site.overflowDisposal}
          onChange={(e) => setSite({ ...site, overflowDisposal: e.target.value as SiteChecks["overflowDisposal"] })}
          className="w-full rounded-[10px] border border-border bg-white px-3 py-3 text-base text-ink"
        >
          <option value="">Select an answer</option>
          {OVERFLOW_OPTIONS.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
        <p className="text-[11.5px] text-ink-soft leading-snug mt-1.5">{OVERFLOW_HINT}</p>
      </Field>

      <Field label={SITE_PHOTO_ROOF_CLEAN}>
        <select
          value={site.roofClean}
          onChange={(e) => setSite({ ...site, roofClean: e.target.value as SiteChecks["roofClean"] })}
          className="w-full rounded-[10px] border border-border bg-white px-3 py-3 text-base text-ink"
        >
          <option value="">Select an answer</option>
          {YES_NO_OPTIONS.map((o) => (
            <option key={o} value={o}>
              {o === "No" ? "No — take picture" : o}
            </option>
          ))}
        </select>
      </Field>
      {site.roofClean === "No" ? <ReviewPhotoField itemName={SITE_PHOTO_ROOF_CLEAN} required /> : null}

      <Field label={SITE_PHOTO_RAIN_SPOUTS}>
        <select
          value={site.rainSpoutsClear}
          onChange={(e) => setSite({ ...site, rainSpoutsClear: e.target.value as SiteChecks["rainSpoutsClear"] })}
          className="w-full rounded-[10px] border border-border bg-white px-3 py-3 text-base text-ink"
        >
          <option value="">Select an answer</option>
          {YES_NO_OPTIONS.map((o) => (
            <option key={o} value={o}>
              {o === "No" ? "No — take picture" : o}
            </option>
          ))}
        </select>
      </Field>
      {site.rainSpoutsClear === "No" ? <ReviewPhotoField itemName={SITE_PHOTO_RAIN_SPOUTS} required /> : null}

      {/* v2 (W27): Drilling & observation is answered while scoring a Roof location. */}
      {hasRoof && !isDrillingCheckComplete(drilling) ? (
        <p role="status" className="mb-4 rounded-lg bg-band-poor-tint px-3 py-2 text-[12.5px] leading-snug text-band-poor">
          Drilling &amp; observation is not answered yet: open a Roof location from the Floor level page and complete it there.
        </p>
      ) : null}

      <SectionLabel>Building and area features</SectionLabel>

      <Field label={RISK_FACTOR_QUESTION}>
        <div className="space-y-2">
          {RISK_FACTOR_OPTIONS.map((factor) => {
            const checked = site.riskFactors.includes(factor);
            return (
              <label key={factor} className="flex items-center gap-2.5 text-sm text-ink">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() =>
                    setSite({
                      ...site,
                      riskFactors: checked ? site.riskFactors.filter((f) => f !== factor) : [...site.riskFactors, factor],
                    })
                  }
                  className="h-5 w-5 shrink-0 accent-[var(--brand)]"
                />
                {factor}
              </label>
            );
          })}
          {site.riskFactors.includes(RISK_FACTOR_OTHER) ? (
            <input
              type="text"
              placeholder="Please specify"
              maxLength={500}
              value={site.riskFactorOther}
              onChange={(e) => setSite({ ...site, riskFactorOther: e.target.value })}
              className="w-full rounded-[10px] border border-border bg-white px-3 py-3 text-base text-ink"
            />
          ) : null}
        </div>
      </Field>

      <Field label="Major complaints or additional remarks">
        <textarea
          rows={3}
          placeholder="Anything not captured item-by-item"
          maxLength={5000}
          value={complaints}
          onChange={(e) => setLocalComplaints(e.target.value)}
          className="w-full rounded-[10px] border border-border bg-white px-3 py-3 text-base text-ink"
        />
      </Field>

      <label className="flex items-start gap-2.5 text-xs text-ink-soft leading-relaxed mt-2">
        <input
          type="checkbox"
          checked={oath}
          onChange={(e) => setOath(e.target.checked)}
          className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--brand)]"
        />
        {oathText(user?.name ?? "")}
      </label>

      {photosUploading > 0 ? (
        <p className="text-xs text-ink-faint mt-3">
          {photosUploading === 1 ? "1 photo is" : `${photosUploading} photos are`} still uploading — this finishes on its
          own, no need to wait on this screen.
        </p>
      ) : null}
      {state.lostPhotos ? (
        <p role="alert" className="text-xs text-band-poor mt-3">
          {state.lostPhotos === 1 ? "1 photo was" : `${state.lostPhotos} photos were`} lost from this phone when the survey was reopened (an app fault, now
          fixed). If you are still at the site you can retake them; otherwise just submit — each such item is recorded as
          &quot;photo lost&quot; and its rating is kept.
        </p>
      ) : null}
      {error ? <p className="text-xs text-band-poor mt-3">{error}</p> : null}

      {/* W50: a copy of this survey's photos on the phone, before they have uploaded. */}
      {draftPhotoCopies(state).length > 0 ? (
        <div className="mt-4 rounded-xl border border-border bg-card px-3.5 py-3">
          <p className="text-[12px] leading-snug text-ink-soft mb-2">
            Photos taken in the app are not in the phone&apos;s gallery until you save a copy. Copies go to Downloads, which the gallery shows.
          </p>
          <SavePhotosButton
            label={draftPhotoCopies(state).length === 1 ? "Save the photo to phone" : `Save all ${draftPhotoCopies(state).length} photos to phone`}
            copies={() => draftPhotoCopies(state)}
          />
        </div>
      ) : null}

      <BottomBar>
        <p className="text-[11px] text-ink-faint mb-1.5">
          Submission failing? Download a copy of everything scored so far — no connection needed.
        </p>
        <div className="flex gap-2.5 mb-2.5">
          <Button variant="ghost" className="flex-1" disabled={exporting !== null} onClick={() => exportAs("excel")}>
            <span className="inline-flex items-center justify-center gap-1.5">
              <FileSpreadsheet size={15} />
              {exporting === "excel" ? "Exporting…" : "Excel"}
            </span>
          </Button>
          <Button variant="ghost" className="flex-1" disabled={exporting !== null} onClick={() => exportAs("pdf")}>
            <span className="inline-flex items-center justify-center gap-1.5">
              <FileText size={15} />
              {exporting === "pdf" ? "Exporting…" : "PDF"}
            </span>
          </Button>
        </div>
        {/* W64: a campus in the R&M Plan 2026-27 also needs its BOQ. */}
        {state.school?.rmPlanned ? <RmPlanReminder className="mb-2.5" /> : null}
        <Button disabled={!canSubmit || photoSaving} onClick={submit}>
          {photoSaving ? "Saving photo…" : submitting ? "Submitting…" : "Submit survey"}
        </Button>
        {!canSubmit && !submitting && submitBlockers.length ? (
          <div className="mt-2 text-[11.5px] leading-snug text-band-poor" data-testid="submit-blockers">
            <span className="font-semibold">To submit: </span>
            {submitBlockers.join(" ")}
            {drillingIncomplete || drillingPhotoNeeded ? (
              <button type="button" onClick={() => router.push("/survey/locations")} className="ml-1 font-semibold underline">
                Go to locations
              </button>
            ) : null}
          </div>
        ) : null}
      </BottomBar>
    </ScreenShell>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <div className="text-xs font-semibold text-brand-deep uppercase tracking-wide mt-5 mb-2">{children}</div>;
}

function RecapRow({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between text-[13px] py-2 border-b border-border">
      <span className="text-ink-faint">{k}</span>
      <span>{v}</span>
    </div>
  );
}
