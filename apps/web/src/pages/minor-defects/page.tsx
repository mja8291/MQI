import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, FileDown, Link2, Search, X } from "lucide-react";
import type { MinorDefectCampus, MinorDefectsResult } from "@mqi/shared";
import { api } from "@/lib/api";
import { CampusRow, itemCounts } from "./CampusRow";
import type { ItemCount } from "./CampusRow";
import { Viewer } from "./Viewer";

/**
 * W107/W109 (2026-11-29): Minor defects, open without sign-in, for Operations and other teams. One
 * row per campus (latest actual survey) in three columns: the campus and its location (area); its
 * minor (*) items rated Very Poor or Poor, each item once with how many places; and the photos of
 * those defects (and of an unclean roof or blocked rain spouts) as thumbnails. Filters live in the
 * address, so a filtered view can be shared; rows render 20 at a time and thumbnails load as they
 * come into view, so the page stays light on a phone.
 */

type Sort = "defects" | "veryPoor" | "name" | "recent";
const SORTS: { value: Sort; label: string }[] = [
  { value: "defects", label: "Most defects" },
  { value: "veryPoor", label: "Most Very Poor" },
  { value: "recent", label: "Latest survey" },
  { value: "name", label: "Campus A–Z" },
];
const PAGE = 20;
/** Excel reads a CSV as UTF-8 only when it starts with this mark. */
const BOM = String.fromCharCode(0xfeff);

interface Row {
  c: MinorDefectCampus;
  items: ItemCount[];
  veryPoor: number;
  poor: number;
}

interface Filters {
  region: string;
  area: string;
  item: string;
  q: string;
  sort: Sort;
}

function readFilters(): Filters {
  const p = new URLSearchParams(window.location.search);
  const sort = p.get("sort") as Sort | null;
  return { region: p.get("region") ?? "", area: p.get("area") ?? "", item: p.get("item") ?? "", q: p.get("q") ?? "", sort: SORTS.some((s) => s.value === sort) ? sort! : "defects" };
}

const field = "h-10 w-full rounded-xl border border-border bg-white px-3 text-[13px] text-ink focus:border-brand focus:outline-none";

