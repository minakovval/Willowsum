import { expect, test } from "./fixtures.ts";

/** CMP-27@poc, CMP-28@poc: the rows as laid out in a real browser at 1280 px (the gallery sections). */
test.describe("CMP-27@poc, CMP-28@poc: rows at 1280 px", () => {
  test("CMP-27@poc FR «Будова»: a row is at least 56 px high, the amount takes at most 45 % and keeps its full value", async ({
    page,
  }) => {
    await page.goto("/#/gallery/tokens");
    await expect(page.locator('[data-case="list-row-account"]')).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll(".ws-list-row:not(.ws-list-row-loading), .ws-tx-row-list")].map((row) => {
        const r = row.getBoundingClientRect();
        const money = row.querySelector(".ws-row-money")?.getBoundingClientRect();
        const amount = row.querySelector(".ws-row-money .ws-amount");
        return {
          height: r.height,
          share: money ? money.width / r.width : 0,
          cut: amount ? amount.getBoundingClientRect().width < 8 : false,
        };
      }),
    );
    expect(rows.length).toBeGreaterThan(5);
    for (const row of rows) {
      expect(row.height).toBeGreaterThanOrEqual(56);
      expect(row.share).toBeLessThanOrEqual(0.45 + 0.001);
      expect(row.cut).toBe(false);
    }
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });

  test("CMP-28@poc AC6: the table's columns line up between the header and the rows", async ({ page }) => {
    await page.goto("/#/gallery/tokens");
    const table = page.locator('[data-case="tx-table"]');
    await expect(table).toBeVisible();
    const lefts = await table.evaluate((root) => {
      const cols = (el: Element | null) =>
        el ? [...el.children].map((c) => Math.round(c.getBoundingClientRect().left)) : [];
      return {
        head: cols(root.querySelector(".ws-tx-head")),
        row: cols(root.querySelector(".ws-tx-row-table:not(.ws-tx-head)")),
      };
    });
    expect(lefts.head.length).toBeGreaterThan(4);
    expect(lefts.row.slice(-1)[0]).toBeGreaterThan(lefts.row[0]!);
  });
});

/** CMP-27@ds, CMP-28@ds: the v2 rows of board DS13, measured against the token values of the page. */
test.describe("CMP-27@ds, CMP-28@ds: rows of design v2 at 1280 px", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`CMP-27@ds AC6, CMP-28@ds AC7: height, tile, sides and the lines between rows (${theme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.goto("/?design=v2#/gallery/tokens");
      await expect(page.locator('[data-case="list-row-note"]')).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const measured = await page.evaluate(() => {
        const root = document.body;
        // The token values in the page's own units: a probe resolves each `var(--ws-…)`.
        const probe = root.appendChild(document.createElement("div"));
        const px = (value: string) => {
          probe.style.width = value;
          return probe.getBoundingClientRect().width;
        };
        const want = {
          row: px("calc(var(--ws-space-7) + var(--ws-space-5))"),
          tile: px("calc(var(--ws-space-7) - var(--ws-space-1))"),
          side: px("calc(var(--ws-space-4) + var(--ws-space-1))"),
          radius: getComputedStyle(root).getPropertyValue("--ws-radius-lg").trim(),
        };
        probe.remove();
        const groups = ["list-row-note", "tx-states"].map((name) => {
          const rows = [
            ...root.querySelector(`[data-case="${name}"]`)!.querySelectorAll(".ws-list-row, .ws-tx-row-list"),
          ];
          return rows.map((row) => {
            const style = getComputedStyle(row);
            const tile = row.querySelector(".ws-row-leading, .ws-tx-logo")!;
            const box = tile.getBoundingClientRect();
            return {
              height: row.getBoundingClientRect().height,
              left: style.paddingLeft,
              right: style.paddingRight,
              tile: [box.width, box.height],
              radius: getComputedStyle(tile).borderTopLeftRadius,
              top: style.borderTopWidth === "0px" ? 0 : 1,
              bottom: style.borderBottomWidth === "0px" ? 0 : 1,
            };
          });
        });
        return { want, groups };
      });
      const { want, groups } = measured;
      expect(groups[0]!.length).toBeGreaterThan(1);
      expect(groups[1]!.length).toBeGreaterThan(2);
      for (const rows of groups) {
        for (const [i, row] of rows.entries()) {
          expect(row.height).toBeGreaterThanOrEqual(want.row);
          expect(row.left).toBe(`${want.side}px`);
          expect(row.right).toBe(`${want.side}px`);
          expect(row.tile).toEqual([want.tile, want.tile]);
          expect(row.radius).toBe(want.radius);
          expect([row.top, row.bottom]).toEqual([i === 0 ? 0 : 1, 0]);
        }
      }
      // A plain list row is exactly `space-7` + `space-5` (the line included).
      for (const row of groups[0]!) expect(row.height).toBe(want.row);
    });
  }

  test("CMP-27@ds FR 3, CMP-28@ds FR 2: a loading row is as high as a loaded one", async ({ page }) => {
    await page.goto("/?design=v2#/gallery/tokens");
    await expect(page.locator('[data-case="tx-loading"] .ws-tx-row')).toBeVisible();
    const { want, rows } = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("div"));
      const px = (value: string) => {
        probe.style.width = value;
        return probe.getBoundingClientRect().width;
      };
      const want = {
        height: px("calc(var(--ws-space-7) + var(--ws-space-5))"),
        tile: px("calc(var(--ws-space-7) - var(--ws-space-1))"),
      };
      probe.remove();
      const rows = ['[data-case="list-row-loading"] .ws-list-row', '[data-case="tx-loading"] .ws-tx-row'].map(
        (selector) => {
          const row = document.querySelector(selector)!;
          return {
            height: row.getBoundingClientRect().height,
            tile: row.querySelector(".ws-skeleton-row > :first-child")!.getBoundingClientRect().width,
          };
        },
      );
      return { want, rows };
    });
    for (const row of rows) expect(row).toEqual(want);
  });
});
