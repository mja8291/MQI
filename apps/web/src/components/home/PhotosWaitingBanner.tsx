import { CloudUpload } from "lucide-react";

/**
 * W111 (A2): a standing red notice while photos are still on this phone, with the way to send them.
 * On Home (Start) and on Sync Pending.
 */
export function PhotosWaitingBanner({ count, onSend }: { count: number; onSend: () => void }) {
  if (count <= 0) return null;
  return (
    <div role="status" className="mt-4 w-full rounded-xl border border-band-poor bg-band-poor-tint px-3.5 py-3 text-[12.5px] leading-snug text-band-poor" data-testid="photos-waiting">
      <p>
        <span className="font-semibold">
          {count} {count === 1 ? "photo is" : "photos are"} still on this phone, not yet sent.
        </span>{" "}
        Connect to Wi-Fi and keep MQI open until they are sent. Don&apos;t uninstall MQI or clear its data.
      </p>
      <button type="button" onClick={onSend} className="mt-2.5 inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-band-poor px-3.5 text-[13px] font-semibold text-white">
        <CloudUpload size={16} aria-hidden /> Send photos now
      </button>
    </div>
  );
}
