import { expect, test } from "./fixtures.ts";
import { eur, World } from "./world.ts";
import { passAccounts } from "./acc-poc-support.ts";

/**
 * IMP-09@poc AC5 in a real browser: a file read wrongly is fixed in the rule editor, saved as a template of scope
 * «рахунок», and the next file of the same format uploaded into that account is parsed with the template on its own.
 * The real API, worker role and PostgreSQL; the files are synthetic.
 */
// Synthetic account numbers built so no real-looking literal sits in the source.
const IBAN_A = ["UA00", "0000", "0000", "0000", "0000", "0000", "4821"].join(" ");
const file = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

/** The second column's header («Рух коштів») names no role the engine knows: the person sets «Сума» in the editor. */
const MARCH = file([
  `Рахунок:;${IBAN_A}`,
  "Дата;Рух коштів;Опис",
  "15.10.2026;500,00;Зарплата ТОВ «Вигадка»",
  "20.10.2026;-60,00;Кав'ярня «Синтетика»",
]);
const APRIL = file([
  `Рахунок:;${IBAN_A}`,
  "Дата;Рух коштів;Опис",
  "02.11.2026;-12,40;Хліб «Вигаданий»",
  "17.11.2026;500,00;Зарплата ТОВ «Вигадка»",
]);

test("IMP-09@poc AC5: read wrongly → fixed in the editor → saved as a template of the account → applied automatically to the next file of the format", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const accountId = await world.account({
      kind: "current",
      name: "Синтетичний поточний",
      balance: eur("100.00"),
      balanceDate: "2026-09-01",
      // IMP-08@main-flows FR 3: «Файли» asks no account; each file is bound to this one by the number it names.
      number: "4821",
    });
    const next = page.getByRole("link", { name: "Далі" }).or(page.getByRole("button", { name: "Далі" }));
    const upload = async (name: string, buffer: Buffer) => {
      await page.goto("/#/import");
      await page.locator('input[type="file"]').setInputFiles({ name, mimeType: "text/csv", buffer });
      await expect(page.getByText(name).first()).toBeVisible({ timeout: 25_000 });
      await expect(page.getByText("визначено автоматично")).toBeVisible({ timeout: 25_000 });
      await expect(next.first()).toBeEnabled({ timeout: 25_000 });
    };

    // 1. The first file: no template of its format yet.
    await upload("berezen.csv", MARCH);
    await expect(page.getByText("Застосовано шаблон")).toHaveCount(0);
    await next.first().click();
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/accounts$/, { timeout: 25_000 });
    await passAccounts(page);
    await expect(page).toHaveURL(/#\/import\/[0-9a-f-]{36}\/review$/, { timeout: 25_000 });

    // 2. «Виправити правила»: the second column is «Сума»; saved as a template of the file's account.
    await page.getByRole("link", { name: "Виправити правила" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Правила розбору" })).toBeVisible({
      timeout: 25_000,
    });
    await page.getByRole("button", { name: /^Роль колонки B / }).click();
    await page.getByRole("option", { name: "Сума", exact: true }).click();
    await page.getByRole("button", { name: "Зберегти як шаблон" }).click();
    const dialog = page.getByRole("dialog", { name: "Зберегти як шаблон" });
    await dialog.getByRole("textbox", { name: /Назва шаблону/ }).fill("Синтетичний банк, CSV");
    await expect(dialog.getByRole("radio", { name: "Рахунок" })).toBeChecked();
    await dialog.getByRole("button", { name: "Зберегти" }).click();
    await expect(page.getByText("Шаблон «Синтетичний банк, CSV» збережено.")).toBeVisible({
      timeout: 25_000,
    });
    const templates = await world.api<{ items: { id: string; name: string; accountId: string | null }[] }>(
      "GET",
      "/v1/import/recipes",
    );
    const saved = templates.items.find((t) => t.name === "Синтетичний банк, CSV");
    expect(saved?.accountId).toBe(accountId);

    // IMP-01@main-flows FR 9: one unapplied draft per space, so a second upload is refused (409) while the first batch is
    // open. The wizard has no «Продовжити / Видалити» step yet (a later web slice), so the first batch is deleted the way
    // the person would discard it; the template it left stays.
    const firstBatch = /#\/import\/([0-9a-f-]{36})/.exec(page.url())?.[1];
    expect(firstBatch).toBeTruthy();
    await world.api("DELETE", `/v1/import/batches/${firstBatch}`);

    // 3. The next file of the format in the same account: the template is applied without being chosen.
    await upload("kviten.csv", APRIL);
    await expect(page.getByText("Застосовано шаблон")).toBeVisible({ timeout: 25_000 });
    const batchId = /#\/import\/([0-9a-f-]{36})/.exec(page.url())?.[1];
    expect(batchId).toBeTruthy();
    const parse = await world.api<{ files: { recipe: { id: string; format: string } | null }[] }>(
      "GET",
      `/v1/import/batches/${batchId}/parse`,
    );
    expect(parse.files[0]!.recipe).toMatchObject({ id: saved!.id, format: "match" });
  } finally {
    await world.close();
  }
});
