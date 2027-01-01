import { answerSession, expect, test } from "./fixtures.ts";

test.beforeEach(({ page }) => answerSession(page));

/**
 * BUD-05@poc AC4 in a real browser at 1280 px: an envelope that makes the free balance of the account negative shows
 * «Сума конвертів перевищує залишок рахунку на N €» under «Стартова сума» as it is typed, «Створити ціль» is inactive
 * with the reason, and the dialog still fits without scrolling. Synthetic data, answered in the browser.
 */
test.use({ viewport: { width: 1280, height: 720 } });

const eur = (amount: string) => ({ amount, currency: "EUR" });
const ACC = "b0000000-0000-4000-8000-000000000001";
// The longest goal name the form saves (DS-05@poc FR 12: a longer one is kept and not saved).
const NAME = "Відпустка всією родиною в Італії наступного літа з поїздками";
const ACCOUNT = "Накопичувальний рахунок для відпустки з дуже довгою назвою у банку";
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

test("BUD-05@poc AC4: the blocking message shows under the start amount as soon as it is typed and «Створити ціль» is inactive, at 1280 px", async ({
  page,
}) => {
  await page.route("**/v1/goals", (route) => route.fulfill(json({ goals: [] })));
  await page.route("**/v1/accounts**", (route) =>
    route.fulfill(
      json({
        items: [
          {
            id: ACC,
            name: ACCOUNT,
            kind: "savings",
            group: "cash",
            status: "active",
            number: { last4: "5106", masked: "··5106" },
            currencies: [
              {
                currency: "EUR",
                amount: eur("5000.00"),
                approximate: false,
                equivalent: null,
                rateDate: null,
                restricted: false,
              },
            ],
          },
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route("**/v1/space", (route) =>
    route.fulfill(json({ name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" })),
  );
  await page.goto("/#/planning/goals");
  await page.getByRole("button", { name: "Нова ціль" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Нова ціль" });
  await dialog.getByRole("textbox", { name: /^Назва/ }).fill(NAME);
  await dialog.getByRole("textbox", { name: /^Цільова сума/ }).fill("6000");
  await dialog.getByRole("button", { name: "Далі" }).click();
  await dialog.getByRole("combobox", { name: /^Де лежать гроші/ }).selectOption("envelope");
  await dialog.getByRole("combobox", { name: /^Рахунок/ }).selectOption(ACC);
  const start = dialog.getByRole("textbox", { name: /^Стартова сума/ });
  await start.fill("5300");
  await expect(dialog).toContainText("Сума конвертів перевищує залишок рахунку на 300,00 €");
  const create = dialog.getByRole("button", { name: "Створити ціль" });
  await expect(create).toHaveAttribute("aria-disabled", "true");
  await expect(create).toHaveAttribute("aria-describedby", /.+/);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/goal-envelope-over-1280.png" });
});
