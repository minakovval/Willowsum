import { space } from "@willowsum/ui/tokens";
import { expect, test } from "./fixtures.ts";

/**
 * CMP-53@poc AC2 and AC4 in a real browser at 1280 px: in the gallery a long (about 60-character) card title stops after two lines
 * with an ellipsis, a short title stays on one line, and the state card has the 12 px radius; the screenshot goes to
 * `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 900 } });

test("CMP-53@poc AC2, AC4: the long card title is cut after two lines, the state card has a 12 px radius", async ({
  page,
}) => {
  // The @poc look: design v1 (in v2 the card radius is `radius-card` and this title fits two lines uncut).
  await page.goto("/?design=v1#/gallery/tokens");
  const section = page.locator(".gallery-card");
  await section.scrollIntoViewIfNeeded();
  const m = await section.evaluate((root) => {
    const title = (c: string) => root.querySelector(`[data-case="${c}"] .ws-card-title`) as HTMLElement;
    const lineHeight = (e: HTMLElement) => Number.parseInt(getComputedStyle(e).lineHeight, 10);
    const long = title("card-long");
    const inner = long.firstElementChild as HTMLElement;
    return {
      shortLines: Math.round(
        title("card-short").getBoundingClientRect().height / lineHeight(title("card-short")),
      ),
      longLines: Math.round(long.getBoundingClientRect().height / lineHeight(long)),
      longCut: inner.scrollHeight > inner.clientHeight + 1,
      radius: getComputedStyle(root.querySelector('[data-case="card-state"] .ws-card')!).borderTopLeftRadius,
      border: getComputedStyle(root.querySelector('[data-case="card-short"] .ws-card')!).borderTopWidth,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  await section.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/card-1280.png" });
  expect(m.shortLines).toBe(1);
  expect(m.longLines).toBe(2);
  expect(m.longCut).toBe(true);
  // The state card's radius is `space-3` (CMP-53@poc AC4; the value is in tokens.test.ts).
  expect(m.radius).toBe(`${space["space-3"]}px`);
  expect(m.border).toBe("1px");
  expect(m.overflow).toBe(0);
});
