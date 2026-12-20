import { expect, test } from "./fixtures.ts";

/**
 * Release ds, row C2b part 2, in a real browser at 1280 px: the «Іконки категорій» group of the gallery's «Іконки»
 * section in design v2, where the owner reviews the category icons (owner decision 2026-12-20): each icon's frozen v1
 * drawing is visible beside its v2 drawing, the v2 discs show the v2 layer only, and design v1 has no such group.
 */
test.use({ viewport: { width: 1280, height: 900 } });

/** The 51 icon names of the API's system tree and `shapes` of a new custom category (the unit test checks the order). */
const ICON_COUNT = 52;

test("DS-12@ds: ?design=v2 shows every category icon, v1 beside v2, with its name; ?design=v1 does not", async ({
  page,
}) => {
  await page.goto("/?design=v2#/gallery/tokens");
  const section = page.locator(".gallery-icon-group").filter({ has: page.locator("#g-category-glyphs") });
  await expect(section.getByRole("heading", { name: "Іконки категорій" })).toBeVisible();
  const rows = section.locator("[data-testid='category-glyphs'] > li");
  await expect(rows).toHaveCount(ICON_COUNT);
  await expect(rows.first()).toContainText("Оренда");
  const shown = await rows.evaluateAll((all) =>
    all.map((li) => {
      const visible = (el: Element | null) => el !== null && getComputedStyle(el).display !== "none";
      const v1 = li.querySelector("[data-glyph-version='v1'] svg");
      const v2 = [...li.querySelectorAll("[data-glyph-version='v2'] svg")];
      return {
        v1Drawn:
          v1 !== null &&
          v1.getBoundingClientRect().width > 0 &&
          v1.querySelector("path, rect, circle") !== null,
        v2Main: v2.every((svg) => visible(svg.querySelector(".ws-glyph-main"))),
        v2HidesV1: v2.every((svg) => !visible(svg.querySelector(".ws-glyph-v1"))),
      };
    }),
  );
  for (const row of shown) expect(row).toEqual({ v1Drawn: true, v2Main: true, v2HidesV1: true });
  await section.screenshot({ path: "test-results/ds-category-glyphs-v2-1280.png" });

  await page.goto("/?design=v1#/gallery/tokens");
  await expect(page.locator("#g-icons")).toBeVisible();
  await expect(page.locator("#g-category-glyphs")).toHaveCount(0);
});
