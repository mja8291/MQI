import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { RescueStatus, StalledUploadsResult } from "@mqi/shared";
import { api } from "@/lib/api";

const ago = (iso: string) => {
  if (!iso) return "never";
  const h = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 3_600_000));
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
};

/**
 * W90 (2026-11-23): surveys whose photos have waited more than a day after the answers arrived, with
 * the surveyor, so QA/QC can call them the same day (a surveyor's phone held 185 photos for four days
 * before anyone knew). The surveyor's next step is always the same: open the App on Wi-Fi, keep it on
 * screen and tap Sync now.
 */
export function StalledUploads() {
  const [data, setData] = useState<StalledUploadsResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState("");
  const [rescued, setRescued] = useState<Record<string, RescueStatus>>({});

  useEffect(() => {
    let alive = true;
    api<StalledUploadsResult>("files.stalled")
      .then((r) => {
        if (!alive) return;
        setData(r);
        if (r.surveys.length) setOpen(true);
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : "Couldn't load."));
    return () => {
      alive = false;
    };
  }, []);

  const n = data?.surveys.length ?? 0;
  // W106: one surveyor at a time, so the list can be screenshotted and sent to that surveyor alone.
  const surveyors = [...new Set((data?.surveys ?? []).map((s) => s.surveyor))].sort((a, b) => a.localeCompare(b));
  const shown = (data?.surveys ?? []).filter((s) => !who || s.surveyor === who);
  const shownPhotos = shown.reduce((t, s) => t + s.waiting, 0);
  return (
    <section aria-label="Photos waiting more than a day" className="mb-3 rounded-xl border border-border bg-card overflow-hidden">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="w-full flex items-center gap-2 px-3.5 py-3 text-left">
        <span className="text-xs font-semibold text-brand-deep uppercase tracking-wide">Photos waiting more than a day</span>
        <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${n ? "bg-band-poor text-white" : "bg-surface text-ink-soft"}`}>{data ? (who ? shown.length : n) : "…"}</span>
        <ChevronDown size={15} className={`ml-auto text-ink-soft ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        <div className="border-t border-border">
          {error ? <p className="px-3.5 py-3 text-[12.5px] text-band-poor">{error}</p> : null}
          {data && !n ? <p className="px-3.5 py-3 text-[12.5px] text-ink-soft">Every survey's photos have arrived or are less than a day old.</p> : null}
          {n ? (
            <>
              <div className="px-3.5 pt-3">
                <label className="block text-[11.5px] text-ink-soft mb-1" htmlFor="stalled-surveyor">
                  Surveyor
                </label>
                <select
                  id="stalled-surveyor"
                  value={who}
                  onChange={(e) => setWho(e.target.value)}
                  className="w-full rounded-[10px] border border-border bg-white px-3 py-2 text-[13px] text-ink"
                >
                  <option value="">All surveyors ({n})</option>
                  {surveyors.map((name) => (
                    <option key={name} value={name}>
                      {name} ({data!.surveys.filter((s) => s.surveyor === name).length})
                    </option>
                  ))}
                </select>
              </div>
              {who ? (
                <p className="px-3.5 pt-3 text-[13px] text-ink" data-testid="stalled-summary">
                  <span className="font-semibold">{who}</span>: {shown.length} {shown.length === 1 ? "survey" : "surveys"}, {shownPhotos} {shownPhotos === 1 ? "photo" : "photos"} still on your phone.
                </p>
              ) : null}
              <p className="px-3.5 pt-2 text-[11.5px] text-ink-soft leading-snug">
                {who
                  ? "Please open the MQI App on Wi-Fi, keep it on screen and tap Sync now until these photos are sent. Don't uninstall the App or clear its data."
                  : "Ask the surveyor to open the App on Wi-Fi, keep it on screen and tap Sync now. If the count doesn't move, check the ErrorLog for \"Photo upload stuck\". Choose a surveyor to show only theirs, ready to screenshot and send."}
              </p>
              <ul className="divide-y divide-border">
                {shown.map((s) => (
                  <li key={s.surveyId} className="px-3.5 py-2.5">
                    <div className="text-[13px] font-semibold text-ink">{s.campusName || s.surveyId.slice(0, 8)}</div>
                    <div className="text-[12px] text-ink-soft">
                      {who ? "" : `${s.surveyor} · `}
                      {s.waiting} of {s.total} photos waiting · answers {ago(s.since)} · last photo {ago(s.lastReceived)}
                      {/* W108: the phone reported it no longer has these; they can't be sent from it. */}
                      {s.notOnPhone ? (
                        <span className="block text-band-poor font-semibold">
                          {s.notOnPhone} {s.notOnPhone === 1 ? "photo is" : "photos are"} no longer on the phone and can&apos;t be sent (file from a draft report or mark lost)
                        </span>
                      ) : null}
                    </div>
                    {/* W111: ask the phone to rescue this survey's photos (not in a surveyor's screenshot view). */}
                    {who ? null : <RescueLine surveyId={s.surveyId} status={rescued[s.surveyId] ?? s.rescue} onAsked={(st) => setRescued((m) => ({ ...m, [s.surveyId]: st }))} />}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * W111: "Rescue photos" for one survey. The surveyor's phone, the next time MQI is open with signal,
 * sends again every photo of the survey it still has and reports the ones it no longer has; its
 * answer shows here.
 */
function RescueLine({ surveyId, status, onAsked }: { surveyId: string; status?: RescueStatus; onAsked: (s: RescueStatus) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = async () => {
    setBusy(true);
    setError(null);
    try {
      onAsked(await api<RescueStatus>("files.rescue", { surveyId }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't ask the phone.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px]">
      <button
        type="button"
        onClick={() => void ask()}
        disabled={busy}
        className="rounded-lg border border-brand px-2.5 py-1 font-semibold text-brand-deep hover:bg-brand-tint disabled:opacity-60"
        title="The surveyor's phone resends every photo of this survey it still has, the next time MQI is open with signal"
      >
        {busy ? "Asking…" : status && !status.answeredAt ? "Ask again" : "Rescue photos"}
      </button>
      {status?.answeredAt ? (
        <span className="text-ink-soft">
          Phone answered {when(status.answeredAt)}: <span className="font-semibold text-ink">{status.resent ?? 0} sent again</span>
          {status.missing ? <span className="font-semibold text-band-poor"> · {status.missing} not on the phone</span> : null}
        </span>
      ) : status ? (
        <span className="text-ink-soft">Asked {when(status.askedAt)} · waiting for the phone (MQI open with signal)</span>
      ) : null}
      {error ? <span className="text-band-poor">{error}</span> : null}
    </div>
  );
}
