import { expect, test } from "@playwright/test";
import { World, eur } from "./world.ts";

/**
 * FIN-03@poc FR 43 (AC38, AC39) on the real stack at 1280 px: a search with a typo shows the rows of the corrected
 * query and says so; a search with no correction keeps «Нічого не знайдено». `WS_SHOTS` — a folder for screenshots.
 */
test("FIN-03@poc AC38, AC39: the search of «Транзакції» forgives a typo", async ({ browser }) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const account = await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("500.00"),
      balanceDate: "2026-11-01",
    });
    await world.transaction(account, "-24.90", "2026-11-05", null, "Сільпо");
    await world.transaction(account, "-12.99", "2026-11-06", null, "Netflix");
    await world.transaction(account, "-8.40", "2026-11-07", null, "Аптека Подорожник");
    const p = world.page;
    await p.goto("/#/money/transactions");
    const search = p.getByRole("searchbox", { name: "Пошук транзакцій" });
    const shots = process.env["WS_SHOTS"];
    const shot = async (name: string) => {
      if (shots) await p.screenshot({ path: `${shots}/${name}.png` });
    };
    const line = p.getByText("За запитом «Сільппо» нічого не знайдено. Показано результати для «Сільпо».");

    await search.fill("Сільппо");
    await expect(line).toBeVisible();
    await expect(p.getByRole("link", { name: /^Сільпо,/ })).toBeVisible();
    await expect(p.getByRole("link", { name: /^Netflix,/ })).toBeHidden();
    await expect(search).toHaveValue("Сільппо");
    await shot("after-typo");

    await p.getByRole("button", { name: "Скинути пошук" }).click();
    await expect(line).toBeHidden();
    await expect(p.getByRole("link", { name: /^Netflix,/ })).toBeVisible();
    await search.fill("cskmgj");
    await expect(p.getByText("Показано результати для «Сільпо».")).toBeVisible();

    await search.fill("zzzzzz");
    await expect(p.getByRole("heading", { name: "Нічого не знайдено" })).toBeVisible();
    await shot("after-no-correction");

    // The page before this change (screenshots only): the same typo, the answer without a correction.
    if (shots) {
      await p.route("**/v1/transactions?**", async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), correctedSearch: null } });
      });
      await search.fill("Сільппо");
      await expect(p.getByText("За запитом «Сільппо» транзакцій немає.", { exact: false })).toBeVisible();
      await shot("before-typo");
    }
  } finally {
    await world.close();
  }
});
