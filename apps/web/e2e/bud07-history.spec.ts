import { expect, test } from "./fixtures.ts";

/**
 * BUD-07@poc EC6 and «Стани інтерфейсу» in a real browser at 1280 px, the default look and `?design=v2`: series found in
 * old history and the empty state. Synthetic data, answered in the browser; screenshots go to `WS_SHOT_DIR`.
 */
test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });

const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ACCOUNT = "9b0e7a6e-0000-4000-8000-000000000001";
// Long texts (about 100 characters for the merchant): they wrap in the row, nothing is cut off.
const LONG_MERCHANT =
  "Синтетичний Міжнародний Сервіс Потокового Відео та Музики «Сімейна Підписка Преміум Плюс» Європа";
const LONG_ACCOUNT = "Спільний сімейний рахунок для щомісячних підписок і комунальних платежів";
const ACCOUNT_LABEL = `${LONG_ACCOUNT} ··4417`;
const NAMES = [
  "Синт Стрім",
  LONG_MERCHANT,
  "Синт Спортзал",
  "Синт Музика",
  "Синт Інтернет",
  "Синт Мобільний",
  "Синт Паркінг",
  "Синт Новини",
  "Синт Курси",
  "Синт Архів",
  "Синт Антивірус",
  "Синт Доставка",
];
const items = NAMES.map((name, i) => ({
  key: `h${String(i)}`,
  merchant: { id: `m0000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`, name },
  type: "expense",
  frequency: i === 1 ? "year" : "month",
  variable: i === 4,
  expectedAmount: { amount: `${String(5 + i)}.99`, currency: "EUR" },
  nextDate: "2027-01-14",
  anchorDate: "2025-12-14",
  lastDate: "2025-12-14",
  accountId: ACCOUNT,
  transactionIds: ["t1", "t2", "t3"],
  origin: "history",
  dataEndsOn: "2025-12-31",
}));

const cases = [
  { name: "history", proposals: items, noCounterparty: false },
  { name: "empty", proposals: [], noCounterparty: false },
  { name: "no-counterparty", proposals: [], noCounterparty: true },
];

for (const design of ["default", "v2"])
  for (const c of cases)
    test(`BUD-07@poc EC6, «Стани інтерфейсу»: ${c.name}, ${design}`, async ({ page }) => {
      const answers: Record<string, unknown> = {
        "/v1/recurring/payments": { items: [] },
        "/v1/recurring/proposals": { items: c.proposals, more: false, noCounterparty: c.noCounterparty },
        "/v1/recurring/statuses": { items: [] },
        "/v1/categories": { groups: [] },
        "/v1/accounts": {
          items: [
            {
              id: ACCOUNT,
              name: LONG_ACCOUNT,
              kind: "current",
              status: "active",
              number: { last4: "4417" },
              currencies: [{ currency: "EUR" }],
            },
          ],
          nextCursor: null,
        },
        "/v1/space": { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
      };
      await page.clock.setFixedTime(new Date("2026-12-22T10:00:00Z"));
      await page.route("**/v1/**", (route) =>
        route.fulfill(json(answers[new URL(route.request().url()).pathname] ?? {})),
      );
      await page.goto(`/${design === "v2" ? "?design=v2" : ""}#/planning/recurring`);
      await expect(page.getByRole("heading", { name: "Регулярних платежів ще немає" })).toBeVisible();
      if (c.proposals.length > 0) {
        const list = page.getByRole("list", { name: "Знайдено в історії" });
        await expect(list.getByRole("listitem")).toHaveCount(10);
        await expect(page.getByRole("button", { name: "Показати всі" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Ще діє: Синт Стрім" })).toBeVisible();
        const long = list.getByRole("listitem").filter({ hasText: LONG_MERCHANT });
        await expect(long.getByText(LONG_MERCHANT, { exact: true })).toBeVisible();
        await expect(long).toContainText(ACCOUNT_LABEL);
        // Nothing in a row clips its content, and no row or text block is wider than its box.
        const cut = await list.evaluate((ul) =>
          [...ul.querySelectorAll<HTMLElement>("li, li *:not(svg, svg *)")]
            .filter((el) => el.clientWidth > 0)
            .filter((el) => {
              const wide = el.scrollWidth > el.clientWidth;
              const clips = getComputedStyle(el).overflow !== "visible";
              if (clips) return wide || el.scrollHeight > el.clientHeight;
              return wide && el.matches("li, .rec-proposal-text, .rec-proposal-text *, .rec-amount");
            })
            .map((el) => `${el.tagName} ${el.className}: ${el.textContent.slice(0, 40)}`),
        );
        expect(cut).toEqual([]);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBe(0);
      const dir = process.env["WS_SHOT_DIR"] ?? "test-results";
      await page.screenshot({ path: `${dir}/bud07-${c.name}-${design}.png`, fullPage: true });
    });
