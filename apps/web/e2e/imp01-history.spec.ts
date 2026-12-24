import { expect, test } from "@playwright/test";
import { World, eur } from "./world.ts";

/**
 * IMP-01@poc FR 9, S-163 «Імпорт · Історія» at 1280 px with long names. The real stack and a real account; the history
 * and the templates are answered by the test (a record with a long file name, a long template name and one unbroken
 * word), so only the screen's layout is checked here — the server's record is tested on PostgreSQL
 * (`apps/api/test/imp01-apply.it.test.ts`). The screenshot goes to `WS_SHOT`; the page must not scroll sideways.
 */
const LONG_FILE =
  "vypyska-raiffeisen-potochnyi-rakhunok-za-zhovten-dvi-tysiachi-dvadtsiat-shostoho-roku-final-v2.xlsx";
const WORD = "Надзвичайнодовганазвабезжодногопробілудляперевіркиперенесення";

test("IMP-01@poc FR 9: the history of imports shows a batch's record with long names inside the page at 1280 px", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const accountId = await world.account({
      kind: "current",
      name: `Поточний рахунок ${WORD}`,
      balance: eur("100.00"),
      balanceDate: "2026-01-01",
    });
    const recipeId = "00000000-0000-4000-8000-000000000101";
    const p = world.page;
    const file = (n: number, over: Record<string, unknown> = {}) => ({
      fileId: `00000000-0000-4000-8000-00000000030${n}`,
      fileName: n === 1 ? LONG_FILE : "mono_zhovten.csv",
      accountId,
      recipe: n === 1 ? { id: recipeId, version: 12 } : null,
      engineVersion: "2",
      profileSetVersion: "7",
      reconciliation: n === 1 ? "mismatch-kept" : "agrees",
      ...over,
    });
    const record = (n: number, over: Record<string, unknown> = {}) => ({
      batch: {
        id: `00000000-0000-4000-8000-00000000020${n}`,
        name: null,
        state: "applied",
        rollbackUntil: null,
      },
      appliedAt: `2026-11-0${n}T09:14:00Z`,
      author: "you",
      transactions: 128,
      counts: { import: 128, duplicate: 3, "already-imported": 2, excluded: 4, failed: n === 2 ? 3 : 0 },
      files: [file(n), file(n === 1 ? 2 : 1, { fileId: `00000000-0000-4000-8000-00000000031${n}` })],
      ...over,
    });
    await p.route("**/v1/import/history?*", (route) =>
      route.fulfill({
        json: {
          items: [
            record(3),
            record(2),
            record(1, {
              batch: {
                id: "00000000-0000-4000-8000-000000000204",
                name: null,
                state: "rolled-back",
                rollbackUntil: null,
              },
            }),
          ],
          nextCursor: null,
        },
      }),
    );
    await p.route("**/v1/import/recipes?*", (route) =>
      route.fulfill({
        json: { items: [{ id: recipeId, name: `Raiffeisen · виписка XLSX ${WORD}` }], nextCursor: null },
      }),
    );
    await p.goto("/#/money/transactions/import");
    const table = p.getByRole("table", { name: "Історія імпорту" });
    await expect(table).toBeVisible();
    await expect(table.getByRole("columnheader")).toHaveText([
      "Дата",
      "Файл",
      "Рахунок",
      "Імпортовано",
      "Пропущено",
      "Дублі",
      "Помилки",
      "Стан звірки",
    ]);
    await expect(table).toContainText("Розбіжність, залишок без змін");
    await expect(table).toContainText("Імпорт скасовано");
    // The expandable row opens from the keyboard (Enter, then Space closes it) and shows the extra fields.
    const toggle = table.getByRole("button", { name: /^Подробиці імпорту від / }).first();
    await toggle.focus();
    await p.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await p.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await p.keyboard.press("Enter");
    await expect(table).toContainText("Профілі банків, набір 7");
    await expect(table).toContainText("Автор");
    await p.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/imp01-history-1280.png",
      fullPage: true,
    });
    expect(
      await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);
  } finally {
    await world.close();
  }
});
