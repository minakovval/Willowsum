import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

/**
 * Release ds, row C7, in a real browser at 1280 px: the underline of the card tabs (CMP-11@ds FR 5, DS-13@ds FR 10)
 * and reduced motion on an open page (DS-13@ds AC1, AC2, AC5, EC1), on the «Вкладки» section of the gallery.
 */
const card = (page: Page) => page.locator('[data-case="tabs-card"]').first();
const row = (page: Page) => card(page).getByRole("tablist");

/** The underline as drawn (the row's `::after`) and its transition. */
const underline = (list: Locator) =>
  list.evaluate((el) => {
    const bar = getComputedStyle(el, "::after");
    return {
      x: new DOMMatrixReadOnly(bar.transform).m41,
      width: Number(bar.width.replace("px", "")),
      duration: bar.transitionDuration,
      easing: bar.transitionTimingFunction,
    };
  });

/** Where the underline must be: under the selected tab, as wide as it. */
const selectedBox = (list: Locator) =>
  list.evaluate((el) => {
    const tab = el.querySelector('[aria-selected="true"]')!.getBoundingClientRect();
    return { x: tab.left - el.getBoundingClientRect().left + el.scrollLeft, width: tab.width };
  });

async function expectUnderSelected(list: Locator): Promise<void> {
  await expect
    .poll(async () => {
      const [bar, tab] = [await underline(list), await selectedBox(list)];
      return Math.abs(bar.x - tab.x) < 0.5 && Math.abs(bar.width - tab.width) < 0.5;
    })
    .toBe(true);
}

test.describe("ds row C7: motion", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/?design=v2#/gallery/tokens");
    await expect(row(page)).toBeVisible();
  });

  test("CMP-11@ds AC5, DS-13@ds AC7: the underline is exactly under the chosen tab and slides there in 200 ms; with reduced motion, set on the open page, at once", async ({
    page,
  }) => {
    const list = row(page);
    await expectUnderSelected(list);
    await list.getByRole("tab", { name: /^Огляд/ }).click();
    await expectUnderSelected(list);
    expect((await underline(list)).duration).toBe("0.2s, 0.2s");
    expect((await underline(list)).easing).toContain("cubic-bezier(0.2, 0.7, 0.2, 1)");

    await page.emulateMedia({ reducedMotion: "reduce" });
    const after = await underline(list);
    for (const part of after.duration.split(",")) expect(Number(part.replace("s", ""))).toBeLessThan(0.001);
    await list.getByRole("tab", { name: /^Документи/ }).click();
    await expectUnderSelected(list);
  });

  test("DS-13@ds AC1, AC2, AC5, EC1: turning reduced motion on on the open page stills the skeleton, keeps the spinner at 2.4 s and makes the switch instant", async ({
    page,
  }) => {
    const skeleton = page.locator(".ws-skeleton").first();
    const spinner = page.locator(".ws-spinner").first();
    const thumb = page.locator(".ws-switch-track").first();
    const thumbDuration = () => thumb.evaluate((el) => getComputedStyle(el, "::after").transitionDuration);
    await expect(skeleton).toHaveCSS("animation-duration", "1.6s");
    await expect(spinner).toHaveCSS("animation-duration", "0.8s");
    expect(await thumbDuration()).toBe("0.15s");

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(skeleton).toHaveCSS("animation-name", "none");
    await expect(spinner).toHaveCSS("animation-duration", "2.4s");
    await expect(spinner).toBeAttached();
    expect(Number((await thumbDuration()).replace("s", ""))).toBeLessThan(0.001);
  });
});
