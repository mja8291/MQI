import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, ImageOff, X } from "lucide-react";
import { buildReportModel, reportSourceFromFound } from "@mqi/shared";
import type { FileGetManyResult, FoundSurvey, ReportPhoto } from "@mqi/shared";
import { api } from "@/lib/api";

/**
 * W129: a survey's photos of items marked Unsafe, with captions, for HOCO and Admins: folded until
 * opened, then two rows of thumbnails, two more rows each time "Show more" is tapped (as the Minor
 * items page). The survey is read once per visit; a thumbnail is fetched when its row is shown.
 */

/** Columns: 4 on a phone, 6 on a wide screen. */
const COLS = { phone: 4, wide: 6 };
const THUMB_PX = 480;
const FULL_PX = 1600;

const surveys = new Map<string, Promise<ReportPhoto[]>>();
const thumbs = new Map<string, Promise<string | null>>();

function unsafePhotos(surveyId: string): Promise<ReportPhoto[]> {
  let p = surveys.get(surveyId);
  if (!p) {
    p = api<FoundSurvey>("surveys.get", { surveyId }).then((found) =>
      buildReportModel(reportSourceFromFound(found)).photos.filter((ph) => /\bunsafe\b/i.test(ph.captionParts.rating)),
    );
    p.catch(() => surveys.delete(surveyId));
    surveys.set(surveyId, p);
  }
  return p;
}

const toUrl = (mimeType: string, data: string) => URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: mimeType || "image/jpeg" }));

/** Thumbnails for these photos, ten per call (files.getMany); each photo is fetched once per visit. */
function loadThumbs(ids: string[]): void {
  const missing = ids.filter((id) => !thumbs.has(id));
  for (let i = 0; i < missing.length; i += 10) {
    const group = missing.slice(i, i + 10);
    const batch = api<FileGetManyResult>("files.getMany", { attachmentIds: group, px: THUMB_PX });
    for (const id of group) {
      const one = batch
        .then((r) => {
          const p = r.photos.find((x) => x.attachmentId === id);
          return p && !("error" in p) ? toUrl(p.mimeType, p.data) : null;
        })
        .catch(() => null);
      thumbs.set(id, one);
    }
  }
}

function fullPhoto(id: string): Promise<string | null> {
  return api<FileGetManyResult>("files.getMany", { attachmentIds: [id], px: FULL_PX })
    .then((r) => {
      const p = r.photos[0];
      return p && !("error" in p) ? toUrl(p.mimeType, p.data) : null;
    })
    .catch(() => null);
}

