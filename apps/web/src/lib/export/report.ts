import { buildReportModel, type ReportSource } from "@mqi/shared";
import type { FileGetManyResult, FileGetResult } from "@mqi/shared";
import { api } from "@/lib/api";
import { getPhoto } from "@/lib/offline/db";
import type { ReportPhotoBytes } from "./report-pdf";

/**
 * W66: the campus report's browser side — photos are loaded (from the server for a submitted
 * survey, from the phone for a draft), shrunk to at most 900 px JPEG so the PDF stays small,
 * and handed to the renderer with the model.
 */

const MAX_SIDE = 900;

/** A photo as a small JPEG; the original bytes if the browser can't redraw it (still JPEG/PNG only). */
export async function shrinkPhoto(blob: Blob): Promise<ReportPhotoBytes | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.72));
    if (out) return { bytes: new Uint8Array(await out.arrayBuffer()), mimeType: "image/jpeg" };
  } catch {
    // fall through
  }
  return /jpe?g|png/i.test(blob.type) ? { bytes: new Uint8Array(await blob.arrayBuffer()), mimeType: blob.type } : null;
}

/** A submitted survey's photo, from the server. */
export async function serverPhoto(id: string): Promise<ReportPhotoBytes | null> {
  // W71: one retry — a Drive read on the server occasionally fails once ("Service error: Drive").
  let last: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const f = await api<FileGetResult>("files.get", { attachmentId: id });
      const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
      const out = await shrinkPhoto(new Blob([bytes], { type: f.mimeType }));
      if (out) return out;
      last = new Error(`photo ${id}: not a readable image (${f.mimeType}, ${bytes.length} bytes)`);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

/** W121: photos asked of the server per call, and calls under way at once. */
const BATCH = 10;
const BATCHES_AT_ONCE = 3;
/** Photos asked for at once by the report renderer when the batched loader is used. */
export const SERVER_PHOTO_FETCHES = BATCH * BATCHES_AT_ONCE;

/**
 * W121: a submitted survey's photos in batches: photos asked for together (the renderer asks for many
 * at once) go to the server ten per call (files.getMany: Drive previews, fetched in parallel there),
 * three calls at a time. A photo the batch could not give, or a batch that failed (an older server),
 * falls back to files.get one by one.
 */
export function serverPhotoBatcher(fallback: (id: string) => Promise<ReportPhotoBytes | null> = serverPhoto) {
  type Waiter = { id: string; resolve: (v: ReportPhotoBytes | null) => void; reject: (e: unknown) => void };
  const queue: Waiter[] = [];
  let running = 0;
  let scheduled = false;
  let batchOff = false;
  const settle = (w: Waiter, p: Promise<ReportPhotoBytes | null>) => p.then(w.resolve, w.reject);
  const pump = () => {
    scheduled = false;
    while (running < BATCHES_AT_ONCE && queue.length) {
      const group = queue.splice(0, BATCH);
      if (batchOff) {
        for (const w of group) void settle(w, fallback(w.id));
        continue;
      }
      running++;
      void api<FileGetManyResult>("files.getMany", { attachmentIds: group.map((w) => w.id), px: 1000 })
        .then(async (res) => {
          const byId = new Map(res.photos.map((p) => [p.attachmentId, p]));
          await Promise.all(
            group.map(async (w) => {
              const p = byId.get(w.id);
              if (!p || "error" in p) return settle(w, fallback(w.id));
              const bytes = Uint8Array.from(atob(p.data), (c) => c.charCodeAt(0));
              const out = await shrinkPhoto(new Blob([bytes], { type: p.mimeType }));
              return out ? w.resolve(out) : settle(w, fallback(w.id));
            }),
          );
        })
        .catch(() => {
          batchOff = true; // e.g. a server without files.getMany: the rest go one by one
          for (const w of group) void settle(w, fallback(w.id));
        })
        .finally(() => {
          running--;
          pump();
        });
    }
  };
  return (id: string) =>
    new Promise<ReportPhotoBytes | null>((resolve, reject) => {
      queue.push({ id, resolve, reject });
      if (!scheduled) {
        scheduled = true;
        setTimeout(pump, 0);
      }
    });
}

/**
 * W71: a photo loader for a report that remembers why photos failed, so the reason reaches the
 * server's ErrorLog (once per report) instead of the photo silently going missing.
 */
export function reportPhotoLoader(load: (id: string) => Promise<ReportPhotoBytes | null>) {
  const failures: string[] = [];
  let total = 0;
  return {
    load: async (id: string) => {
      total++;
      try {
        return await load(id);
      } catch (e) {
        const err = e as { code?: string; message?: string };
        failures.push(`${err.code ?? "ERROR"}: ${err.message ?? String(e)}`);
        return null;
      }
    },
    async logFailures(what: string) {
      if (!failures.length) return;
      const { reportError } = await import("@/lib/observability");
      const kinds = [...new Set(failures)].slice(0, 3).join(" | ");
      await reportError(new Error(`${what}: ${failures.length} of ${total} photos not loaded — ${kinds}`), "warn");
    },
  };
}

/** A draft's photo, from the phone (works offline). */
export async function phonePhoto(id: string): Promise<ReportPhotoBytes | null> {
  const p = await getPhoto(id);
  if (!p || p.evicted || !p.blob.size) return null;
  return shrinkPhoto(p.blob.type ? p.blob : new Blob([p.blob], { type: p.mimeType }));
}

export async function buildReportPdf(source: ReportSource, loadPhoto: (id: string) => Promise<ReportPhotoBytes | null>, photoFetches?: number, onPhoto?: (done: number, total: number) => void): Promise<Uint8Array> {
  const { renderReportPdf } = await import("./report-pdf");
  return renderReportPdf(buildReportModel(source), { loadPhoto, generatedAt: new Date(), ...(photoFetches ? { photoFetches } : {}), ...(onPhoto ? { onPhoto } : {}) });
}

/** W70: the principal's minor-items report (only Poor/Very Poor minor items and their photos). */
export async function buildMinorReportPdf(source: ReportSource, loadPhoto: (id: string) => Promise<ReportPhotoBytes | null>, photoFetches?: number, onPhoto?: (done: number, total: number) => void): Promise<Uint8Array> {
  const { renderMinorReportPdf } = await import("./report-pdf");
  return renderMinorReportPdf(buildReportModel(source), { loadPhoto, generatedAt: new Date(), ...(photoFetches ? { photoFetches } : {}), ...(onPhoto ? { onPhoto } : {}) });
}
