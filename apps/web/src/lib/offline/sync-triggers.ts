import { flushPendingSubmissions, registerPeriodicSend } from "./sync";

/**
 * W112: the page-side sync triggers, apart from sync.ts so the background worker (sw.ts) can use the
 * sync engine without page-only code (window, document).
 */
/** App start, return to foreground, the online event, the SW's Background Sync, and every 5 min while visible. */
export function startSyncTriggers(): () => void {
  const kick = () => void flushPendingSubmissions();
  // Connectivity just came back: whatever was waiting on it goes now, whatever the backoff says.
  const onOnline = () => void flushPendingSubmissions(true);
  const onVisible = () => document.visibilityState === 'visible' && kick();
  const onMessage = (e: MessageEvent) => (e.data as { type?: string } | null)?.type === 'SYNC_NOW' && onOnline();
  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisible);
  navigator.serviceWorker?.addEventListener('message', onMessage);
  const interval = setInterval(() => document.visibilityState === 'visible' && kick(), 5 * 60_000);
  kick();
  void registerPeriodicSend();
  return () => {
    window.removeEventListener('online', onOnline);
    document.removeEventListener('visibilitychange', onVisible);
    navigator.serviceWorker?.removeEventListener('message', onMessage);
    clearInterval(interval);
  };
}