export default function MinorDefectsPage() {
  const [data, setData] = useState<MinorDefectsResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState<Filters>(readFilters);
  const [visible, setVisible] = useState(PAGE);
  const [viewer, setViewer] = useState<{ c: MinorDefectCampus; i: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.title = "Minor defects — TCF MQI";
    let alive = true;
    api<MinorDefectsResult>("public.minorDefects")
      .then((r) => alive && setData(r))
      .catch((e) => alive && setError(e instanceof Error ? e.message : "Couldn't load the list."));
    return () => {
      alive = false;
    };
  }, []);

  // The filters live in the address: the link can be copied and shared as it is.
  useEffect(() => {
    const p = new URLSearchParams();
    if (f.region) p.set("region", f.region);
    if (f.area) p.set("area", f.area);
    if (f.item) p.set("item", f.item);
    if (f.q) p.set("q", f.q);
    if (f.sort !== "defects") p.set("sort", f.sort);
    const s = p.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${s ? `?${s}` : ""}`);
    setVisible(PAGE);
  }, [f]);

  const rows: Row[] = useMemo(
    () =>
      (data?.campuses ?? []).map((c) => {
        const items = itemCounts(c);
        return { c, items, veryPoor: c.defects.filter((d) => d.level === "veryPoor").length, poor: c.defects.filter((d) => d.level === "poor").length };
      }),
    [data],
  );
  const regions = useMemo(() => [...new Set(rows.map((r) => r.c.region).filter(Boolean))].sort(), [rows]);
  const areas = useMemo(() => [...new Set(rows.filter((r) => !f.region || r.c.region === f.region).map((r) => r.c.area).filter(Boolean))].sort(), [rows, f.region]);
  const inPlace = useMemo(() => rows.filter((r) => (!f.region || r.c.region === f.region) && (!f.area || r.c.area === f.area)), [rows, f.region, f.area]);
  const itemOptions = useMemo(() => {
    const n = new Map<string, number>();
    for (const r of inPlace) for (const it of r.items) n.set(it.item, (n.get(it.item) ?? 0) + 1);
    return [...n].sort((a, b) => a[0].localeCompare(b[0]));
  }, [inPlace]);

  const shown = useMemo(() => {
    const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
    const list = inPlace.filter((r) => (!f.item || r.items.some((it) => it.item === f.item)) && words.every((w) => `${r.c.campus} ${r.c.location}`.toLowerCase().includes(w)));
    const by: Record<Sort, (a: Row, b: Row) => number> = {
      defects: (a, b) => b.veryPoor + b.poor - (a.veryPoor + a.poor) || b.veryPoor - a.veryPoor,
      veryPoor: (a, b) => b.veryPoor - a.veryPoor || b.poor - a.poor,
      recent: (a, b) => b.c.date.localeCompare(a.c.date),
      name: () => 0,
    };
    return [...list].sort((a, b) => by[f.sort](a, b) || a.c.campus.localeCompare(b.c.campus));
  }, [inPlace, f.item, f.q, f.sort]);

  const totals = useMemo(
    () => ({
      campuses: shown.length,
      veryPoor: shown.reduce((n, r) => n + r.veryPoor, 0),
      poor: shown.reduce((n, r) => n + r.poor, 0),
      photos: shown.reduce((n, r) => n + r.c.photos.length, 0),
    }),
    [shown],
  );

  // Rows render 20 at a time as the list is scrolled.
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setVisible((v) => v + PAGE), { rootMargin: "800px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [shown.length, visible]);

  const set = (patch: Partial<Filters>) => setF((x) => ({ ...x, ...patch }));
  const onOpen = useCallback((c: MinorDefectCampus, i: number) => setViewer({ c, i }), []);
  const anyFilter = Boolean(f.region || f.area || f.item || f.q);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy this link", window.location.href);
    }
  };

  const downloadCsv = () => {
    const q = (s: string | number) => `"${String(s).replace(/"/g, '""')}"`;
    const lines = [["Region", "Area", "Location", "Campus", "Survey date", "Item", "Very Poor (places)", "Poor (places)", "Photos"].map(q).join(",")];
    for (const r of shown)
      for (const it of r.items)
        if (!f.item || it.item === f.item)
          lines.push([r.c.region, r.c.area, r.c.location, r.c.campus, r.c.date, it.item, it.veryPoor, it.poor, r.c.photos.filter((p) => p.item === it.item).length].map(q).join(","));
    const url = URL.createObjectURL(new Blob([BOM + lines.join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `Minor defects${f.region ? ` - ${f.region}` : ""}${f.area ? ` - ${f.area}` : ""}${f.item ? ` - ${f.item}` : ""}.csv`.replace(/[\\/:*?"<>|]+/g, "-");
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="min-h-screen bg-surface">
      {/* Header */}
      <header className="bg-brand-deep text-white">
        <div className="mx-auto max-w-7xl px-4 pb-5 pt-[max(1.25rem,env(safe-area-inset-top))] md:px-6">
          <p className="text-[11.5px] font-semibold uppercase tracking-[0.12em] text-white/60">TCF · MQI school maintenance</p>
          <h1 className="mt-1 font-display text-[24px] font-bold leading-tight md:text-[28px]">Minor defects</h1>
          <p className="mt-1 max-w-3xl text-[13px] leading-snug text-white/75">
            School-maintained (*) items rated Very Poor or Poor, and roofs not clean or rain spouts not clear, from each campus&apos;s latest MQI survey, with photos.
            {data ? ` Updated ${new Date(data.generatedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}.` : ""}
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Totals for this view">
            <Stat label="Campuses" value={totals.campuses} />
            <Stat label="Very Poor" value={totals.veryPoor} tone="poor" hint="item ratings" />
            <Stat label="Poor" value={totals.poor} tone="average" hint="item ratings" />
            <Stat label="Photos" value={totals.photos} />
          </dl>
        </div>
      </header>

      {/* Filters */}
      <section aria-label="Filters" className="z-20 border-b border-border bg-surface/95 backdrop-blur supports-[backdrop-filter]:bg-surface/80 md:sticky md:top-0">
        <div className="mx-auto grid max-w-7xl grid-cols-2 gap-2 px-4 py-3 md:grid-cols-[1fr_1fr_1.3fr_1.3fr_1fr_auto] md:px-6">
          <label className="text-[11px] font-semibold text-ink-soft">
            Region
            <select className={field} value={f.region} onChange={(e) => set({ region: e.target.value, area: "" })}>
              <option value="">All regions</option>
              {regions.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[11px] font-semibold text-ink-soft">
            Area
            <select className={field} value={f.area} onChange={(e) => set({ area: e.target.value })}>
              <option value="">All areas</option>
              {areas.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[11px] font-semibold text-ink-soft">
            Defect item
            <select className={field} value={f.item} onChange={(e) => set({ item: e.target.value })}>
              <option value="">All items</option>
              {itemOptions.map(([name, n]) => (
                <option key={name} value={name}>
                  {name} ({n})
                </option>
              ))}
            </select>
          </label>
          <label className="text-[11px] font-semibold text-ink-soft">
            Campus or location
            <span className="relative block">
              <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" aria-hidden />
              <input className={`${field} pl-9`} value={f.q} placeholder="Search" onChange={(e) => set({ q: e.target.value })} />
            </span>
          </label>
          <label className="text-[11px] font-semibold text-ink-soft">
            Sort
            <select className={field} value={f.sort} onChange={(e) => set({ sort: e.target.value as Sort })}>
              {SORTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <div className="col-span-2 flex items-end gap-2 md:col-span-1">
            <button type="button" onClick={copyLink} className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-border bg-white px-3 text-[13px] font-semibold text-brand-deep hover:bg-brand-tint md:flex-none" title="Copy a link that opens with these filters">
              {copied ? <Check size={15} /> : <Link2 size={15} />} {copied ? "Copied" : "Copy link"}
            </button>
            <button type="button" onClick={downloadCsv} disabled={!shown.length} className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-brand px-3 text-[13px] font-semibold text-white hover:bg-brand-deep disabled:opacity-50 md:flex-none" title="Download this list as a spreadsheet (CSV)">
              <FileDown size={15} /> CSV
            </button>
          </div>
        </div>
        {anyFilter ? (
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-1.5 px-4 pb-2.5 text-[12px] md:px-6">
            {[
              f.region && { k: "region", label: f.region, clear: { region: "", area: "" } },
              f.area && { k: "area", label: f.area, clear: { area: "" } },
              f.item && { k: "item", label: f.item, clear: { item: "" } },
              f.q && { k: "q", label: `“${f.q}”`, clear: { q: "" } },
            ]
              .filter(Boolean)
              .map((chip) => {
                const c = chip as { k: string; label: string; clear: Partial<Filters> };
                return (
                  <button key={c.k} type="button" onClick={() => set(c.clear)} className="inline-flex items-center gap-1 rounded-full bg-brand-tint px-2.5 py-1 font-semibold text-brand-deep hover:bg-border" aria-label={`Remove filter ${c.label}`}>
                    {c.label} <X size={13} />
                  </button>
                );
              })}
            <button type="button" onClick={() => set({ region: "", area: "", item: "", q: "" })} className="ml-1 text-ink-soft underline-offset-2 hover:underline">
              Clear all
            </button>
          </div>
        ) : null}
      </section>

      <main className="mx-auto max-w-7xl px-4 pb-16 pt-4 md:px-6">
        {error ? <p className="rounded-xl bg-band-poor-tint px-4 py-3 text-[13px] text-band-poor">{error}</p> : null}
        {!data && !error ? <Skeleton /> : null}

        {data ? (
          <>
            <p className="mb-2 text-[12.5px] text-ink-soft" data-testid="minor-summary">
              {totals.campuses} {totals.campuses === 1 ? "campus" : "campuses"} · {totals.veryPoor + totals.poor} {totals.veryPoor + totals.poor === 1 ? "defect" : "defects"}
            </p>
            {shown.length ? (
              <div className="mb-2 hidden grid-cols-[minmax(180px,0.8fr)_minmax(220px,1fr)_minmax(300px,2fr)] gap-x-6 px-5 text-[11px] font-semibold uppercase tracking-wide text-ink-faint md:grid" aria-hidden>
                <span>Campus · location (area)</span>
                <span>Defects by item · Very Poor / Poor</span>
                <span>Photos of the defects</span>
              </div>
            ) : null}
            <div className="grid gap-3">
              {shown.slice(0, visible).map((r) => (
                <CampusRow key={r.c.surveyId} c={r.c} items={r.items} focusItem={f.item} onOpen={onOpen} />
              ))}
            </div>
            {visible < shown.length ? (
              <div ref={sentinel} className="py-6 text-center text-[12.5px] text-ink-faint">
                Showing {visible} of {shown.length} campuses…
              </div>
            ) : null}
            {!shown.length ? (
              <div className="rounded-2xl border border-dashed border-border bg-card px-6 py-12 text-center">
                <p className="text-[14px] font-semibold text-ink">No minor defects for this selection</p>
                {anyFilter ? (
                  <button type="button" onClick={() => set({ region: "", area: "", item: "", q: "" })} className="mt-2 text-[13px] font-semibold text-brand-deep underline-offset-2 hover:underline">
                    Clear the filters
                  </button>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
      </main>

      {viewer ? <Viewer campus={viewer.c} start={viewer.i} onClose={() => setViewer(null)} /> : null}
    </div>
  );
}

function Stat({ label, value, tone, hint }: { label: string; value: number; tone?: "poor" | "average"; hint?: string }) {
  const dot = tone === "poor" ? "bg-[#ff8a8a]" : tone === "average" ? "bg-[#f3b46b]" : "bg-white/40";
  return (
    <div className="rounded-xl bg-white/[0.08] px-3 py-2.5 ring-1 ring-white/10">
      <dt className="flex items-center gap-1.5 text-[11.5px] text-white/70">
        <span className={`h-2 w-2 rounded-full ${dot}`} aria-hidden />
        {label}
        {hint ? <span className="text-white/40">· {hint}</span> : null}
      </dt>
      <dd className="mt-0.5 font-display text-[22px] font-bold leading-none tabular-nums">{value.toLocaleString("en-GB")}</dd>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="grid gap-3" aria-label="Loading">
      <p className="text-[12.5px] text-ink-soft">Loading the list… the first visit in a while can take up to a minute.</p>
      {[0, 1, 2].map((k) => (
        <div key={k} className="grid animate-pulse gap-6 rounded-2xl border border-border bg-card p-5 md:grid-cols-[0.9fr_1.2fr_1.6fr]">
          <div className="space-y-2">
            <div className="h-4 w-3/4 rounded bg-border" />
            <div className="h-3 w-1/2 rounded bg-border" />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-6 w-28 rounded-lg bg-border" />
            ))}
          </div>
          <div className="grid grid-cols-4 gap-2">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="aspect-square rounded-xl bg-border" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
