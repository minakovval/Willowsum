import { expect, test } from "./fixtures.ts";
import { eur, World } from "./world.ts";
import { csv } from "../../api/src/modules/file-storage/synthetic-files.ts";

/**
 * IMP-08@main-flows FR 3, IMP-09@main-flows FR 1 in a real browser: a statement of 30 rows of which 8 have a wrong
 * date is read below 90 % — its card is «Потрібна відповідь» with the line and «Змінити, як читати файл», «Далі» is
 * held; a short statement next to it stays «Готовий». A long file name, 1280 px (the screenshot of the PR); synthetic.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const BAD = "vypyska-za-zhovten-2026-synthetychnyi-potochnyi-rakhunok-dovga-nazva-fajlu-bez-probiliv.csv";
const GOOD = "korotka-vypyska.csv";

const rows = (n: number, bad: number): string[][] => [
  ["Дата", "Сума", "Опис"],
  ...Array.from({ length: n }, (_, i) => [
    i < bad ? "2026-13-45" : `2026-10-${String((i % 27) + 1).padStart(2, "0")}`,
    `-${10 + i}.50`,
    `Магазин «Синтетика» ${i + 1}`,
  ]),
];

test("IMP-08@main-flows FR 3: a file read below 90 % is «Потрібна відповідь» with a way to «Правила розбору», «Далі» is held; a short file stays «Готовий»", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await world.account({
      kind: "current",
      name: "Синтетичний поточний",
      balance: eur("100.00"),
      balanceDate: "2026-09-01",
    });
    await page.goto("/#/import");
    await page.locator('input[type="file"]').setInputFiles([
      { name: BAD, mimeType: "text/csv", buffer: csv(rows(30, 8)) },
      { name: GOOD, mimeType: "text/csv", buffer: csv(rows(3, 1)) },
    ]);
    await expect(page.getByText(/Готових: \d/)).toBeVisible({ timeout: 25_000 });
    await expect(page.getByText("Потрібна відповідь", { exact: true })).toBeVisible({ timeout: 25_000 });
    await expect(page.getByText("Готовий", { exact: true })).toBeVisible();
    const cards = page.getByRole("listitem").filter({ hasText: /Виписка банку/ });
    await expect(cards.first().getByRole("link", { name: "Змінити, як читати файл" })).toBeVisible();
    await expect(cards.first().getByRole("status")).toContainText("Розібрано замало рядків");
    await expect(page.getByRole("button", { name: /^Далі: рахунки/ })).toBeDisabled();
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/imp08-needs-rules-1280.png" });
  } finally {
    await world.close();
  }
});
