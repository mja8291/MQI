import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  OBSERVED_LABEL,
  RULING_LABEL,
  effectiveLevel,
  observedFromItems,
  observedFromPlan,
  pendingReview,
  rulingKind,
  rulingNote,
} from "@mqi/shared";
import type { ConsultantAssignment, ObservedSafety, Role, SafetyAssignResult, SafetyLevel, SafetyRuleResult, SafetyRuling, School, SchoolsResult, StructuralConsultant } from "@mqi/shared";
import type { DashboardData } from "@/lib/sheets/dashboard";
import { api } from "@/lib/api";
import { cacheSchools, getCachedSchools } from "@/lib/offline/db";

/**
 * W123: HOCO review of campuses' Unsafe status. A Verifier always has these tools; an Admin has them
 * with "HOCO consultation" switched on (kept on this phone). Everyone sees HOCO's rulings.
 */
const HOCO_KEY = "mqi-hoco-consultation";

export function useHocoMode(role: Role | undefined): { on: boolean; canSwitch: boolean; setOn: (v: boolean) => void } {
  const [adminOn, setAdminOn] = useState(() => {
    try {
      return localStorage.getItem(HOCO_KEY) === "1";
    } catch {
      return false;
    }
  });
  const setOn = (v: boolean) => {
    setAdminOn(v);
    try {
      localStorage.setItem(HOCO_KEY, v ? "1" : "0");
    } catch {
      // storage blocked: on for this visit only
    }
  };
  return { on: role === "VERIFIER" || (role === "ADMIN" && adminOn), canSwitch: role === "ADMIN", setOn };
}

/** Admins only: the HOCO consultation on/off button. */
export function HocoSwitch({ on, setOn }: { on: boolean; setOn: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      data-testid="hoco-switch"
      onClick={() => setOn(!on)}
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[12px] font-semibold ${on ? "border-[#7F1D1D] bg-[#FEF2F2] text-[#7F1D1D]" : "border-border bg-white text-ink-soft"}`}
    >
      <span className={`relative h-4 w-7 rounded-full ${on ? "bg-[#7F1D1D]" : "bg-border"}`}>
        <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${on ? "left-3.5" : "left-0.5"}`} />
      </span>
      HOCO consultation {on ? "on" : "off"}
    </button>
  );
}

/**
 * W125: the Structural Consultants and who is assigned where, shared by every ruling form on the
 * dashboard. An assignment shows at once (kept here) while the dashboard reloads behind it.
 */
interface ConsultantsState {
  consultants: StructuralConsultant[];
  assignments: Record<string, ConsultantAssignment>;
  assigned: (campusId: string, r: SafetyAssignResult) => void;
}
const ConsultantsContext = createContext<ConsultantsState>({ consultants: [], assignments: {}, assigned: () => undefined });
export const useConsultants = () => useContext(ConsultantsContext);

export function ConsultantsProvider({ data, onChanged, children }: { data: DashboardData; onChanged: () => void; children: ReactNode }) {
  const [consultants, setConsultants] = useState<StructuralConsultant[]>(data.consultants ?? []);
  const [assignments, setAssignments] = useState<Record<string, ConsultantAssignment>>(data.assignments ?? {});
  useEffect(() => {
    setConsultants(data.consultants ?? []);
    setAssignments(data.assignments ?? {});
  }, [data]);
  const value = useMemo<ConsultantsState>(
    () => ({
      consultants,
      assignments,
      assigned: (campusId, r) => {
        setConsultants(r.consultants);
        setAssignments((a) => {
          const next = { ...a };
          if (r.assignment) next[campusId] = r.assignment;
          else delete next[campusId];
          return next;
        });
        onChanged();
      },
    }),
    [consultants, assignments, onChanged],
  );
  return <ConsultantsContext.Provider value={value}>{children}</ConsultantsContext.Provider>;
}

const NEW_CONSULTANT = "__new__";

