import type { Page } from "@playwright/test";
import { layout as tokens, widthClasses } from "@willowsum/ui/tokens";
import { answerSession, answerSpace, expect, h1, test } from "./fixtures.ts";

test.beforeEach(({ page }) => answerSession(page));

/** NFR-07@poc: the desktop layout at a window 1280 px wide (П-25), in Chromium and WebKit. */
test.describe("NFR-07@poc: desktop layout at 1280 px", () => {
  test("NFR-07@accounts AC1, FR 2: the sections are in the header and the pages of the current one in the row under it; no side panel", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/#\/planning\/budget$/);
    await expect(h1(page)).toHaveText("Бюджет");
    expect(page.viewportSize()?.width).toBe(1280);

    const header = page.getByRole("banner");
    const box = (await header.boundingBox())!;
    expect([box.x, box.y, box.width, box.height]).toEqual([0, 0, 1280, tokens["shell-header-height"]]);
    const sections = header.getByRole("navigation", { name: "Основна навігація" });
    for (const label of ["Гроші", "Планування"])
      await expect(sections.getByRole("link", { name: label, exact: true })).toBeVisible();
    const row = page.getByRole("navigation", { name: "Планування", exact: true });
    for (const label of ["Бюджет", "Цілі", "Регулярні платежі", "Борги"])
      await expect(row.getByRole("link", { name: label, exact: true })).toBeVisible();
    const rowBox = (await row.boundingBox())!;
    expect(rowBox.y).toBe(box.height);
    await expect(page.locator(".ws-nav-sidebar")).toHaveCount(0);
    // The main area starts under the row, from the left edge of the window.
    const main = (await page.getByRole("main").boundingBox())!;
    expect(main.x).toBe(0);
    expect(main.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height);
  });

  test("NFR-07@poc FR 3: grid gutters 24 px, content at most 1200 px wide, no horizontal scroll", async ({
    page,
  }) => {
    await page.goto("/#/planning/budget");
    await expect(h1(page)).toHaveText("Бюджет");
    const layout = await page.evaluate(() => {
      const inner = document.querySelector(".ws-main-inner")!;
      return {
        gutter: getComputedStyle(document.documentElement).getPropertyValue("--ws-gutter").trim(),
        maxWidth: getComputedStyle(inner).maxWidth,
        width: inner.getBoundingClientRect().width,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    // 1280 px is the wide class (DS-10); its gutter and the content width are tokens (values: tokens.test.ts).
    expect(layout.gutter).toBe(`${widthClasses.wide.gutter}px`);
    // The gutter as rendered: the gap between two cards side by side in a grid of the app (the design-system
    // gallery is the only screen with such a grid while the PoC pages are placeholders).
    await page.goto("/#/gallery/tokens");
    const gap = await page.evaluate(() => {
      const [a, b] = [...document.querySelectorAll(".gallery-themes > *")].map((e) =>
        e.getBoundingClientRect(),
      );
      return a && b && Math.round(a.top) === Math.round(b.top) ? b.left - a.right : null;
    });
    expect(gap).toBe(widthClasses.wide.gutter);
    expect(layout.maxWidth).toBe(`${tokens["content-max"]}px`);
    expect(layout.width).toBeLessThanOrEqual(tokens["content-max"]);
    expect(layout.overflow).toBe(0);
  });

  test("CMP-69@ds: the logo, the pages row and the settings menu start on the line of the page", async ({
    page,
  }) => {
    await answerSpace(page);
    for (const [path, title, parts] of [
      ["/planning/budget", "Бюджет", [".ws-header-brand", ".ws-subnav a", "h1"]],
      ["/settings", "Налаштування", [".ws-header-brand", ".settings-nav a", "h1"]],
    ] as const) {
      await page.goto(`/#${path}`);
      await expect(h1(page)).toHaveText(title);
      for (const width of [1280, 1920]) {
        await page.setViewportSize({ width, height: 800 });
        // Where what is inside starts, whatever the padding and the highlight around it.
        const lines = await page.evaluate(
          (selectors) =>
            selectors.map((selector) => {
              const range = document.createRange();
              range.selectNodeContents(document.querySelector(selector)!);
              return Math.round(range.getBoundingClientRect().left);
            }),
          [...parts],
        );
        const line = (width - Math.min(width, tokens["content-max"])) / 2 + tokens["shell-inset"];
        expect(lines, `${path} at ${width} px`).toEqual([line, line, line]);
      }
    }
  });

  for (const path of ["/login", "/signup", "/password/reset", "/not-me"])
    test(`GRID-06@poc AC2: ${path} — the card takes the 6 middle columns, 3 empty on each side`, async ({
      page,
    }) => {
      await page.goto(`/#${path}`);
      await expect(h1(page)).toBeVisible();
      // 12 columns, 32 px margins, 24 px gutters (GRID-00 FR 2): a column is (1280 − 64 − 11 × 24) / 12 px.
      const column = (1280 - 2 * 32 - 11 * 24) / 12;
      const box = (await page.getByRole("main").boundingBox())!;
      expect(box.x).toBeCloseTo(32 + 3 * (column + 24), 0);
      expect(box.width).toBeCloseTo(6 * column + 5 * 24, 0);
      // Nothing of the app's navigation around the card (FR 5).
      await expect(page.getByRole("navigation")).toHaveCount(0);
    });

  test("GRID-05@poc AC1: «Налаштування» — the header, then navigation 3 columns and the form 9", async ({
    page,
  }) => {
    await page.route("**/v1/profile", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          name: "Олена Синтетична",
          email: "olena@example.test",
          locale: null,
          timeZone: null,
        }),
      }),
    );
    await page.goto("/#/settings");
    await expect(h1(page)).toHaveText("Налаштування");
    const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
    const [head, layout, nav, form] = [
      await h1(page).boundingBox(),
      await box(".settings-layout"),
      await box(".settings-nav"),
      await box(".settings-form"),
    ];
    // 12 columns with 24 px gutters: 3 columns span 3c + 2g, 9 columns 9c + 8g.
    const column = (layout.width - 11 * 24) / 12;
    expect(Math.abs(nav.width - (3 * column + 2 * 24))).toBeLessThan(1);
    expect(form.x - (nav.x + nav.width)).toBeCloseTo(24, 0);
    expect(form.x + Math.min(form.width, 820)).toBeLessThanOrEqual(layout.x + layout.width + 1);
    expect(head!.y + head!.height).toBeLessThanOrEqual(nav.y);
    expect(Math.round(nav.y)).toBe(Math.round(form.y));
  });

  test("GRID-05@accounts FR 1: the four pages of «Налаштування» — the navigation and the form stand in one place", async ({
    page,
  }) => {
    const json = (body: unknown) => ({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
    await page.route("**/v1/profile", (route) =>
      route.fulfill(
        json({ name: "Олена Синтетична", email: "olena@example.test", locale: null, timeZone: null }),
      ),
    );
    await answerSpace(page);
    await page.route("**/v1/categories", (route) => route.fulfill(json({ groups: [] })));
    const measured = [];
    for (const [path, title] of [
      ["/settings", "Налаштування"],
      ["/settings/profile", "Профіль"],
      ["/settings/household", "Простір"],
      ["/settings/categories", "Категорії"],
    ] as const) {
      await page.goto(`/#${path}`);
      await expect(h1(page)).toHaveText(title);
      const nav = (await page.locator(".settings-nav").boundingBox())!;
      const form = (await page.locator(".settings-form").boundingBox())!;
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      measured.push({ nav: [nav.x, nav.y, nav.width], form: [form.x, form.y, form.width], overflow });
    }
    const [general, ...others] = measured;
    expect(general!.form[2]).toBeLessThanOrEqual(820);
    expect(general!.overflow).toBe(0);
    for (const other of others) expect(other).toEqual(general);
  });

  /** Measures the regions of a «Планування» page on the 12 columns of 1280 px: a span of n columns is n·c + (n−1)·24. */
  const planning = async (page: Page, path: string, title: string) => {
    await answerSpace(page);
    await page.goto(`/#${path}`);
    await expect(h1(page)).toHaveText(title);
    return page.evaluate(() => {
      const grid = document.querySelector("[data-plan-page]")!.getBoundingClientRect();
      const regions = Object.fromEntries(
        [...document.querySelectorAll("[data-plan-page] > [data-plan-region]")].map((e) => {
          const r = e.getBoundingClientRect();
          return [
            (e as HTMLElement).dataset.planRegion,
            { x: r.x - grid.x, y: r.y, w: r.width, h: r.height },
          ];
        }),
      );
      return {
        width: grid.width,
        regions,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
  };
  const span = (width: number, n: number) => ((width - 11 * 24) / 12) * n + (n - 1) * 24;

  test("GRID-04@poc AC1, FR 1: «Бюджет» — the categories on 8 columns, the cards in one column of 4 beside them", async ({
    page,
  }) => {
    // As «Цілі» below: the skeleton repeats the loaded grid; without a budget the loaded page has no side cards.
    await page.route(/\/v1\/budget(\?|$)/, () => undefined);
    const { width, regions, overflow } = await planning(page, "/planning/budget", "Бюджет");
    expect(regions.categories!.w).toBeCloseTo(span(width, 8), 0);
    expect(regions.categories!.x).toBeCloseTo(0, 0);
    expect(regions.side!.w).toBeCloseTo(span(width, 4), 0);
    expect(regions.side!.x - (regions.categories!.x + regions.categories!.w)).toBeCloseTo(24, 0);
    // The tops of both columns are on one line.
    expect(regions.side!.y).toBeCloseTo(regions.categories!.y, 0);
    const cards = await page.locator('[data-plan-region="side"] > [data-plan-region]').evaluateAll((all) =>
      all.map((e) => {
        const r = e.getBoundingClientRect();
        return { y: r.y, h: r.height, w: r.width };
      }),
    );
    expect(cards).toHaveLength(3);
    for (const [i, card] of cards.entries()) {
      expect(card.w).toBeCloseTo(regions.side!.w, 0);
      if (i > 0) expect(card.y - (cards[i - 1]!.y + cards[i - 1]!.h)).toBeCloseTo(24, 0);
    }
    expect(overflow).toBe(0);
  });

  test("GRID-04@poc AC1, FR 3: «Цілі» — the list on 4 columns, the detail on 8", async ({ page }) => {
    // The request never answers: the page shows its skeleton, which repeats the loaded grid (Е-5 rule 5); without a
    // goal the loaded page has no grid at all (one empty state on the whole width).
    await page.route("**/v1/goals*", () => undefined);
    const { width, regions, overflow } = await planning(page, "/planning/goals", "Цілі");
    expect(regions.list!.w).toBeCloseTo(span(width, 4), 0);
    expect(regions.detail!.w).toBeCloseTo(span(width, 8), 0);
    expect(regions.detail!.x - (regions.list!.x + regions.list!.w)).toBeCloseTo(24, 0);
    expect(regions.detail!.y).toBeCloseTo(regions.list!.y, 0);
    expect(overflow).toBe(0);
  });
});
