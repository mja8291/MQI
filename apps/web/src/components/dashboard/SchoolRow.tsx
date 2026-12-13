import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { BAND_COLOR } from "@/lib/scoring";
import { observedFromItems, pendingReview, ratingBand, rulingKind, unsafeLevel } from "@mqi/shared";
import type { SafetyRuling } from "@mqi/shared";
import { PendingChip, RulingForm, RulingNote, StatusBadge, useConsultants } from "./HocoReview";
import { UnsafePhotos } from "./UnsafePhotos";
import type { CapturedSchool } from "@/lib/data/mock-dashboard";
import { downloadSurveyExcel, downloadSurveyMinorPdf, downloadSurveyPdf, reportJobKey } from "@/lib/export/submitted";
import { isRunning, useJobRunning } from "@/lib/export/jobs";

const BAND_TINT: Record<string, string> = {
  Excellent: "var(--brand-tint)",
  Good: "var(--brand-tint)",
  Average: "var(--band-average-tint)",
  Poor: "var(--band-poor-tint)",
};

/**
 * W67: two small labelled boxes, XLS above PDF, each its own tap area (Excel green, PDF red),
 * showing "…" while that file is being made.
 */
function Downloads({ surveyId, name }: { surveyId: string; name: string }) {
  // W124: each button is its own report: tapping it again while that report is being made does nothing,
  // and the other buttons still work (each report gets its own progress bar under the Online tag).
  const xls = useJobRunning(reportJobKey("xls", surveyId));
  const pdf = useJobRunning(reportJobKey("pdf", surveyId));
  const min = useJobRunning(reportJobKey("min", surveyId));
  const run = (kind: "xls" | "pdf" | "min") => {
    if (isRunning(reportJobKey(kind, surveyId))) return;
    void (kind === "xls" ? downloadSurveyExcel(surveyId, name) : kind === "pdf" ? downloadSurveyPdf(surveyId, name) : downloadSurveyMinorPdf(surveyId, name)).catch(() => undefined);
  };
  const box = "h-[26px] w-11 rounded-md border text-[10.5px] font-bold tracking-wide flex items-center justify-center aria-disabled:opacity-60";
  return (
    <span className="flex flex-col gap-1 shrink-0">
      <button
        type="button"
        onClick={() => run("xls")}
        aria-disabled={xls}
        aria-label={`Export ${name} as Excel`}
        className={`${box} border-[#16A34A] text-[#15803D] bg-[#F0FDF4]`}
      >
        {xls ? "…" : "XLS"}
      </button>
      <button
        type="button"
        onClick={() => run("pdf")}
        aria-disabled={pdf}
        aria-label={`Export ${name} as PDF`}
        className={`${box} border-[#DC2626] text-[#B91C1C] bg-[#FEF2F2]`}
      >
        {pdf ? "…" : "PDF"}
      </button>
      {/* W70: the principal's report of minor items rated Poor or Very Poor. */}
      <button
        type="button"
        onClick={() => run("min")}
        aria-disabled={min}
        aria-label={`Minor items report for ${name} (for the Principal)`}
        title="Minor items report for the Principal"
        className={`${box} border-[#D97706] text-[#92400E] bg-[#FFFBEB]`}
      >
        {min ? "…" : "MIN"}
      </button>
    </span>
  );
}

/**
 * W68: the campus's Major (Engineering) and Minor (school-maintained, *) scores. Always shown on a
 * wide screen; on a phone, behind a tap so the row stays short.
 */
function MajorMinor({ major, minor, open }: { major: number | null; minor: number | null; open: boolean }) {
  const part = (label: string, v: number | null) => (
    <span>
      {label}{" "}
      <b style={{ color: v === null ? undefined : BAND_COLOR[ratingBand(v)!] }}>{v === null ? "—" : `${Math.round(v)}%`}</b>
    </span>
  );
  return (
    <div data-testid="major-minor-row" className={`${open ? "flex" : "hidden"} md:flex gap-3 mt-0.5 text-[11px] text-ink-soft`}>
      {part("Major", major)}
      {part("Minor *", minor)}
    </div>
  );
}

/** W67: the score and Safe/Unsafe, one above the other, so the campus name gets the width. */
function ScoreStack({ overall, band, unsafeItems, ruling }: { overall: number; band: string; unsafeItems?: string[]; ruling?: SafetyRuling }) {
  return (
    <span data-testid="score-stack" className="flex flex-col items-center gap-1 shrink-0">
      <span
        className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap"
        style={{ background: BAND_TINT[band], color: BAND_COLOR[band as keyof typeof BAND_COLOR] }}
      >
        {Math.round(overall)}% · {band}
      </span>
      {/* W123: HOCO's ruling, where there is one, is the status shown (mild when it ruled the Unsafe out). */}
      {ruling ? <StatusBadge observed={observedFromItems(unsafeItems)} ruling={ruling} /> : <SafetyBadge items={unsafeItems} />}
    </span>
  );
}

