import type { Page } from "@playwright/test";
import { answerSession, expect, h1, test } from "./fixtures.ts";

test.beforeEach(({ page }) => answerSession(page));

/**
 * DS-01@poc FR 10, text-only zoom to 200 %: the root font size is 200 % (what the browser's font-size setting does),
 * the window stays 1280 px wide and the page is not zoomed. On each main screen the headings, the buttons, the links
 * and the navigation items must stay visible, inside the 1280 px width, not cut by an ancestor that clips its content,
 * and the page must not scroll sideways. The screens show the PoC empty states of a fresh synthetic account (no data).
 */
const SCREENS: readonly (readonly [path: string, title: string])[] = [
  ["/planning/budget", "Бюджет"],
  ["/planning/goals", "Цілі"],
  ["/planning/recurring", "Регулярні платежі"],
  ["/planning/debts", "Борги"],
  ["/money/transactions", "Транзакції"],
  ["/money/accounts", "Рахунки"],
  ["/settings", "Налаштування"],
];

/** What is wrong with the screen at the current text size: empty when nothing is hidden, clipped or off the window. */
async function problems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth)
      out.push(`page scrolls sideways by ${root.scrollWidth - root.clientWidth} px`);
    const label = (e: Element) =>
      `${e.tagName.toLowerCase()} «${(e.getAttribute("aria-label") ?? e.textContent ?? "").trim().slice(0, 40)}»`;
    const items = document.querySelectorAll(
      "h1, h2, h3, button, a[href], [role=button], [role=tab], [role=link], nav a",
    );
    for (const e of items) {
      const r = e.getBoundingClientRect();
      const style = getComputedStyle(e);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        e.closest("[hidden], [aria-hidden=true]")
      )
        continue;
      // Visually hidden helpers (skip links, screen-reader text) are not part of what the person sees.
      if (r.width <= 1 || r.height <= 1) continue;
      if (r.left < -0.5 || r.right > root.clientWidth + 0.5)
        out.push(`${label(e)} is outside the 1280 px window`);
      // A clipping ancestor (overflow hidden/clip) must contain the element; a scrolling one reaches it by scrolling.
      for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) {
        const s = getComputedStyle(a);
        const clips = (v: string) => v === "hidden" || v === "clip";
        if (!clips(s.overflowX) && !clips(s.overflowY)) continue;
        const b = a.getBoundingClientRect();
        if (r.left < b.left - 1 || r.right > b.right + 1 || r.top < b.top - 1 || r.bottom > b.bottom + 1) {
          out.push(
            `${label(e)} is cut by its container ${a.tagName.toLowerCase()}.${String(a.className).slice(0, 40)}`,
          );
          break;
        }
      }
      // The label of the control itself must not be cut.
      if ((clips2(style.overflowX) || style.textOverflow === "ellipsis") && e.scrollWidth > e.clientWidth + 1)
        out.push(`${label(e)} has its text cut`);
    }
    function clips2(v: string) {
      return v === "hidden" || v === "clip";
    }
    return [...new Set(out)];
  });
}

test.describe("DS-01@poc FR 10: text only at 200 %, 1280 px window", () => {
  for (const [path, title] of SCREENS)
    test(`DS-01@poc FR 10: «${title}» keeps headings, buttons and navigation visible and uncut at 200 % text`, async ({
      page,
    }) => {
      await page.goto(`/#${path}`);
      expect(page.viewportSize()?.width).toBe(1280);
      await expect(h1(page)).toHaveText(title);
      // Text-only zoom: the root font size, not the page zoom (devicePixelRatio stays 1).
      await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
      await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
        .toBe(`${2 * 16}px`);
      expect(await page.evaluate(() => window.devicePixelRatio)).toBe(1);

      // The heading and the top navigation are on the screen.
      await expect(h1(page)).toBeInViewport({ ratio: 0.1 });
      const nav = page.getByRole("navigation", { name: "Основна навігація" });
      for (const label of ["Головна", "Гроші", "Активи", "Планування", "Ще"])
        await expect(nav.getByRole("link", { name: label, exact: true })).toBeVisible();
      // Every link of the header and of the row of the current section is shown, none dropped.
      const items = page.locator(".ws-header, .ws-subnav").getByRole("link");
      expect(await items.count()).toBeGreaterThanOrEqual(3);
      for (const item of await items.all()) await expect(item).toBeVisible();
      const box = (await h1(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(1280);

      // Nothing hidden, cut or off the window; polled, so a layout that settles after the font load is not a flake.
      await expect.poll(() => problems(page)).toEqual([]);
    });
});
