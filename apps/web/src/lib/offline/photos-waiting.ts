import { useEffect } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "./db";

/**
 * W111 (A2): photos taken on this phone that have not reached the server yet (their survey's answers
 * may already be there). Shown on Home, on Sync Pending and before Sign out, and as a number on the
 * app icon where the phone supports it (installed App on iPhone with notifications allowed, and on
 * computers; Android shows a number only with a notification).
 */
export async function photosWaitingCount(): Promise<number> {
  const entries = await db.outbox.toArray();
  let n = entries.filter((e) => e.kind === "photo").length;
  // A survey whose answers haven't gone yet has its photos queued only after them: count them too.
  for (const id of new Set(entries.filter((e) => e.kind === "survey").map((e) => e.surveyId))) n += (await db.surveys.get(id))?.attachments.length ?? 0;
  return n;
}

/** The count, kept live; also mirrored on the app icon. */
export function usePhotosWaiting(): number {
  const n = useLiveQuery(photosWaitingCount, [], 0) ?? 0;
  useEffect(() => {
    void setIconNumber(n);
  }, [n]);
  return n;
}

/** The number on the app icon (cleared at 0). Silently does nothing where icons can't carry one. */
export async function setIconNumber(n: number): Promise<void> {
  const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> }) : null;
  try {
    if (n > 0) await nav?.setAppBadge?.(n);
    else await nav?.clearAppBadge?.();
  } catch {
    // not allowed here (no permission, not installed): the count on Home still shows
  }
}
