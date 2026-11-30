import { memo, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, ImageOff } from "lucide-react";
import { ratingBand, upkeepRank } from "@mqi/shared";
import type { MinorDefectCampus, MinorDefectPhoto } from "@mqi/shared";
import { photoUrl } from "./photos";

/** W109: one defect item of a campus, its locations folded together. */
export interface ItemCount {
  item: string;
  veryPoor: number;
  poor: number;
}

/** Each item once, Very Poor first, then the most locations. */
export function itemCounts(c: MinorDefectCampus): ItemCount[] {
  const by = new Map<string, ItemCount>();
  for (const d of c.defects) {
    const e = by.get(d.item) ?? { item: d.item, veryPoor: 0, poor: 0 };
    if (d.level === "veryPoor") e.veryPoor++;
    else e.poor++;
    by.set(d.item, e);
  }
  // W110: rain spouts unclear and roof unclean first, then Very Poor first, then the most places.
  return [...by.values()].sort(
    (a, b) => upkeepRank(a.item) - upkeepRank(b.item) || b.veryPoor - a.veryPoor || b.veryPoor + b.poor - (a.veryPoor + a.poor) || a.item.localeCompare(b.item),
  );
}

const SCORE_COLOUR: Record<string, string> = {
  Excellent: "text-band-excellent",
  Good: "text-band-good",
  Average: "text-band-average",
  Poor: "text-band-poor",
};

const dateText = (iso: string) => {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
};

/** Up to this many thumbnails show before "+N more". */
const FIRST_PHOTOS = 5;
/** W115: up to this many defect items show while the row is folded. */
const FIRST_ITEMS = 6;

const plural = (n: number, one: string) => `${n} more ${one}${n === 1 ? "" : "s"}`;

