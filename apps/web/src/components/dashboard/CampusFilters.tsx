import { effectiveLevel } from "@mqi/shared";
import type { Candidate } from "@/components/dashboard/HocoReview";

/**
 * W136: slicers on the campus list for everyone outside HOCO review: the safety status (with HOCO's
 * verification), the surveyor and the area. The Region filter at the top and the rating chips still apply.
 */
export type SafetyKey = "unsafe" | "criticalVerified" | "criticalUnverified" | "partial" | "unrecorded" | "safe";
export interface ListFilters {
  safety: "all" | SafetyKey;
  surveyor: string;
  area: string;
}
export const LIST_FILTERS: ListFilters = { safety: "all", surveyor: "all", area: "all" };

export function safetyKey(c: Pick<Candidate, "observed" | "ruling">): Exclude<SafetyKey, "unsafe"> {
  const level = effectiveLevel(c.observed, c.ruling);
  if (level === "critical") return c.ruling ? "criticalVerified" : "criticalUnverified";
  if (level === "partial") return "partial";
  if (level === "unsafe") return "unrecorded";
  return "safe";
}

export function listMatch(c: Candidate, school: { submittedBy?: string; area: string } | undefined, f: ListFilters): boolean {
  const key = safetyKey(c);
  return (
    (f.safety === "all" || (f.safety === "unsafe" ? key !== "safe" : key === f.safety)) &&
    (f.surveyor === "all" || (school?.submittedBy ?? "") === f.surveyor) &&
    (f.area === "all" || (school?.area ?? "") === f.area)
  );
}

export function CampusFilters({
  filters,
  setFilters,
  surveyors,
  areas,
}: {
  filters: ListFilters;
  setFilters: (f: ListFilters) => void;
  surveyors: string[];
  areas: string[];
}) {
  const set = (p: Partial<ListFilters>) => setFilters({ ...filters, ...p });
  const select = "rounded-lg border border-border bg-white px-2 py-1.5 text-[12.5px] text-ink max-w-[14rem]";
  const active = filters.safety !== "all" || filters.surveyor !== "all" || filters.area !== "all";
  return (
    <section data-testid="campus-filters" className="mt-5 rounded-xl border border-border bg-card p-3">
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-brand-deep">Filters</div>
      <div className="mb-1.5 text-[11px] text-ink-faint">These apply to the campus list below, with the Region filter, the rating chips and the search.</div>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Campus filters">
        <select aria-label="Safety status" value={filters.safety} onChange={(e) => set({ safety: e.target.value as ListFilters["safety"] })} className={select}>
          <option value="all">Every safety status</option>
          <option value="unsafe">Any Unsafe</option>
          <option value="criticalVerified">Critically Unsafe (HOCO verified)</option>
          <option value="criticalUnverified">Critically Unsafe (to be verified)</option>
          <option value="partial">Partially Unsafe</option>
          <option value="unrecorded">Unsafe (level not recorded)</option>
          <option value="safe">Safe</option>
        </select>
        <select aria-label="Surveyor" value={filters.surveyor} onChange={(e) => set({ surveyor: e.target.value })} className={select}>
          <option value="all">Every surveyor</option>
          {surveyors.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select aria-label="Area" value={filters.area} onChange={(e) => set({ area: e.target.value })} className={select}>
          <option value="all">Every area</option>
          {areas.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        {active ? (
          <button type="button" onClick={() => setFilters(LIST_FILTERS)} className="text-[12px] font-semibold text-brand-deep underline">
            Clear filters
          </button>
        ) : null}
      </div>
    </section>
  );
}