/** v2 (W56): a survey with any item marked Unsafe (Wall Unsafe alone excepted) shows in red as Unsafe. */
/** v2 (W65): Safe or Unsafe beside the MQI score, green or red. */
function SafetyBadge({ items }: { items?: string[] }) {
  // W74: Critically Unsafe (dark red) / Partially Unsafe (orange) / Safe.
  const level = unsafeLevel(items);
  const unsafe = level !== null;
  // W127: Critically Unsafe is final only when HOCO verifies it; until then "to be verified", outlined.
  if (level === "critical")
    return (
      <span
        data-testid="to-be-verified"
        title={`Unsafe: ${items!.join(", ")}. Critically Unsafe to be verified by HOCO.`}
        className="text-[10.5px] font-bold px-2 py-0.5 rounded-full shrink-0 whitespace-nowrap border border-[#7F1D1D] bg-white text-[#7F1D1D]"
      >
        Critically Unsafe · to be verified
      </span>
    );
  return (
    <span
      title={unsafe ? `Unsafe: ${items!.join(", ")}` : "No unsafe item"}
      className={`text-[10.5px] font-bold px-2 py-0.5 rounded-full shrink-0 text-white whitespace-nowrap ${level === "partial" ? "bg-[#D97706]" : "bg-band-good"}`}
    >
      {level === "partial" ? "Partially Unsafe" : "Safe"}
    </span>
  );
}

/** v2 (W65): the unsafe reasons in red, two lines at most until "more" is tapped. */
function UnsafeReasons({ items, muted }: { items?: string[]; /** W123: ruled out or downgraded by HOCO: kept on record, in a mild colour. */ muted?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!items?.length) return null;
  const text = items.join(", ");
  return (
    <div data-testid="unsafe-reasons" className={`text-[11px] leading-snug ${muted ? "text-ink-faint" : "font-semibold text-band-poor"}`}>
      <span className={open ? "" : "line-clamp-2"}>Unsafe: {text}</span>
      {text.length > 70 ? (
        <button type="button" onClick={() => setOpen((o) => !o)} className="underline font-semibold">
          {open ? "less" : "more"}
        </button>
      ) : null}
    </div>
  );
}

const when = (iso: string) =>
  iso
    ? new Date(iso).toLocaleString([], {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "—";

export function SchoolRow({
  school,
  reviewMode,
  photos,
  onRuled,
}: {
  school: CapturedSchool;
  /** W123: Verifier, or Admin with HOCO consultation on. */ reviewMode?: boolean;
  /** W129: HOCO and Admins see the photos of the Unsafe items. */ photos?: boolean;
  onRuled?: () => void;
}) {
  const { assignments } = useConsultants();
  const consultant = assignments[school.schoolId]?.consultant;
  // W53: a campus surveyed more than once lists every survey, not only the latest.
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const observed = observedFromItems(school.unsafeItems);
  const ruling = school.ruling;
  const pending = pendingReview(observed, ruling);
  const others = school.earlier ?? [];
  return (
    <div data-testid="review-row" className="border-b border-border">
      <div className="flex items-center gap-2.5 py-2.5">
        <div className="flex-1 min-w-0">
          {/* W68: on a phone, tapping the campus shows its Major/Minor scores. */}
          <button
            type="button"
            onClick={() => setDetails((d) => !d)}
            aria-expanded={details}
            className="block w-full text-left md:pointer-events-none"
          >
            <span className="block text-[13px] font-semibold leading-snug line-clamp-2 break-words">{school.name}</span>
          </button>
          <div className="text-[11px] text-ink-faint">
            {school.region} · {school.area} · {when(school.date)}
            {school.submittedBy ? ` · ${school.submittedBy}` : ""}
          </div>
          {others.length ? (
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              className="mt-0.5 inline-flex items-center gap-1 text-[11.5px] font-semibold text-brand-deep"
            >
              {others.length + 1} surveys of this campus
              <ChevronDown size={13} className={open ? "rotate-180" : ""} />
            </button>
          ) : null}
          <MajorMinor major={school.major} minor={school.minor} open={details} />
          <UnsafeReasons items={school.unsafeItems} muted={ruling ? rulingKind(ruling) === "downgraded" : false} />
          {ruling ? <RulingNote ruling={ruling} /> : null}
          {reviewMode && consultant ? (
            <div data-testid="row-consultant" className="text-[11px] text-ink-soft">
              Structural Consultant: <b>{consultant}</b>
            </div>
          ) : null}
          {photos && school.surveyId && school.unsafeItems?.length ? <UnsafePhotos surveyId={school.surveyId} name={school.name} /> : null}
          {reviewMode ? (
            <div className="mt-0.5 flex flex-wrap items-center gap-2">
              {pending ? <PendingChip /> : null}
              <button type="button" onClick={() => setReviewing((v) => !v)} className="text-[11.5px] font-semibold text-brand-deep underline">
                {reviewing ? "Close" : ruling ? "Change ruling" : "Review"}
              </button>
            </div>
          ) : null}
        </div>
        <ScoreStack overall={school.overall} band={school.band} unsafeItems={school.unsafeItems} ruling={ruling} />
        {school.surveyId ? (
          <Downloads surveyId={school.surveyId} name={school.name} />
        ) : null}
      </div>
      {reviewMode && reviewing ? (
        <RulingForm
          campusId={school.schoolId}
          name={school.name}
          observed={observed}
          ruling={ruling}
          onDone={() => {
            setReviewing(false);
            onRuled?.();
          }}
          onCancel={() => setReviewing(false)}
        />
      ) : null}
      {open
        ? others.map((e) => (
            <div
              key={e.surveyId}
              className="flex items-center gap-2.5 py-2 pl-3 border-t border-dashed border-border"
            >
              <div className="flex-1 min-w-0 text-[11.5px] text-ink-soft">
                {when(e.date)}
                {e.submittedBy ? ` · ${e.submittedBy}` : ""}
                <UnsafeReasons items={e.unsafeItems} />
              </div>
              <ScoreStack overall={e.overall} band={e.band} unsafeItems={e.unsafeItems} />
              <Downloads
                surveyId={e.surveyId}
                name={`${school.name} (${when(e.date)})`}
              />
            </div>
          ))
        : null}
    </div>
  );
}