export const CampusRow = memo(function CampusRow({
  c,
  items,
  focusItem,
  onOpen,
}: {
  c: MinorDefectCampus;
  items: ItemCount[];
  focusItem: string;
  onOpen: (c: MinorDefectCampus, index: number) => void;
}) {
  const [all, setAll] = useState(false);
  const rowRef = useRef<HTMLElement>(null);
  const band = ratingBand(c.minorScore);
  const shown = all ? c.photos : c.photos.slice(0, FIRST_PHOTOS);
  const more = c.photos.length - shown.length;
  const shownItems = all ? items : items.slice(0, FIRST_ITEMS);
  const moreItems = items.length - shownItems.length;
  // W115: the row folds back too, not only opens; only rows with something hidden get the button.
  const canFold = c.photos.length > FIRST_PHOTOS || items.length > FIRST_ITEMS;
  const hidden = [moreItems ? plural(moreItems, "item") : "", more ? plural(more, "photo") : ""].filter(Boolean).join(", ");
  const fold = () => {
    setAll(false);
    // Folding a long row would leave the reader further down the page: bring its top back into view.
    const el = rowRef.current;
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: "start" });
  };

  return (
    <article
      ref={rowRef}
      aria-label={c.campus}
      className="grid gap-x-6 gap-y-3 rounded-2xl border border-border bg-card p-4 md:grid-cols-[minmax(180px,0.8fr)_minmax(220px,1fr)_minmax(300px,2fr)] md:p-5"
    >
      {/* 1 · Campus */}
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold leading-snug text-ink">{c.campus}</h2>
        <p className="mt-0.5 text-[13px] text-ink-soft">
          {c.location || c.region}
          {c.area ? <span className="text-ink-faint"> ({c.area})</span> : null}
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11.5px]">
          <span className="rounded-full bg-brand-tint px-2 py-0.5 font-semibold text-brand-deep">{c.region}</span>
          <span className="text-ink-faint">Surveyed {dateText(c.date)}</span>
        </div>
        {c.minorScore != null ? (
          <p className="mt-2 text-[11.5px] text-ink-soft">
            Minor items score <span className={`font-semibold ${SCORE_COLOUR[band ?? ""] ?? ""}`}>{Math.round(c.minorScore)}%</span>
          </p>
        ) : null}
      </div>

      {/* 2 · Defects by item */}
      <div className="min-w-0">
        <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-faint md:hidden">Defects</p>
        <ul className="flex flex-wrap gap-1.5" aria-label="Defects by item">
          {shownItems.map((it) => (
            <li
              key={it.item}
              className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2 py-1 text-[12px] leading-tight ${
                focusItem && it.item === focusItem ? "border-brand bg-brand-tint" : "border-border bg-surface/60"
              }`}
            >
              <span className="min-w-0 text-ink">{it.item}</span>
              {it.veryPoor ? (
                <span className="shrink-0 rounded-md bg-band-poor px-1.5 py-px text-[10.5px] font-bold text-white" title={`Very Poor at ${it.veryPoor} ${it.veryPoor === 1 ? "place" : "places"}`}>
                  {it.veryPoor} Very Poor
                </span>
              ) : null}
              {it.poor ? (
                <span className="shrink-0 rounded-md bg-band-average-tint px-1.5 py-px text-[10.5px] font-bold text-band-average" title={`Poor at ${it.poor} ${it.poor === 1 ? "place" : "places"}`}>
                  {it.poor} Poor
                </span>
              ) : null}
            </li>
          ))}
        </ul>
        {moreItems > 0 ? <p className="mt-1.5 text-[11.5px] text-ink-faint">+{plural(moreItems, "item")}</p> : null}
      </div>

      {/* 3 · Photos */}
      <div className="min-w-0">
        <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-faint md:hidden">Photos</p>
        {c.photos.length ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-2 md:grid-cols-[repeat(auto-fill,minmax(92px,108px))]">
            {shown.map((p, i) => (
              <Thumb
                key={p.id}
                p={p}
                onOpen={() => onOpen(c, i)}
                // The last thumbnail shown carries "+N more": the row stays one line of photos.
                more={more > 0 && i === shown.length - 1 ? { n: more, show: () => setAll(true) } : undefined}
              />
            ))}
          </div>
        ) : (
          <p className="flex items-center gap-1.5 text-[12px] text-ink-faint">
            <ImageOff size={14} aria-hidden /> No photos taken of these defects
          </p>
        )}
      </div>

      {canFold ? (
        <div className="border-t border-border pt-2 md:col-span-3">
          <button
            type="button"
            aria-expanded={all}
            onClick={all ? fold : () => setAll(true)}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12.5px] font-semibold text-brand-deep hover:bg-brand-tint focus-visible:outline-2 focus-visible:outline-brand"
          >
            {all ? <ChevronUp size={15} aria-hidden /> : <ChevronDown size={15} aria-hidden />}
            {all ? "Show less" : "Show more"}
            {!all && hidden ? <span className="font-normal text-ink-soft">({hidden})</span> : null}
          </button>
        </div>
      ) : null}
    </article>
  );
});

/** A thumbnail tile: loads when it nears the screen; click opens the viewer. */
function Thumb({ p, onOpen, more }: { p: MinorDefectPhoto; onOpen: () => void; more?: { n: number; show: () => void } }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        photoUrl(p.id, "thumb")
          .then((u) => alive && setUrl(u))
          .catch(() => alive && setFailed(true));
      },
      { rootMargin: "400px 0px" },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [p.id]);

  const veryPoor = /very poor/i.test(p.rating);
  return (
    <figure className="relative min-w-0">
      {more ? (
        <button
          type="button"
          onClick={more.show}
          className="absolute inset-x-0 top-0 z-10 flex aspect-square w-full flex-col items-center justify-center rounded-xl bg-black/55 text-white backdrop-blur-[1px] hover:bg-black/65"
        >
          <span className="text-[20px] font-bold leading-none">+{more.n}</span>
          <span className="mt-1 text-[11px]">more photos</span>
        </button>
      ) : null}
      <button
        ref={ref}
        type="button"
        onClick={onOpen}
        aria-label={`Open photo: ${p.item} · ${p.rating}`}
        title={`${p.place} · ${p.item} · ${p.rating}`}
        className="group relative block aspect-square w-full overflow-hidden rounded-xl border border-border bg-surface focus-visible:outline-2 focus-visible:outline-brand"
      >
        {url ? (
          <img src={url} alt={`${p.item} · ${p.rating}`} loading="lazy" decoding="async" className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.04]" />
        ) : (
          <span className={`absolute inset-0 grid place-items-center text-[11px] text-ink-faint ${failed ? "" : "animate-pulse bg-border/40"}`}>{failed ? "Couldn't load" : ""}</span>
        )}
        <span className={`absolute left-1.5 top-1.5 h-2 w-2 rounded-full ring-2 ring-white ${veryPoor ? "bg-band-poor" : "bg-band-average"}`} aria-hidden />
      </button>
      <figcaption className="mt-1 text-[11px] leading-snug" title={`${p.item} · ${p.rating} · ${p.place}`}>
        <span className="block truncate font-medium text-ink">{p.item}</span>
        <span className={`block truncate font-semibold ${veryPoor ? "text-band-poor" : "text-band-average"}`}>{p.rating}</span>
      </figcaption>
    </figure>
  );
}
