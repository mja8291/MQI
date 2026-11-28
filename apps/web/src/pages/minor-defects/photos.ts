import type { FileGetResult } from "@mqi/shared";
import { api } from "@/lib/api";

/**
 * W109: photos for the Minor defects page. A thumbnail (Drive's preview, ~480 px, a few tens of KB)
 * is loaded when its tile comes into view; the full photo only when it is opened. At most four
 * requests run at once, and each photo is fetched once per visit (kept as an object URL, so
 * right-click → Save image and Download work on the real file).
 */

export type PhotoSize = "thumb" | "full";

const AT_ONCE = 4;
let running = 0;
const waiting: (() => void)[] = [];
const urls = new Map<string, Promise<string>>();

async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  running++;
  try {
    return await work();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

function toUrl(r: FileGetResult): string {
  const bytes = Uint8Array.from(atob(r.data), (ch) => ch.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: r.mimeType || "image/jpeg" }));
}

/** An object URL for the photo at this size; the full photo is asked for ahead of any waiting thumbnail. */
export function photoUrl(id: string, size: PhotoSize): Promise<string> {
  const key = `${size}:${id}`;
  let p = urls.get(key);
  if (!p) {
    const load = () => api<FileGetResult>("public.photo", { attachmentId: id, size }).then(toUrl);
    p = size === "full" ? load() : slot(load);
    p.catch(() => urls.delete(key));
    urls.set(key, p);
  }
  return p;
}

/** The URL if this photo is already loaded at this size (so the viewer can show the thumbnail at once). */
export function loadedUrl(id: string, size: PhotoSize): Promise<string> | undefined {
  return urls.get(`${size}:${id}`);
}
