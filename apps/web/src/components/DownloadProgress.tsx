import { useJobs } from "@/lib/export/jobs";

/**
 * W124: one progress bar per report being made, stacked under the Online/Offline tag (top right).
 * Each says what it makes and what it is doing ("Fetching photos 34 of 120"); a finished one says Ready
 * and goes after a moment, a failed one says so a little longer. Taps pass through, so no button is covered.
 */
export function DownloadProgress() {
  const jobs = useJobs();
  if (!jobs.length) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Reports being prepared"
      data-testid="download-progress"
      className="pointer-events-none fixed right-1.5 top-[calc(env(safe-area-inset-top)+22px)] z-50 flex w-[min(15rem,calc(100vw-0.75rem))] flex-col gap-1"
    >
      {jobs.map((j) => (
        <div
          key={j.key}
          data-testid="download-job"
          data-state={j.state}
          className={`rounded-lg border px-2 py-1.5 text-[10.5px] leading-tight shadow-md ${
            j.state === "failed" ? "border-[#FDA29B] bg-[#FEF3F2] text-[#912018]" : "border-border bg-white/95 text-ink"
          }`}
        >
          <div className="truncate font-semibold">{j.label}</div>
          <div className={`truncate ${j.state === "failed" ? "" : "text-ink-soft"}`}>{j.stage}</div>
          {j.state !== "failed" ? (
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#E5E7EB]" role="progressbar" aria-label={j.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={j.progress === null ? undefined : Math.round(j.progress * 100)}>
              {j.progress === null ? (
                <div className="h-full w-1/3 animate-[mqi-indeterminate_1.2s_ease-in-out_infinite] rounded-full bg-brand" />
              ) : (
                <div className={`h-full rounded-full transition-[width] duration-300 ${j.state === "done" ? "bg-band-good" : "bg-brand"}`} style={{ width: `${Math.max(4, Math.round(j.progress * 100))}%` }} />
              )}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
