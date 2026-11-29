/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { BACKGROUND_SYNC_TAG, PERIODIC_SYNC_TAG, flushPendingSubmissions } from './lib/offline/sync';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: (string | { url: string; revision: string | null })[] };

// App shell: precached at install and served cache-first. API calls are never cached here;
// the sync engine owns them.
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html')));

self.addEventListener('message', (event) => {
  if ((event.data as { type?: string } | null)?.type === 'SKIP_WAITING') void self.skipWaiting();
});
clientsClaim();

/**
 * W112: sending with the App closed (Chrome on Android, the Play Store app too).
 * - Background Sync ("outbox"): registered whenever something is left to send; Chrome wakes this
 *   worker as soon as there is a connection, App open or not.
 * - Periodic Background Sync ("mqi-periodic"): an installed App is woken about twice a day at most.
 * If any MQI window exists (on screen or in the background), it sends (it is told to); otherwise this worker sends the queue
 * itself: the same sync engine, reading the sign-in, the queue and the photos from the phone's storage,
 * photos straight to Google Drive (W111). If photos are still left and Chrome allows another try,
 * the event fails so Chrome tries again later. iPhones have neither event; the open App sends there.
 */
interface SyncEvent extends ExtendableEvent {
  tag: string;
  /** Chrome's last try for this registration. */
  lastChance?: boolean;
}

async function backgroundSend(lastChance: boolean): Promise<void> {
  // Any MQI window still exists (on screen or in the background): it sends, as before W112. The
  // worker sends only when the App is closed, so the two never work on the queue at the same time.
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (windows.length) {
    for (const c of windows) c.postMessage({ type: 'SYNC_NOW' });
    return;
  }
  const { remaining } = await flushPendingSubmissions(true);
  if (remaining > 0 && !lastChance && self.navigator.onLine) throw new Error(`${remaining} survey(s) still to send; Chrome will try again`);
}

self.addEventListener('sync', ((event: SyncEvent) => {
  if (event.tag !== BACKGROUND_SYNC_TAG) return;
  event.waitUntil(backgroundSend(Boolean(event.lastChance)));
}) as EventListener);

self.addEventListener('periodicsync', ((event: SyncEvent) => {
  if (event.tag !== PERIODIC_SYNC_TAG) return;
  event.waitUntil(backgroundSend(true));
}) as EventListener);
