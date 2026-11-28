import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Camera, Download, Link2, X } from "lucide-react";
import type { FileGetResult, MinorDefectCampus, MinorDefectPhoto, MinorDefectsResult } from "@mqi/shared";
import { ScreenShell } from "@/components/ui/ScreenShell";
import { api } from "@/lib/api";

/**
 * W107 (2026-11-28): Minor defects, open without sign-in, for Operations staff. Each campus's latest
 * survey: the minor (*) items rated Poor or Very Poor, an unclean roof or blocked rain spouts, and
 * the photos of those defects only. Region and Area filters (kept in the link, so a filtered view can
 * be shared); a photo opens full size on click, with Download (right-click → Save image also works).
 */

const sel = "w-full rounded-[10px] border border-border bg-white px-3 py-2 text-[13px] text-ink";
const fileSafe = (s: string) => s.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim();

function readParams() {
  const q = new URLSearchParams(window.location.search);
  return { region: q.get("region") ?? "", area: q.get("area") ?? "", search: q.get("q") ?? "" };
}

export default function MinorDefectsPage() {
  const [data, setData] = useState<MinorDefectsResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [{ region, area, search }, setFilters] = useState(readParams);
  const [copied, setCopied] = useState(false);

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

  // The filters live in the address, so the link can be copied and shared as it is.
  useEffect(() => {
    const q = new URLSearchParams();
    if (region) q.set("region", region);
    if (area) q.set("area", area);
    if (search) q.set("q", search);
    const s = q.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${s ? `?${s}` : ""}`);
  }, [region, area, search]);

  const campuses = useMemo(() => data?.campuses ?? [], [data]);
  const regions = useMemo(() => [...new Set(campuses.map((c) => c.region).filter(Boolean))].sort(), [campuses]);
  const areas = useMemo(
    () => [...new Set(campuses.filter((c) => !region || c.region === region).map((c) => c.area).filter(Boolean))].sort(),
    [campuses, region],
  );
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = campuses.filter(
    (c) => (!region || c.region === region) && (!area || c.area === area) && words.every((w) => c.campus.toLowerCase().includes(w)),
  );
  const defectCount = shown.reduce((n, c) => n + c.defects.length, 0);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy this link", window.location.href);
    }
  };

  return (
    <ScreenShell wide>
      <header className="pb-3">
        <h1 className="text-[20px] font-bold text-brand-deep">Minor defects</h1>
        <p className="text-[12.5px] text-ink-soft leading-snug">
          School-maintained (*) items rated Poor or Very Poor, and roofs not clean or rain spouts not clear, from each campus&apos;s latest MQI survey, with their photos.
          {data ? ` Updated ${new Date(data.generatedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}.` : ""}
        </p>
      </header>

      <section aria-label="Filters" className="grid gap-2 md:grid-cols-4 mb-3">
        <label className="text-[11.5px] text-ink-soft">
          Region
          <select className={sel} value={region} onChange={(e) => setFilters({ region: e.target.value, area: "", search })}>
            <option value="">All regions</option>
            {regions.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <label className="text-[11.5px] text-ink-soft">
          Area
          <select className={sel} value={area} onChange={(e) => setFilters({ region, area: e.target.value, search })}>
            <option value="">All areas</option>
            {areas.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
        <label className="text-[11.5px] text-ink-soft">
          Campus
          <input className={sel} value={search} placeholder="Search a campus" onChange={(e) => setFilters({ region, area, search: e.target.value })} />
        </label>
        <div className="flex items-end">
          <button type="button" onClick={copyLink} className="w-full inline-flex items-center justify-center gap-1.5 rounded-[10px] border border-border bg-white px-3 py-2 text-[13px] font-semibold text-brand-deep">
            <Link2 size={15} /> {copied ? "Link copied" : "Copy link to this view"}
          </button>
        </div>
      </section>

      {error ? <p className="text-[13px] text-band-poor">{error}</p> : null}
      {!data && !error ? <p className="text-[13px] text-ink-soft">Loading…</p> : null}
      {data ? (
        <p className="text-[12.5px] text-ink-soft mb-2" data-testid="minor-summary">
          {shown.length} {shown.length === 1 ? "campus" : "campuses"} · {defectCount} {defectCount === 1 ? "defect" : "defects"}
        </p>
      ) : null}

      <div className="grid gap-3 pb-10">
        {shown.map((c) => (
          <CampusCard key={c.surveyId} c={c} />
        ))}
        {data && !shown.length ? <p className="text-[13px] text-ink-soft">No minor defects for this selection.</p> : null}
      </div>
    </ScreenShell>
  );
}

/** Photo bytes are loaded once per page visit and kept as object URLs (so right-click → Save works). */
const photoUrls = new Map<string, Promise<string>>();
function photoUrl(id: string): Promise<string> {
  let p = photoUrls.get(id);
  if (!p) {
    p = api<FileGetResult>("public.photo", { attachmentId: id }).then((r) => {
      const bytes = Uint8Array.from(atob(r.data), (ch) => ch.charCodeAt(0));
      return URL.createObjectURL(new Blob([bytes], { type: r.mimeType || "image/jpeg" }));
    });
    p.catch(() => photoUrls.delete(id));
    photoUrls.set(id, p);
  }
  return p;
}

function CampusCard({ c }: { c: MinorDefectCampus }) {
  const [showPhotos, setShowPhotos] = useState(false);
  return (
    <article className="rounded-xl border border-border bg-card px-3.5 py-3" aria-label={c.campus}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="text-[14.5px] font-semibold text-ink">{c.campus}</h2>
        <span className="text-[12px] text-ink-soft">
          {c.region} · {c.area} · surveyed {c.date}
          {c.minorScore != null ? ` · minor items ${Math.round(c.minorScore)}%` : ""}
        </span>
      </div>
      <ul className="mt-2 grid gap-1">
        {c.defects.map((d, i) => (
          <li key={i} className="text-[12.5px] text-ink flex gap-2">
            <span className={`shrink-0 mt-[3px] h-2.5 w-2.5 rounded-full ${d.level === "veryPoor" ? "bg-band-poor" : "bg-band-average"}`} aria-hidden />
            <span>
              <span className="text-ink-soft">{d.place}</span> · {d.item} · <span className={d.level === "veryPoor" ? "text-band-poor font-semibold" : "font-semibold"}>{d.rating}</span>
            </span>
          </li>
        ))}
      </ul>
      {c.photos.length ? (
        showPhotos ? (
          <Photos campus={c.campus} photos={c.photos} />
        ) : (
          <button type="button" onClick={() => setShowPhotos(true)} className="mt-2 inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-brand-deep">
            <Camera size={15} /> Show photos ({c.photos.length})
          </button>
        )
      ) : (
        <p className="mt-2 text-[11.5px] text-ink-faint">No photos taken of these defects.</p>
      )}
    </article>
  );
}

function Photos({ campus, photos }: { campus: string; photos: MinorDefectPhoto[] }) {
  const [urls, setUrls] = useState<Record<string, string | "error">>({});
  const [open, setOpen] = useState<MinorDefectPhoto | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    // Three at a time, so a campus with many photos doesn't flood the server.
    let next = 0;
    const worker = async () => {
      while (alive.current && next < photos.length) {
        const p = photos[next++]!;
        try {
          const u = await photoUrl(p.id);
          if (alive.current) setUrls((m) => ({ ...m, [p.id]: u }));
        } catch {
          if (alive.current) setUrls((m) => ({ ...m, [p.id]: "error" }));
        }
      }
    };
    void Promise.all([worker(), worker(), worker()]);
    return () => {
      alive.current = false;
    };
  }, [photos]);

  const nameOf = useCallback((p: MinorDefectPhoto) => `${fileSafe(`${campus} - ${p.place} - ${p.item}`)}.jpg`, [campus]);

  return (
    <>
      <div className="mt-2 grid grid-cols-2 md:grid-cols-4 gap-2">
        {photos.map((p) => {
          const u = urls[p.id];
          return (
            <figure key={p.id} className="rounded-lg border border-border bg-white overflow-hidden">
              {u && u !== "error" ? (
                <button type="button" className="block w-full" onClick={() => setOpen(p)} aria-label={`Open photo: ${p.place} · ${p.item}`}>
                  <img src={u} alt={`${p.place} · ${p.item} · ${p.rating}`} className="w-full h-32 object-cover" />
                </button>
              ) : (
                <div className="h-32 grid place-items-center text-[11.5px] text-ink-faint">{u === "error" ? "Couldn't load" : "Loading…"}</div>
              )}
              <figcaption className="px-2 py-1.5 text-[11px] text-ink-soft leading-snug">
                {p.place} · {p.item} · <span className="font-semibold text-ink">{p.rating}</span>
                {p.note ? <span className="block italic">“{p.note}”</span> : null}
                {u && u !== "error" ? (
                  <a href={u} download={nameOf(p)} className="mt-1 inline-flex items-center gap-1 font-semibold text-brand-deep">
                    <Download size={13} /> Download
                  </a>
                ) : null}
              </figcaption>
            </figure>
          );
        })}
      </div>
      {open && urls[open.id] && urls[open.id] !== "error" ? (
        <div role="dialog" aria-modal="true" aria-label="Photo" className="fixed inset-0 z-50 bg-black/85 flex flex-col" onClick={() => setOpen(null)}>
          <div className="flex items-center gap-3 px-4 py-3 text-white text-[13px]" onClick={(e) => e.stopPropagation()}>
            <span className="flex-1 min-w-0 truncate">
              {campus} · {open.place} · {open.item} · {open.rating}
            </span>
            <a href={urls[open.id]} download={nameOf(open)} className="inline-flex items-center gap-1 font-semibold">
              <Download size={16} /> Download
            </a>
            <button type="button" onClick={() => setOpen(null)} aria-label="Close photo">
              <X size={20} />
            </button>
          </div>
          <img src={urls[open.id]} alt={`${open.place} · ${open.item}`} className="flex-1 min-h-0 w-full object-contain" onClick={(e) => e.stopPropagation()} />
          {open.note ? <p className="px-4 py-3 text-white/90 text-[13px] italic">“{open.note}”</p> : null}
        </div>
      ) : null}
    </>
  );
}