/** W125, step 1 of the review: assign a Structural Consultant from the list, or add a new one straight away. */
export function ConsultantStep({ campusId }: { campusId: string }) {
  const { consultants, assignments, assigned } = useConsultants();
  const current = assignments[campusId];
  const [choice, setChoice] = useState<string>(current?.consultant ?? (consultants.length ? "" : NEW_CONSULTANT));
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const adding = choice === NEW_CONSULTANT;
  const send = (consultant: string) => {
    setBusy(true);
    setError("");
    api<SafetyAssignResult>("safety.assign", { campusId, consultant })
      .then((r) => {
        assigned(campusId, r);
        setChoice(r.assignment?.consultant ?? (r.consultants.length ? "" : NEW_CONSULTANT));
        setName("");
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Couldn't save right now. Check the connection."))
      .finally(() => setBusy(false));
  };
  const assign = () => {
    if (adding) {
      if (name.trim().length < 3) return setError("Write the consultant's full name.");
      return send(name.trim());
    }
    if (!choice) return setError("Pick a consultant, or add a new one.");
    send(choice);
  };
  const changed = adding || choice !== (current?.consultant ?? "");
  return (
    <div data-testid="consultant-step" className="mb-3 rounded-lg border border-border bg-white p-2.5">
      <div className="mb-1 text-[11.5px] font-semibold text-brand-deep">Step 1 · Structural Consultant</div>
      {current ? (
        <div data-testid="consultant-assigned" className="mb-1.5 text-[11.5px] text-ink-soft">
          Assigned: <b className="text-ink">{current.consultant}</b>
          <span className="text-ink-faint"> ({[current.by, when(current.at)].filter(Boolean).join(", ")})</span>
        </div>
      ) : (
        <div className="mb-1.5 text-[11.5px] text-[#93370D]">No consultant assigned yet.</div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Structural Consultant"
          value={choice}
          onChange={(e) => (setChoice(e.target.value), setError(""))}
          className="min-w-[12rem] flex-1 rounded-lg border border-border bg-white px-2 py-1.5 text-[12.5px] text-ink"
        >
          <option value="">Choose a consultant…</option>
          {consultants.map((c) => (
            <option key={c.name} value={c.name}>
              {c.name}
            </option>
          ))}
          <option value={NEW_CONSULTANT}>+ Add a new consultant</option>
        </select>
        {!adding ? (
          <button type="button" disabled={busy || !changed} onClick={assign} className="rounded-lg bg-brand px-3 py-1.5 text-[12.5px] font-semibold text-white disabled:opacity-50">
            {busy ? "Saving…" : current ? "Change consultant" : "Assign"}
          </button>
        ) : null}
        {current && !adding ? (
          <button type="button" disabled={busy} onClick={() => send("")} className="text-[12px] text-ink-soft underline">
            Remove
          </button>
        ) : null}
      </div>
      {adding ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <input
            aria-label="New consultant name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            placeholder="Consultant or firm name"
            className="min-w-[10rem] flex-1 rounded-lg border border-border bg-white px-2.5 py-1.5 text-[12.5px]"
          />
          <button type="button" disabled={busy} onClick={assign} className="rounded-lg bg-brand px-3 py-1.5 text-[12.5px] font-semibold text-white disabled:opacity-50">
            {busy ? "Saving…" : "Add and assign"}
          </button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="mt-1.5 text-[12px] font-semibold text-band-poor">
          {error}
        </p>
      ) : null}
    </div>
  );
}

const LEVEL_STYLE: Record<"critical" | "partial" | "unsafe" | "safe", string> = {
  critical: "bg-[#7F1D1D] text-white",
  partial: "bg-[#D97706] text-white",
  unsafe: "bg-[#B42318] text-white",
  safe: "bg-band-good text-white",
};
/** A ruled-out or downgraded campus: the highlighter subsides to a mild colour. */
const MILD_STYLE: Record<"critical" | "partial" | "unsafe" | "safe", string> = {
  critical: "bg-[#FEF3F2] text-[#912018] border border-[#FDA29B]",
  partial: "bg-[#FFFAEB] text-[#B54708] border border-[#FEC84B]",
  unsafe: "bg-[#FEF3F2] text-[#912018] border border-[#FDA29B]",
  safe: "bg-[#ECFDF3] text-[#027A48] border border-[#A6F4C5]",
};
const LEVEL_TEXT: Record<"critical" | "partial" | "unsafe" | "safe", string> = {
  critical: "Critically Unsafe",
  partial: "Partially Unsafe",
  unsafe: "Unsafe",
  safe: "Safe",
};

/** The status badge: HOCO's ruling where there is one (mild when it lowered the observation), else the observation. */
export function StatusBadge({ observed, ruling }: { observed: ObservedSafety; ruling?: SafetyRuling }) {
  const level = effectiveLevel(observed, ruling);
  const key = level ?? "safe";
  const mild = ruling ? rulingKind(ruling) === "downgraded" : false;
  if (!ruling && observed === "none") return null;
  // W127: a survey's Critically Unsafe without HOCO's ruling is "to be verified" (outlined).
  if (!ruling && key === "critical")
    return (
      <span data-testid="safety-badge" className="text-[10.5px] font-bold px-2 py-0.5 rounded-full shrink-0 whitespace-nowrap border border-[#7F1D1D] bg-white text-[#7F1D1D]">
        Critically Unsafe · to be verified
      </span>
    );
  return (
    <span
      data-testid="safety-badge"
      title={ruling ? rulingNote(ruling) : undefined}
      className={`text-[10.5px] font-bold px-2 py-0.5 rounded-full shrink-0 whitespace-nowrap ${mild ? MILD_STYLE[key] : LEVEL_STYLE[key]}`}
    >
      {LEVEL_TEXT[key]}
      {ruling ? " · HOCO" : ""}
    </span>
  );
}

const when = (iso: string) => (iso ? new Date(iso).toLocaleDateString([], { dateStyle: "medium" }) : "");

/** "Ruled out by HOCO: <remark> (name, date)", in a muted line. */
export function RulingNote({ ruling }: { ruling: SafetyRuling }) {
  const kind = rulingKind(ruling);
  return (
    <div data-testid="ruling-note" className={`text-[11px] leading-snug ${kind === "downgraded" ? "text-ink-soft" : "text-[#912018] font-semibold"}`}>
      <span className="font-semibold">{rulingNote(ruling)}</span>
      {ruling.remark ? `: ${ruling.remark}` : ""}
      {ruling.consultant ? <span className="font-normal text-ink-soft"> · Structural Consultant: {ruling.consultant}</span> : null}
      <span className="text-ink-faint font-normal">
        {" "}
        ({[ruling.by, when(ruling.at)].filter(Boolean).join(", ")})
      </span>
    </div>
  );
}

export function PendingChip() {
  return (
    <span data-testid="pending-review" className="inline-block rounded-full bg-[#FEF0C7] px-2 py-0.5 text-[10.5px] font-bold text-[#93370D]">
      Pending HOCO review
    </span>
  );
}

/** The Verifier's form: rule Critically Unsafe / Partially Unsafe / Safe with a remark, or withdraw. */
export function RulingForm({
  campusId,
  name,
  observed,
  ruling,
  onDone,
  onCancel,
}: {
  campusId: string;
  name: string;
  observed: ObservedSafety;
  ruling?: SafetyRuling;
  onDone: () => void;
  onCancel: () => void;
}) {
  const start = ruling?.status ?? (observed === "critical" || observed === "partial" || observed === "safe" ? observed : "critical");
  const [status, setStatus] = useState<"critical" | "partial" | "safe">(start);
  const [remark, setRemark] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = (s: "critical" | "partial" | "safe" | "withdraw") => {
    if (s !== "withdraw" && remark.trim().length < 3) {
      setError("Write HOCO's remark (a few words on why).");
      return;
    }
    setBusy(true);
    setError("");
    api<SafetyRuleResult>("safety.rule", { campusId, status: s, remark: remark.trim() })
      .then(() => onDone())
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Couldn't save right now. Check the connection."))
      .finally(() => setBusy(false));
  };
  return (
    <div data-testid="ruling-form" className="my-2 rounded-lg border border-border bg-surface/40 p-3 text-[12.5px]">
      <div className="mb-1 font-semibold text-brand-deep">HOCO ruling · {name}</div>
      <div className="mb-2 text-[11.5px] text-ink-soft">
        Observed: <b>{OBSERVED_LABEL[observed]}</b>
        {ruling ? (
          <>
            {" "}
            · In force: <b>{RULING_LABEL[ruling.status]}</b>
          </>
        ) : null}
      </div>
      <ConsultantStep campusId={campusId} />
      <div className="mb-1 text-[11.5px] font-semibold text-brand-deep">Step 2 · HOCO ruling</div>
      <fieldset className="mb-2 flex flex-wrap gap-2">
        <legend className="sr-only">Ruling</legend>
        {(["critical", "partial", "safe"] as const).map((s) => (
          <label key={s} className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 ${status === s ? "border-brand bg-brand-tint" : "border-border bg-white"}`}>
            <input type="radio" name={`ruling-${campusId}`} value={s} checked={status === s} onChange={() => setStatus(s)} />
            {RULING_LABEL[s]}
          </label>
        ))}
      </fieldset>
      <textarea
        aria-label="HOCO remark"
        value={remark}
        onChange={(e) => setRemark(e.target.value)}
        maxLength={500}
        rows={2}
        placeholder="Remark (why), e.g. slab checked by structural engineer, no risk"
        className="mb-2 w-full rounded-lg border border-border bg-white px-2.5 py-2 text-[13px]"
      />
      {error ? (
        <p role="alert" className="mb-2 text-[12px] font-semibold text-band-poor">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => send(status)} className="rounded-lg bg-brand px-3.5 py-2 font-semibold text-white disabled:opacity-60">
          {busy ? "Saving…" : "Save ruling"}
        </button>
        {ruling ? (
          <button type="button" disabled={busy} onClick={() => send("withdraw")} className="rounded-lg border border-border bg-white px-3.5 py-2 font-semibold text-ink-soft">
            Withdraw ruling
          </button>
        ) : null}
        <button type="button" disabled={busy} onClick={onCancel} className="rounded-lg px-3 py-2 text-ink-soft underline">
          Cancel
        </button>
      </div>
    </div>
  );
}

type Source = "app" | "plan" | "exempt" | "none";
interface Candidate {
  campusId: string;
  name: string;
  region: string;
  source: Source;
  observed: ObservedSafety;
  ruling?: SafetyRuling;
  detail: string;
}
const SOURCE_LABEL: Record<Source, string> = { app: "App survey", plan: "Done without App", exempt: "Exempted, not surveyed", none: "Not surveyed" };

/** Every campus HOCO can review: App surveys, the plan's Done without App campuses, and those HOCO marked without a survey. */
export function reviewCandidates(data: DashboardData): Candidate[] {
  const rulings = data.rulings ?? {};
  const out = new Map<string, Candidate>();
  for (const s of data.schools) {
    out.set(s.schoolId, {
      campusId: s.schoolId,
      name: s.name,
      region: s.region,
      source: "app",
      observed: observedFromItems(s.unsafeItems),
      ruling: s.ruling ?? rulings[s.schoolId],
      detail: s.unsafeItems?.length ? `Unsafe: ${s.unsafeItems.join(", ")}` : "",
    });
  }
  for (const c of data.doneWithoutAppCampuses ?? []) {
    if (!c.campusId || out.has(c.campusId)) continue;
    out.set(c.campusId, {
      campusId: c.campusId,
      name: c.name,
      region: c.region,
      source: "plan",
      observed: observedFromPlan(c.assessment),
      ruling: rulings[c.campusId],
      detail: c.assessment ? `Checked before the App: ${c.assessment}` : "",
    });
  }
  // W126: exempted campuses (PSSP/PSRP, Last 5 yr) are listed too: HOCO may mark them Unsafe directly.
  for (const c of data.exemptedCampuses ?? []) {
    if (!c.campusId || out.has(c.campusId)) continue;
    const ruling = rulings[c.campusId];
    out.set(c.campusId, {
      campusId: c.campusId,
      name: c.name,
      region: c.region,
      source: "exempt",
      observed: "none",
      ruling,
      detail: `Exempted (${c.category === "PSSP/PSRP Deduction" ? "PSSP/PSRP" : "last 5 years"})${ruling ? " · MQI App survey pending" : ""}`,
    });
  }
  for (const r of Object.values(rulings)) {
    if (out.has(r.campusId)) continue;
    out.set(r.campusId, { campusId: r.campusId, name: r.name, region: r.region, source: "none", observed: "none", ruling: r, detail: "MQI App survey pending" });
  }
  return [...out.values()];
}

/** Campuses HOCO marked Unsafe before any survey: listed for everyone as "MQI App survey pending". */
export function HocoMarkedNotSurveyed({ data, region }: { data: DashboardData; region: string }) {
  const list = reviewCandidates(data).filter((c) => (c.source === "none" || c.source === "exempt") && effectiveLevel(c.observed, c.ruling) !== null && (!region || c.region === region));
  if (!list.length) return null;
  return (
    <section data-testid="hoco-not-surveyed" className="mt-5">
      <div className="mb-2">
        <div className="text-xs font-semibold text-brand-deep uppercase tracking-wide">Marked Unsafe by HOCO · MQI App survey pending</div>
        <div className="text-[11px] text-ink-faint">{list.length} campus{list.length === 1 ? "" : "es"}, counted Unsafe in the budget; the MQI score follows the survey</div>
      </div>
      {list.map((c) => (
        <div key={c.campusId} className="flex items-center gap-2.5 border-b border-border py-2.5">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold leading-snug">{c.name}</div>
            <div className="text-[11px] text-ink-faint">
              {c.region} · Campus ID {c.campusId} · {c.source === "exempt" ? "Exempted · " : ""}MQI App survey pending
            </div>
            {c.ruling ? <RulingNote ruling={c.ruling} /> : null}
          </div>
          <StatusBadge observed={c.observed} ruling={c.ruling} />
        </div>
      ))}
    </section>
  );
}

type TypeFilter = "all" | "critical" | "partial" | "unsafe" | "safe";
type ReviewFilter = "all" | "pending" | "ruled" | "confirmed" | "downgraded" | "upgraded" | "added" | "none";
const PAGE = 30;

const levelKey = (l: SafetyLevel): Exclude<TypeFilter, "all"> => l ?? "safe";

/** W123: the Verifier's review list with its own filters (Unsafe type, review status, source), and adding a campus not surveyed. */
export function HocoReviewPanel({ data, region, onChanged }: { data: DashboardData; region: string; onChanged: () => void }) {
  const [type, setType] = useState<TypeFilter>("all");
  const [review, setReview] = useState<ReviewFilter>("pending");
  const [source, setSource] = useState<"all" | Source>("all");
  const [consultant, setConsultant] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const { consultants, assignments } = useConsultants();
  const all = useMemo(() => reviewCandidates(data), [data]);
  const inRegion = all.filter((c) => !region || c.region === region);
  const pendingCount = inRegion.filter((c) => pendingReview(c.observed, c.ruling)).length;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const reviewOf = (c: Candidate): Exclude<ReviewFilter, "all" | "ruled"> =>
    c.ruling ? rulingKind(c.ruling) : pendingReview(c.observed, c.ruling) ? "pending" : "none";
  const listed = inRegion
    .filter((c) => type === "all" || levelKey(effectiveLevel(c.observed, c.ruling)) === type)
    .filter((c) => review === "all" || (review === "ruled" ? Boolean(c.ruling) : reviewOf(c) === review))
    .filter((c) => source === "all" || c.source === source)
    .filter((c) => consultant === "all" || (consultant === "" ? !assignments[c.campusId] : assignments[c.campusId]?.consultant === consultant))
    .filter((c) => !words.length || words.every((w) => `${c.name} ${c.campusId} ${c.region}`.toLowerCase().includes(w)))
    .sort((a, b) => Number(pendingReview(b.observed, b.ruling)) - Number(pendingReview(a.observed, a.ruling)) || a.name.localeCompare(b.name));
  const done = () => {
    setOpen(null);
    onChanged();
  };
  const select = "rounded-lg border border-border bg-white px-2 py-1.5 text-[12.5px] text-ink";

  return (
    <section data-testid="hoco-review" className="mt-5 rounded-xl border border-[#FDA29B] bg-[#FFFBFA] p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-[#7F1D1D]">HOCO safety review</div>
        <span data-testid="pending-count" className="rounded-full bg-[#7F1D1D] px-2 py-0.5 text-[11px] font-bold text-white">
          {pendingCount} Critically Unsafe pending review
        </span>
      </div>
      <div className="mb-2 flex flex-wrap gap-2" role="group" aria-label="HOCO review filters">
        <select aria-label="Unsafe type" value={type} onChange={(e) => (setType(e.target.value as TypeFilter), setShown(PAGE))} className={select}>
          <option value="all">Every status</option>
          <option value="critical">Critically Unsafe</option>
          <option value="partial">Partially Unsafe</option>
          <option value="unsafe">Unsafe (level not recorded)</option>
          <option value="safe">Safe</option>
        </select>
        <select aria-label="Review status" value={review} onChange={(e) => (setReview(e.target.value as ReviewFilter), setShown(PAGE))} className={select}>
          <option value="pending">Pending review</option>
          <option value="ruled">Ruled by HOCO (any)</option>
          <option value="confirmed">Confirmed by HOCO</option>
          <option value="downgraded">Downgraded / ruled out</option>
          <option value="upgraded">Raised by HOCO</option>
          <option value="added">Added by HOCO (not surveyed)</option>
          <option value="none">No review needed</option>
          <option value="all">Every review status</option>
        </select>
        <select aria-label="Source" value={source} onChange={(e) => (setSource(e.target.value as "all" | Source), setShown(PAGE))} className={select}>
          <option value="all">Every source</option>
          <option value="app">App survey</option>
          <option value="plan">Done without App</option>
          <option value="exempt">Exempted, not surveyed</option>
          <option value="none">Not surveyed</option>
        </select>
        <select aria-label="Consultant filter" value={consultant} onChange={(e) => (setConsultant(e.target.value), setShown(PAGE))} className={select}>
          <option value="all">Every consultant</option>
          <option value="">No consultant assigned</option>
          {consultants.map((c) => (
            <option key={c.name} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search campus or ID"
          aria-label="Search review list"
          className="min-w-[10rem] flex-1 rounded-lg border border-border bg-white px-2.5 py-1.5 text-[12.5px]"
        />
      </div>
      <div className="mb-1 text-[11px] text-ink-faint">{listed.length} shown</div>
      {listed.length === 0 ? <p className="py-2 text-[12px] text-ink-faint">No campus matches these filters.</p> : null}
      {listed.slice(0, shown).map((c) => (
        <div key={c.campusId} data-testid="review-row" className="border-b border-border py-2">
          <div className="flex items-start gap-2.5">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold leading-snug">{c.name}</div>
              <div className="text-[11px] text-ink-faint">
                {c.region} · {c.campusId} · {SOURCE_LABEL[c.source]} · observed {OBSERVED_LABEL[c.observed]}
              </div>
              {assignments[c.campusId] ? (
                <div data-testid="row-consultant" className="text-[11px] text-ink-soft">
                  Structural Consultant: <b>{assignments[c.campusId]?.consultant}</b>
                </div>
              ) : null}
              {c.detail ? <div className={`text-[11px] ${c.ruling && rulingKind(c.ruling) === "downgraded" ? "text-ink-faint" : "text-band-poor font-semibold"}`}>{c.detail}</div> : null}
              {c.ruling ? <RulingNote ruling={c.ruling} /> : pendingReview(c.observed) ? <PendingChip /> : null}
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <StatusBadge observed={c.observed} ruling={c.ruling} />
              <button type="button" onClick={() => setOpen(open === c.campusId ? null : c.campusId)} className="text-[12px] font-semibold text-brand-deep underline">
                {open === c.campusId ? "Close" : c.ruling ? "Change ruling" : "Review"}
              </button>
            </div>
          </div>
          {open === c.campusId ? <RulingForm campusId={c.campusId} name={c.name} observed={c.observed} ruling={c.ruling} onDone={done} onCancel={() => setOpen(null)} /> : null}
        </div>
      ))}
      {listed.length > shown ? (
        <button type="button" onClick={() => setShown((n) => n + PAGE)} className="mt-2 text-[12px] font-semibold text-brand-deep underline">
          Show more ({listed.length - shown} more)
        </button>
      ) : null}
      <AddCampus known={new Set(all.map((c) => c.campusId))} onChanged={onChanged} />
    </section>
  );
}

/** A campus not surveyed yet, marked Unsafe directly; the later survey completes its MQI evaluation. */
function AddCampus({ known, onChanged }: { known: ReadonlySet<string>; onChanged: () => void }) {
  const [schools, setSchools] = useState<School[]>([]);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    void getCachedSchools().then((cached) => cached && setSchools((s) => (s.length ? s : cached)));
    api<SchoolsResult>("schools.list")
      .then((r) => {
        if (r.schools?.length) {
          setSchools(r.schools);
          void cacheSchools(r.schools);
        }
      })
      .catch(() => undefined);
  }, []);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = words.length
    ? schools.filter((s) => !known.has(s.schoolId) && words.every((w) => `${s.name} ${s.schoolId} ${s.region ?? ""} ${(s.otherNames ?? []).join(" ")}`.toLowerCase().includes(w))).slice(0, 8)
    : [];
  return (
    <div className="mt-3 border-t border-dashed border-border pt-3">
      <div className="mb-1 text-[12px] font-semibold text-brand-deep">Mark a campus not surveyed yet as Unsafe</div>
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Find the campus by name or Campus ID"
        aria-label="Find a campus to mark Unsafe"
        className="w-full rounded-lg border border-border bg-white px-2.5 py-2 text-[13px]"
      />
      {words.length && !matches.length ? <p className="mt-1 text-[11.5px] text-ink-faint">No campus not yet reviewed matches.</p> : null}
      {matches.map((s) => (
        <div key={s.schoolId} className="border-b border-border py-2">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1 text-[12.5px]">
              <b>{s.name}</b> <span className="text-ink-faint">· {s.region} · {s.schoolId}</span>
            </div>
            <button type="button" onClick={() => setOpen(open === s.schoolId ? null : s.schoolId)} className="text-[12px] font-semibold text-brand-deep underline">
              {open === s.schoolId ? "Close" : "Mark Unsafe"}
            </button>
          </div>
          {open === s.schoolId ? (
            <RulingForm
              campusId={s.schoolId}
              name={s.name}
              observed="none"
              onDone={() => {
                setOpen(null);
                setQuery("");
                onChanged();
              }}
              onCancel={() => setOpen(null)}
            />
          ) : null}
        </div>
      ))}
    </div>
  );
}
