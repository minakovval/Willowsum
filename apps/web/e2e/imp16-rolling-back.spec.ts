import { expect, test } from "./fixtures.ts";

/**
 * IMP-16@poc FR 3 and IMP-04@poc FR 8 in a real browser at 1280 px (#674, #683): the step «Результат» of a rolled-back
 * batch seen later — «Партія відкочується» with the number of reversals still written and «Оновити» beside it (the
 * longest uk string of the line), the counts of the rollback and, once none is left, the table of the kept
 * transactions with «Показати ще». Synthetic data,
 * answered in the browser; the screenshot goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 900 } });

const BATCH = "b1600000-0000-4000-8000-0000000000b6";
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const batch = {
  id: BATCH,
  name: "Виписка_кредитної_картки_за_жовтень_2026_року_з_дуже_довгою_назвою_без_пробілів",
  state: "rolled-back",
  version: 5,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-03T10:00:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 2, rejected: 0 },
};
const kept = Array.from(
  { length: 12 },
  (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
);

const ACCOUNT = "00000000-0000-4000-8000-0000000000a7";
const row = (id: string) => ({
  id,
  date: "2026-10-05",
  description: `Крамниця «Зразок» ${Number(id.slice(-12))}`,
  accountId: ACCOUNT,
  categoryId: null,
  kind: "plain",
  amount: { amount: "-1234567.89", currency: "UAH" },
});

test("IMP-16@poc FR 3, IMP-04@poc FR 8: a batch still rolling back shows «Партія відкочується» and «Оновити»; then the table of the kept transactions, page by page, at 1280 px", async ({
  page,
}) => {
  let pending = 1_234_567;
  const answers: Record<string, () => unknown> = {
    [`/v1/import/batches/${BATCH}`]: () => ({ ...batch, fileList: [] }),
    [`/v1/import/batches/${BATCH}/result`]: () => ({
      batch,
      result: { counts: { import: 1_234_580 } },
      appliedAt: "2026-11-02T11:00:00Z",
      followUp: null,
      rollback: {
        mode: "keep-changed",
        counts: { rolledBack: 1_234_567, kept: 10, transfers: 3, restored: 2 },
        kept,
        rolledBackAt: "2026-11-03T10:00:00Z",
        reversalsPending: pending,
      },
    }),
    "/v1/accounts": () => ({
      items: [{ id: ACCOUNT, name: "Картка ··0042", currencies: [] }],
      nextCursor: null,
    }),
    "/v1/space": () => ({ name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" }),
  };
  await page.route("**/v1/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith("/transactions") && path.startsWith("/v1/import/"))
      return route.fulfill(
        json(
          url.searchParams.get("cursor")
            ? { items: kept.slice(10).map(row), nextCursor: null }
            : { items: kept.slice(0, 10).map(row), nextCursor: "c1" },
        ),
      );
    const answer = answers[path];
    return route.fulfill(json(answer === undefined ? {} : answer()));
  });
  await page.goto(`/#/import/${BATCH}/result`);
  await expect(page.getByRole("heading", { name: "Імпорт скасовується" })).toBeVisible();
  const note = page.locator("section.imp-result-follow");
  await expect(note).toContainText("Ще скасовуємо транзакції: 1");
  // A list that is still changing is not shown.
  await expect(page.getByRole("table")).toHaveCount(0);
  const box = (await note.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
  pending = 0;
  await note.getByRole("button", { name: "Оновити" }).click();
  await expect(page.getByRole("heading", { name: "Імпорт скасовано" })).toBeVisible();
  await expect(note.getByRole("button", { name: "Оновити" })).toHaveCount(0);
  const table = page.getByRole("table", { name: "Залишені транзакції" });
  await expect(table.getByRole("link")).toHaveCount(10);
  await page.getByRole("button", { name: "Показати ще" }).click();
  await expect(table.getByRole("link")).toHaveCount(12);
  // WCAG 2.2: the link of a row is a 44 px target.
  expect((await table.getByRole("link").first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
  await page.screenshot({
    path: process.env["WS_SHOT"] ?? "test-results/imp16-rolling-back-1280.png",
    fullPage: true,
  });
});
