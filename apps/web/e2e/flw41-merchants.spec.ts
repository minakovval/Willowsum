import { expect, test } from "@playwright/test";
import { csv } from "../../api/src/modules/file-storage/synthetic-files.ts";
import { apply, upload } from "./acc-poc-support.ts";
import { World, eur, worldToday } from "./world.ts";

/**
 * FLW-41@poc FR 1, FR 2 (BUD-14@poc FR 2, FR 3, AC1, AC6, AC16): the details of a transaction on the real stack — the
 * merchant and the bank's description once, in «З виписки» (owner 2026-12-10, FIN-03@poc FR 38; only an imported
 * transaction has one, so the rows come from a statement file); the pencil «Змінити отримувача» with «У всіх», «Об'єднати
 * мерчанта з…» and «Роз'єднати» in «Ще дії» change the merchant for the space and leave the bank's description as it
 * was. 1280 px with long names; the screenshot goes to `WS_SHOT`.
 */
const LONG = "Надзвичайнодовганазвамерчантабезпробілівдляперевірки переносу рядка в деталях";

test("FLW-41@poc FR 1, FR 2: rename, merge and unmerge a merchant in the details", async ({ browser }) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const today = worldToday();
    await world.account({ kind: "current", name: "Поточний", balance: eur("500.00"), balanceDate: today });
    const p = world.page;
    await upload(
      p,
      "merchants.csv",
      csv([
        ["Дата", "Сума", "Опис", "Статус"],
        [today, "-10.00", "SILPO 1234", "виконано"],
        [today, "-11.00", "SILPO 1234", "виконано"],
        [today, "-12.00", "Starbucks Coffee", "виконано"],
      ]),
      "Поточний",
    );
    await apply(p);
    const idOf = async (amount: RegExp) => {
      let id: string | undefined;
      await expect
        .poll(
          async () => {
            const list = await world.api<{ items: { id: string; amount: { amount: string } }[] }>(
              "GET",
              "/v1/transactions?limit=100",
            );
            id = list.items.find((t) => amount.test(t.amount.amount))?.id;
            return id !== undefined;
          },
          { timeout: 60_000 },
        )
        .toBe(true);
      return id as string;
    };
    const silpo = await idOf(/^-10(\.0+)?$/);
    const other = await idOf(/^-12(\.0+)?$/);
    await p.setViewportSize({ width: 1280, height: 900 });
    const statement = p.getByRole("region", { name: "З виписки" });
    const moreActions = async () => {
      if (!(await p.getByRole("menu").isVisible())) await p.getByRole("button", { name: "Ще дії" }).click();
      return p.getByRole("menu");
    };

    // FR 1: the merchant and the bank's text, shown once in «З виписки» (no «Оригінальний опис» row under the name).
    await p.goto(`/#/money/transactions/${silpo}`);
    await expect(p.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(statement.getByText("SILPO 1234")).toBeVisible();
    await expect(p.getByText(/Оригінальний опис/)).toHaveCount(0);

    // FR 2: the pencil «Змінити отримувача», scope «У всіх» — the name changes for the space, the description stays.
    await p.getByRole("button", { name: "Змінити отримувача" }).click();
    const rename = p.getByRole("dialog", { name: "Змінити отримувача" });
    await rename.getByRole("radio", { name: /^У всіх/ }).check({ force: true });
    await rename.getByRole("textbox", { name: /Назва/ }).fill(LONG);
    await rename.getByRole("button", { name: "Зберегти" }).click();
    await expect(rename).toBeHidden();
    await expect(p.getByRole("heading", { level: 1 })).toHaveText(LONG);
    await expect(statement.getByText("SILPO 1234")).toBeVisible();
    await p.screenshot({
      path: process.env["WS_SHOT"] ?? "test-results/flw41-merchant-details-1280.png",
      fullPage: true,
    });

    // FR 2: «Об'єднати мерчанта з іншим» — «Starbucks Coffee» joins; «Роз'єднати» undoes it.
    await p.goto(`/#/money/transactions/${silpo}`);
    await (await moreActions()).getByRole("menuitem", { name: "Об’єднати отримувача з іншим" }).click();
    const dialog = p.getByRole("dialog");
    await dialog.getByRole("radio", { name: /Starbucks Coffee/ }).check({ force: true });
    await dialog.getByRole("button", { name: "Об’єднати", exact: true }).click();
    await expect(dialog).toBeHidden();
    // «Роз'єднати» is on the transaction of the description that joined, not on the one that stays.
    await expect(await moreActions()).toBeVisible();
    await expect(p.getByRole("menuitem", { name: "Роз’єднати" })).toHaveCount(0);
    await p.goto(`/#/money/transactions/${other}`);
    await expect(p.getByRole("heading", { level: 1 })).toHaveText(LONG);
    await expect(statement.getByText("Starbucks Coffee")).toBeVisible();
    await (await moreActions()).getByRole("menuitem", { name: "Роз’єднати" }).click();
    await expect(p.getByRole("heading", { level: 1 })).toHaveText("Starbucks Coffee");
  } finally {
    await world.close();
  }
});
