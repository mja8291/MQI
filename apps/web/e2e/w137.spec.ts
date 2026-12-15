import { expect, test } from '@playwright/test';
import { installAndSignIn } from './helpers';

/**
 * W137 (reported 2026-12-15): tapping near the Online tag at the top reloaded the page. A tap that
 * slides down a little at the top is Chrome's pull-to-refresh; the App turns it off, but on body, which
 * Chrome ignores: it reads it only on the page scroller (html). A tap on the tag itself goes nowhere.
 */
test('W137: no pull-to-refresh, and tapping the Online tag does not reload', async ({ page }) => {
  await installAndSignIn(page);
  const scroller = await page.evaluate(() => ({ tag: document.scrollingElement?.tagName, y: getComputedStyle(document.scrollingElement!).overscrollBehaviorY }));
  expect(scroller).toEqual({ tag: 'HTML', y: 'none' });
  await page.evaluate(() => ((window as unknown as { __mark: number }).__mark = 1));
  const box = (await page.getByTestId('network-tag').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(1_000);
  expect(await page.evaluate(() => (window as unknown as { __mark?: number }).__mark)).toBe(1);
});
