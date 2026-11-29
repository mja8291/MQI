import { useEffect, useRef, useState } from "react";
import { CheckCircle2, CloudUpload, WifiOff, X } from "lucide-react";
import { flushPendingSubmissions } from "@/lib/offline/sync";
import { usePhotosWaiting } from "@/lib/offline/photos-waiting";

type WakeLock = { release: () => Promise<void> };
type WakeNavigator = Navigator & { wakeLock?: { request: (type: "screen") => Promise<WakeLock> } };

/**
 * W111 (A1): "Send photos now". A web App can only send while it is open and on screen, and a phone
 * that locks its screen stops it. This screen keeps the phone awake (Screen Wake Lock), sends again
 * and again until every photo is up or the connection drops, and shows how far it has got. Closing
 * it (or leaving the App) stops nothing that was already sent.
 */
export function SendPhotosNow({ onClose }: { onClose: () => void }) {
  const left = usePhotosWaiting();
  const [start] = useState(() => left);
  const total = useRef(left);
  if (left > total.current) total.current = left; // photos queued meanwhile (e.g. a rescue)
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const [awake, setAwake] = useState<boolean | null>(null);
  const [stalled, setStalled] = useState(false);
  const alive = useRef(true);

  // Keep the screen on while this is open (asked again when the App comes back on screen).
  useEffect(() => {
    let lock: WakeLock | null = null;
    const ask = async () => {
      try {
        lock = (await (navigator as WakeNavigator).wakeLock?.request("screen")) ?? null;
        setAwake(Boolean(lock));
      } catch {
        setAwake(false);
      }
    };
    void ask();
    const onVisible = () => document.visibilityState === "visible" && void ask();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  // Send, again and again, until nothing is left; stop trying while offline; say so if nothing moves.
  useEffect(() => {
    alive.current = true;
    let idle = 0;
    const loop = async () => {
      while (alive.current) {
        if (!navigator.onLine) {
          await new Promise((r) => setTimeout(r, 3000));
          continue;
        }
        const { remaining } = await flushPendingSubmissions(true).catch(() => ({ remaining: 1 }));
        const waiting = await import("@/lib/offline/photos-waiting").then((m) => m.photosWaitingCount());
        if (waiting === 0 && remaining === 0) return;
        idle = waiting >= lastWaiting.current ? idle + 1 : 0;
        lastWaiting.current = waiting;
        setStalled(idle >= 3);
        await new Promise((r) => setTimeout(r, 2000));
      }
    };
    const lastWaiting = { current: Number.MAX_SAFE_INTEGER };
    void loop();
    return () => {
      alive.current = false;
    };
  }, []);

  const sent = Math.max(0, total.current - left);
  const pct = total.current ? Math.round((sent / total.current) * 100) : 100;
  const done = left === 0;

  return (
    <div role="dialog" aria-modal="true" aria-label="Send photos now" className="fixed inset-0 z-50 flex flex-col bg-surface px-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-8">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-[20px] font-bold text-brand-deep">Send photos now</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-2 text-ink-soft hover:bg-border/60">
          <X size={20} />
        </button>
      </div>

      <div className="flex flex-1 flex-col items-center justify-center text-center">
        {done ? (
          <>
            <CheckCircle2 size={56} className="text-band-excellent" aria-hidden />
            <p className="mt-4 text-[18px] font-semibold text-ink">All photos sent</p>
            <p className="mt-1 text-[13px] text-ink-soft">{start ? `${start} ${start === 1 ? "photo" : "photos"} reached the server.` : "Nothing was waiting on this phone."}</p>
          </>
        ) : (
          <>
            {online ? <CloudUpload size={52} className="animate-pulse text-brand" aria-hidden /> : <WifiOff size={52} className="text-band-poor" aria-hidden />}
            <p className="mt-4 font-display text-[40px] font-bold leading-none text-ink tabular-nums" data-testid="photos-left">
              {left}
            </p>
            <p className="mt-1 text-[14px] text-ink-soft">{left === 1 ? "photo" : "photos"} still to send</p>
            <div className="mt-6 h-2.5 w-full max-w-sm overflow-hidden rounded-full bg-border" aria-hidden>
              <div className="h-full rounded-full bg-brand transition-[width] duration-500" style={{ width: `${pct}%` }} />
            </div>
            <p className="mt-2 text-[12.5px] text-ink-soft">
              {sent} of {total.current} sent
            </p>
            <div className="mt-8 max-w-sm rounded-xl border border-border bg-card px-4 py-3 text-[13px] leading-snug text-ink">
              {!online ? (
                <span className="font-semibold text-band-poor">No connection. Move to Wi-Fi; sending starts again by itself.</span>
              ) : stalled ? (
                <span>
                  <span className="font-semibold">Sending is slow.</span> Stay on Wi-Fi and keep this screen open. If the number doesn&apos;t move for 10 minutes, tell the QA/QC team.
                </span>
              ) : (
                <span>
                  <span className="font-semibold">Keep this screen open</span> until it says &ldquo;All photos sent&rdquo;.{" "}
                  {awake ? "The phone will stay awake meanwhile." : "Don't let the phone lock its screen."}
                </span>
              )}
            </div>
          </>
        )}
      </div>

      <button type="button" onClick={onClose} className="mx-auto w-full max-w-sm min-h-11 rounded-xl border border-border bg-white px-5 py-3 text-sm font-semibold text-brand-deep">
        {done ? "Done" : "Close (sending stops)"}
      </button>
    </div>
  );
}
