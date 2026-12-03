import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { World, eur } from "./world.ts";

/**
 * DAT-01@PoC FR 11 (owner decision 2026-12-01): the list «Транзакції» on the real stack — a table at a desktop
 * window of 1280 px; in a container narrower than 520 px its rows are cards; the page never scrolls sideways.
 * Long names (60+ characters, one word without spaces) and long amounts; the screenshots go to `WS_SHOT` (1280 px)
 * and `WS_SHOT_NARROW` (375 px).
 */
const LONG = "Надзвичайнодовганазвамерчантабезпробілівдляперевіркипереносурядкавтаблицітранзакцій";
const WORDS = "Товариство з обмеженою відповідальністю «Дуже довга назва постачальника послуг»";

/** What the list looks like in this browser: the header, the first row and the page's sideways overflow. */
async function layout(page: Page) {
  return page.evaluate(() => {
    const box = (el: Element | null | undefined) => el?.getBoundingClientRect();
    const head = document.querySelector(".ws-tx-table .ws-tx-head");
    const row = document.querySelector(".ws-tx-table .ws-tx-row-table:not(.ws-tx-head)");
    const who = box(row?.querySelector(".ws-tx-who"));
    const money = box(row?.querySelector(".ws-row-money"));
    const when = box(row?.querySelector(".ws-tx-when"));
    const table = box(document.querySelector(".ws-tx-table"));
    const root = document.documentElement;
    return {
      table: table?.width ?? 0,
      // The header is clipped out of the layout in the card form (its sort buttons stay reachable by Tab).
      headShown: head ? getComputedStyle(head).position !== "absolute" : false,
      rowDisplay: row ? getComputedStyle(row).display : "",
      // In the table form the date stands beside the merchant; in a card it goes under the merchant and the amount.
      dateBelowMerchant: who && when ? when.top >= who.bottom : false,
      amountRight: who && money ? money.left >= who.right - 1 : false,
      pageOverflow: root.scrollWidth - root.clientWidth,
      tableOverflow: (() => {
        const t = document.querySelector<HTMLElement>(".ws-tx-table");
        return t ? t.scrollWidth - t.clientWidth : 1;
      })(),
      listOverflow: [...document.querySelectorAll<HTMLElement>(".tx-list, .ws-tx-table")].map(
        (el) => el.scrollWidth - el.clientWidth,
      ),
    };
  });
}

test("DAT-01@PoC FR 11: a table at 1280 px, cards in a container narrower than 520 px, no sideways scroll anywhere", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const account = await world.account({
      kind: "current",
      name: "Поточний рахунок з дуже довгою назвою для перевірки обрізання тексту в колонці",
      balance: eur("250000.00"),
      balanceDate: "2026-11-01",
    });
    await world.transaction(account, "-123456.78", "2026-11-05", null, LONG);
    await world.transaction(account, "98765.43", "2026-11-06", null, WORDS);
    await world.transaction(account, "-9.99", "2026-11-07", null, "Сільпо");
    const p = world.page;

    // 1280 px: the table form — its header shown, the cells of a row side by side, nothing scrolls sideways.
    await p.setViewportSize({ width: 1280, height: 900 });
    await p.goto("/#/money/transactions");
    await expect(p.getByRole("link", { name: /^Сільпо,/ })).toBeVisible();
    await p.evaluate(() => document.fonts.ready.then(() => undefined));
    const wide = await layout(p);
    expect(wide.table).toBeGreaterThanOrEqual(520);
    expect(wide.headShown).toBe(true);
    expect(wide.rowDisplay).toBe("grid");
    expect(wide.dateBelowMerchant).toBe(false);
    expect(wide.pageOverflow).toBe(0);
    expect(wide.listOverflow.every((o) => o <= 0)).toBe(true);
    await p.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/dat01-transactions-1280.png",
      fullPage: true,
    });

    // A container narrower than 520 px in the same 1280 px window (the list in a narrow column): every row is a
    // card, the header leaves the layout, and still nothing scrolls sideways — not the page, not the list.
    await p.evaluate(() =>
      document.querySelector<HTMLElement>(".tx-list")!.style.setProperty("inline-size", "400px"),
    );
    const narrow = await layout(p);
    expect(narrow.table).toBeLessThan(520);
    expect(narrow.headShown).toBe(false);
    expect(narrow.rowDisplay).toBe("flex");
    expect(narrow.amountRight).toBe(true);
    expect(narrow.dateBelowMerchant).toBe(true);
    expect(narrow.pageOverflow).toBe(0);
    expect(narrow.listOverflow.every((o) => o <= 0)).toBe(true);
    // The sort of the card form is the toolbar's «Сортування» button (GRID-02@PoC AC 7), shown in the same query.
    await expect(p.getByRole("button", { name: "Сортування" })).toBeVisible();

    // A 375 px window (no mobile view in PoC: the 212 px sidebar stays, 00-general «PoC»): the rows are cards and
    // the table itself does not scroll sideways.
    await p.evaluate(() =>
      document.querySelector<HTMLElement>(".tx-list")!.style.removeProperty("inline-size"),
    );
    await p.setViewportSize({ width: 375, height: 900 });
    await expect(p.getByRole("link", { name: /^Сільпо,/ })).toBeVisible();
    const phone = await layout(p);
    expect(phone.rowDisplay).toBe("flex");
    expect(phone.headShown).toBe(false);
    expect(phone.tableOverflow).toBeLessThanOrEqual(0);
    await p.screenshot({
      path: process.env["WS_SHOT_NARROW"] ?? "test-results/dat01-transactions-375.png",
      fullPage: true,
    });
  } finally {
    await world.close();
  }
});
