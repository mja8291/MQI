import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download, ExternalLink, X } from "lucide-react";
import type { MinorDefectCampus } from "@mqi/shared";
import { loadedUrl, photoUrl } from "./photos";

const fileSafe = (s: string) => s.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim();
export const photoFileName = (campus: string, place: string, item: string, n: number) => `${fileSafe(`${campus} - ${place} - ${item}`)} (${n}).jpg`;

/**
 * W109: a campus's defect photos, full size, one at a time. ← → (or swipe-free buttons) move through
 * them, Esc closes. The image is the real photo, so right-click → Save image saves it; Download names
 * it "Campus - Place - Item (n).jpg". The thumbnail shows while the full photo loads.
 */
export function Viewer({ campus, start, onClose }: { campus: MinorDefectCampus; start: number; onClose: () => void }) {
  const [i, setI] = useState(start);
  const [full, setFull] = useState<string | null>(null);
  const [thumb, setThumb] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const n = campus.photos.length;
  const p = campus.photos[i]!;

  const go = useCallback((d: number) => setI((x) => (x + d + n) % n), [n]);

  useEffect(() => {
    let alive = true;
    setFull(null);
    setThumb(null);
    setFailed(false);
    void loadedUrl(p.id, "thumb")?.then((u) => alive && setThumb(u));
    photoUrl(p.id, "full")
      .then((u) => alive && setFull(u))
      .catch(() => alive && setFailed(true));
    // The next photo is fetched ahead, so moving on is quick.
    const next = campus.photos[(i + 1) % n];
    if (next && n > 1) void photoUrl(next.id, "full").catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [p.id, i, n, campus.photos]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [go, onClose]);

  const name = photoFileName(campus.campus, p.place, p.item, i + 1);
  const src = full ?? thumb;

  return (
    <div role="dialog" aria-modal="true" aria-label="Photo" className="fixed inset-0 z-50 flex flex-col bg-black/90 text-white" onClick={onClose}>
      <header className="flex items-start gap-3 px-4 py-3 md:px-6" onClick={(e) => e.stopPropagation()}>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-semibold">{campus.campus}</p>
          <p className="truncate text-[12.5px] text-white/75">
            {p.item} · <span className={/very poor/i.test(p.rating) ? "text-[#ff9b9b]" : "text-[#f3c48f]"}>{p.rating}</span> · {p.place}
          </p>
        </div>
        <span className="shrink-0 pt-0.5 text-[12px] text-white/60" aria-live="polite">
          {i + 1} / {n}
        </span>
        {full ? (
          <>
            <a href={full} download={name} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-[13px] font-semibold hover:bg-white/20">
              <Download size={15} /> Download
            </a>
            <a href={full} target="_blank" rel="noreferrer" className="hidden shrink-0 items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-[13px] hover:bg-white/20 md:inline-flex" aria-label="Open in a new tab">
              <ExternalLink size={15} />
            </a>
          </>
        ) : null}
        <button type="button" onClick={onClose} aria-label="Close photo" className="shrink-0 rounded-lg p-1.5 hover:bg-white/10">
          <X size={20} />
        </button>
      </header>

      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 md:px-16">
        {src ? (
          <img
            src={src}
            alt={`${p.item} · ${p.rating} · ${p.place}`}
            onClick={(e) => e.stopPropagation()}
            className={`max-h-full max-w-full rounded-lg object-contain shadow-2xl transition-[filter] duration-300 ${full ? "" : "blur-[2px]"}`}
          />
        ) : (
          <p className="text-[13px] text-white/70">{failed ? "Couldn't load this photo. Check the connection and try again." : "Loading…"}</p>
        )}
        {n > 1 ? (
          <>
            <button type="button" aria-label="Previous photo" onClick={(e) => (e.stopPropagation(), go(-1))} className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2.5 hover:bg-white/20 md:left-4">
              <ChevronLeft size={22} />
            </button>
            <button type="button" aria-label="Next photo" onClick={(e) => (e.stopPropagation(), go(1))} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2.5 hover:bg-white/20 md:right-4">
              <ChevronRight size={22} />
            </button>
          </>
        ) : null}
      </div>

      <footer className="px-4 py-3 text-center text-[12.5px] text-white/80 md:px-6" onClick={(e) => e.stopPropagation()}>
        {p.note ? <p className="mx-auto max-w-2xl italic">“{p.note}”</p> : null}
        <p className="mt-1 text-[11px] text-white/45">← → to move · Esc to close · right-click the photo to save it</p>
      </footer>
    </div>
  );
}
