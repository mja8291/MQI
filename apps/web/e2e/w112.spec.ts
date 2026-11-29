import { expect, test } from '@playwright/test';
import { addRoof, devState, installAndSignIn, lastSurveyId, photoRowsOf, reviewAndSubmit, rowsOf, startSurvey } from './helpers';

/**
 * W112 (2026-11-29): sending with the App closed. A survey is submitted offline, every MQI window is
 * closed, the connection returns, and Chrome's Background Sync event wakes the service worker
 * (fired here through the DevTools protocol, as Chrome fires it on a phone). The worker sends the
 * answers and the photo itself: no MQI page is open.
 */
test('the service worker sends the queue with no MQI window open', async ({ context, page, baseURL }) => {
  await installAndSignIn(page);
  await context.setOffline(true);
  await startSurvey(page, /^OGS Trust Campus South West/);
  await addRoof(page);
  await reviewAndSubmit(page);
  const id = await lastSurveyId(page);
  expect(rowsOf(await devState(), id)).toHaveLength(0);

  // Close MQI completely; keep a blank tab (not MQI) to talk to the browser.
  const blank = await context.newPage();
  await page.close();
  const cdp = await context.newCDPSession(blank);
  const registrations: { registrationId: string; scopeURL: string }[] = [];
  cdp.on('ServiceWorker.workerRegistrationUpdated', (e: { registrations: { registrationId: string; scopeURL: string }[] }) => registrations.push(...e.registrations));
  await cdp.send('ServiceWorker.enable');
  await expect.poll(() => registrations.find((r) => r.scopeURL.startsWith(baseURL!))?.registrationId ?? '').not.toBe('');
  const registrationId = registrations.find((r) => r.scopeURL.startsWith(baseURL!))!.registrationId;

  await context.setOffline(false);
  // Chrome's Background Sync event, as on a phone when the signal returns (App closed).
  await cdp.send('ServiceWorker.dispatchSyncEvent', { origin: new URL(baseURL!).origin, registrationId, tag: 'outbox', lastChance: false }).catch(() => undefined);
  await expect.poll(async () => photoRowsOf(await devState(), id).length, { timeout: 60_000 }).toBe(1);
  expect(rowsOf(await devState(), id).length).toBeGreaterThan(0);
  // No MQI window was open while it was sent.
  expect(context.pages().filter((p) => p.url().startsWith(baseURL!))).toHaveLength(0);
});