export function UnsafePhotos({ surveyId, name }: { surveyId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [photos, setPhotos] = useState<ReportPhoto[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [rows, setRows] = useState(2);
  const [viewing, setViewing] = useState<ReportPhoto | null>(null);

  useEffect(() => {
    if (!open || photos) return;
    let alive = true;
    unsafePhotos(surveyId)
      .then((p) => alive && setPhotos(p))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [open, photos, surveyId]);

  // The photos shown on a wide screen (the most at once) are the ones fetched.
  const wideShown = rows * COLS.wide;
  useEffect(() => {
    if (open && photos) loadThumbs(photos.slice(0, wideShown).map((p) => p.id));
  }, [open, photos, wideShown]);

  const n = photos?.length ?? 0;
  const phoneShown = rows * COLS.phone;
  return (
    <div data-testid="unsafe-photos" className="mt-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[#912018]"
      >
        {open ? <ChevronUp size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}
        Unsafe photos{photos ? ` (${n})` : ""}
      </button>
      {open ? (
        <div className="mt-1.5">
          {failed ? (
            <p className="text-[11.5px] text-ink-faint">Couldn&apos;t load the photos. Check the connection and open again.</p>
          ) : !photos ? (
            <p className="text-[11.5px] text-ink-faint">Loading the photos…</p>
          ) : !n ? (
            <p className="flex items-center gap-1.5 text-[11.5px] text-ink-faint">
              <ImageOff size={13} aria-hidden /> No photos of the Unsafe items in this survey
            </p>
          ) : (
            <>
              <div className="grid grid-cols-4 gap-2 md:grid-cols-6">
                {photos.map((p, i) =>
                  i < wideShown ? (
                    <Tile key={p.id} p={p} className={i < phoneShown ? "" : "hidden md:block"} onOpen={() => setViewing(p)} />
                  ) : null,
                )}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-3">
                {n > phoneShown ? (
                  <button type="button" onClick={() => setRows((r) => r + 2)} className={`${n > wideShown ? "inline-flex" : "inline-flex md:hidden"} items-center gap-1 text-[11.5px] font-semibold text-brand-deep`}>
                    <ChevronDown size={13} aria-hidden /> Show more
                  </button>
                ) : null}
                {rows > 2 ? (
                  <button type="button" onClick={() => setRows(2)} className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-brand-deep">
                    <ChevronUp size={13} aria-hidden /> Show less
                  </button>
                ) : null}
              </div>
            </>
          )}
        </div>
      ) : null}
      {viewing ? <Viewer p={viewing} name={name} onClose={() => setViewing(null)} /> : null}
    </div>
  );
}

function useThumb(id: string): { url: string | null; done: boolean } {
  const [state, setState] = useState<{ url: string | null; done: boolean }>({ url: null, done: false });
  useEffect(() => {
    let alive = true;
    const p = thumbs.get(id);
    if (!p) loadThumbs([id]);
    void (thumbs.get(id) ?? Promise.resolve(null)).then((url) => alive && setState({ url, done: true }));
    return () => {
      alive = false;
    };
  }, [id]);
  return state;
}

function Caption({ p }: { p: ReportPhoto }) {
  return (
    <figcaption className="mt-1 text-[10.5px] leading-snug" title={p.caption}>
      <span className="block truncate font-medium text-ink">{p.captionParts.item}</span>
      <span className="block truncate font-semibold text-band-poor">{p.captionParts.rating}</span>
      <span className="block truncate text-ink-faint">{p.captionParts.place}</span>
    </figcaption>
  );
}

function Tile({ p, className, onOpen }: { p: ReportPhoto; className: string; onOpen: () => void }) {
  const { url, done } = useThumb(p.id);
  return (
    <figure data-testid="unsafe-photo" className={`min-w-0 ${className}`}>
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Open photo: ${p.caption}`}
        className="relative block aspect-square w-full overflow-hidden rounded-lg border border-border bg-surface"
      >
        {url ? (
          <img src={url} alt={p.caption} loading="lazy" decoding="async" className="h-full w-full object-cover" />
        ) : (
          <span className={`absolute inset-0 grid place-items-center text-[10px] text-ink-faint ${done ? "" : "animate-pulse bg-border/40"}`}>{done ? "Couldn't load" : ""}</span>
        )}
      </button>
      <Caption p={p} />
    </figure>
  );
}

function Viewer({ p, name, onClose }: { p: ReportPhoto; name: string; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    let alive = true;
    void fullPhoto(p.id).then((u) => {
      if (!alive) return;
      setUrl(u);
      setDone(true);
    });
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => {
      alive = false;
      window.removeEventListener("keydown", esc);
    };
  }, [p.id, onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-label={`${name}: ${p.caption}`} className="fixed inset-0 z-50 flex flex-col bg-black/85 p-3" onClick={onClose}>
      <div className="flex items-start gap-2 text-white">
        <div className="min-w-0 flex-1 text-[12.5px] leading-snug">
          <div className="font-semibold">{name}</div>
          <div>{p.caption}</div>
          {p.captionParts.note ? <div className="text-white/80">Note: {p.captionParts.note}</div> : null}
        </div>
        <button type="button" aria-label="Close photo" onClick={onClose} className="rounded-full bg-white/15 p-1.5">
          <X size={18} />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center pt-2">
        {url ? (
          <img src={url} alt={p.caption} className="max-h-full max-w-full object-contain" onClick={(e) => e.stopPropagation()} />
        ) : (
          <span className="text-[12px] text-white/80">{done ? "Couldn't load this photo." : "Loading…"}</span>
        )}
      </div>
    </div>
  );
}
