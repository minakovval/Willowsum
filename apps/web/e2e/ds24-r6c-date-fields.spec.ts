import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { World, eur } from "./world.ts";

/**
 * DS-24@ui-base FR 1 (ui-base R6, part 2) in a real browser at 1280 px: the form «Додати вручну» of the recurring
 * payments uses the DateField of the design system (a button with the calendar, the date in the locale's format, the
 * chosen day) in place of the browser's `<input type="date">`; the page does not scroll sideways. Synthetic data,
 * answered in the browser; the screenshot goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

test("DS-24@ui-base FR 1: the anchor and end dates of «Додати вручну» are date fields with a calendar; the chosen day is shown", async ({
  page,
}) => {
  const answers: Record<string, unknown> = {
    "/v1/categories": { groups: [] },
    "/v1/accounts": { items: [], nextCursor: null },
    "/v1/space": { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" },
  };
  await page.route("**/v1/**", (route) =>
    route.fulfill(json(answers[new URL(route.request().url()).pathname] ?? {})),
  );
  await page.goto("/#/planning/recurring/new");
  await expect(page.locator('input[type="date"]')).toHaveCount(0);
  const anchor = page.getByRole("textbox", { name: /^Рахувати списання від/ });
  await expect(page.locator(".ws-date-frame", { hasText: "сьогодні" })).toHaveCount(1);
  await page.getByRole("textbox", { name: /^Дата завершення/ }).click();
  const calendar = page.getByRole("dialog", { name: "Оберіть дату" });
  await expect(calendar).toBeVisible();
  await calendar
    .getByRole("gridcell", { name: /\b15\b/ })
    .first()
    .click();
  await expect(page.getByRole("textbox", { name: /^Дата завершення/ })).not.toHaveValue("");
  await anchor.click();
  await expect(page.getByRole("dialog", { name: "Оберіть дату" })).toBeVisible();
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/ds24-r6c-date-fields-1280.png" });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
});

/*
 * The other places of the DateField, on the real stack with long synthetic texts (review of PR 1398): the trigger of the
 * calendar must show the whole date, wrap nowhere and clip nowhere, in a narrow popup row too. Screenshots go to
 * `WS_SHOT_DIR` (docs/design/ds24-r6c/).
 */
const LONG_ACCOUNT = "Накопичувальний рахунок для відпустки всією родиною з довгою"; // 60 characters
const LONG_CATEGORY = "Дуже довга назва категорії витрат для перевірки переносу ряд";
const LONG_LOAN = "Довгострокова позика на обладнання для майстерні з дуже довгою назвою у банку";
const shotDir = process.env["WS_SHOT_DIR"] ?? "test-results";

/** The triggers of the calendar inside `scope`: whole text visible (no clipping), inside the viewport. */
async function expectTriggersIntact(page: Page, scope: Locator, count: number) {
  const triggers = scope.locator("[aria-haspopup='dialog']");
  await expect(triggers).toHaveCount(count);
  const boxes = await triggers.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        label: el.getAttribute("aria-label") ?? el.textContent ?? "",
        clipped: Math.max(
          el.scrollWidth - el.clientWidth,
          // A typed field: the frame holds the text, the grey «· сьогодні» and the chevron.
          ...(el.closest(".ws-date-frame")
            ? [el.closest(".ws-date-frame")!.scrollWidth - el.closest(".ws-date-frame")!.clientWidth]
            : []),
          ...[...el.querySelectorAll(".ws-select-value")].map((v) => v.scrollWidth - v.clientWidth),
        ),
        inside: r.left >= 0 && r.right <= document.documentElement.clientWidth,
        width: r.width,
      };
    }),
  );
  for (const b of boxes) {
    expect(b.clipped, `${b.label}: text clipped`).toBeLessThanOrEqual(0);
    expect(b.inside, `${b.label}: outside the window`).toBe(true);
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
}

test("DS-24@ui-base FR 1: the date triggers of the filter popup, the recurring form, the debt row and the close dialog show the whole date with long texts at 1280 px", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const world = await World.create(browser);
  try {
    const p = world.page;
    await p.setViewportSize({ width: 1280, height: 900 });
    const tree = await world.api<{ groups: { id: string; kind: string }[] }>("GET", "/v1/categories");
    const expense = tree.groups.find((g) => g.kind === "expense")!;
    await world.api("POST", "/v1/categories", { name: LONG_CATEGORY, groupId: expense.id });
    const account = await world.account({
      kind: "current",
      name: LONG_ACCOUNT,
      balance: eur("500.00"),
      balanceDate: "2026-11-01",
    });
    await world.transaction(account, "-9.99", "2026-11-05", LONG_CATEGORY, "PAYPAL");
    await world.account({
      kind: "loan",
      name: LONG_LOAN,
      balance: eur("12345.67"),
      balanceDate: "2026-01-01",
      annualRate: "6",
      monthlyPayment: "250.00",
    });

    // The chosen 15th is «today» in this test whatever the calendar day is, so the grey «· сьогодні» always narrows the
    // 248 px field (the day the red run 49470856976 came on); the clock of the page is fixed, the server's is not used.
    await p.context().clock.setFixedTime(new Date("2026-12-15T10:00:00+02:00"));
    // 1. The filter popup «Період»: from / to in the narrow `.ws-filter-range`, a date chosen, so the long text shows.
    await p.goto("/#/money/transactions");
    await p.getByRole("button", { name: /^Фільтри/ }).click();
    await p.getByRole("button", { name: /^Період/ }).click();
    const period = p.locator(".ws-filter-range").first();
    await expectTriggersIntact(p, period, 2);
    await p.screenshot({ path: `${shotDir}/filter-period-long-1280.png` });
    await period.getByRole("textbox", { name: /^від/i }).click();
    await p
      .getByRole("dialog", { name: "Оберіть дату" })
      .getByRole("gridcell", { name: /\b15\b/ })
      .first()
      .click();
    await expectTriggersIntact(p, period, 2);
    await p.screenshot({ path: `${shotDir}/filter-period-chosen-1280.png` });

    // 2. The recurring form with 60-character names in the selects and a chosen end date.
    await p.goto("/#/planning/recurring/new");
    const form = p.locator("main");
    await form
      .getByRole("textbox", { name: /^Назва/ })
      .fill("Дуже довга назва регулярного платежу для перевірки");
    // The category list is long, so it is the shared select «з пошуком» (CMP-03 AC4); the accounts are a short list.
    await form.getByRole("button", { name: /^Категорія/ }).click();
    await p.getByRole("option", { name: LONG_CATEGORY }).click();
    const accounts = form.getByLabel("Рахунок");
    const value = await accounts.locator("option", { hasText: LONG_ACCOUNT }).getAttribute("value");
    await accounts.selectOption(value!);
    await expect(p.getByRole("textbox", { name: /^Рахувати списання від/ })).toBeVisible();
    await p.getByRole("textbox", { name: /^Дата завершення/ }).click();
    await p
      .getByRole("dialog", { name: "Оберіть дату" })
      .getByRole("gridcell", { name: /\b15\b/ })
      .first()
      .click();
    await p.screenshot({ path: `${shotDir}/recurring-form-long-1280.png`, fullPage: true });
    await expectTriggersIntact(p, form, 2);

    // 3. The debt plan with a one-off payment row (long loan name in the picker).
    await p.goto("/#/planning/debts/plan");
    // The filled recurring form is not saved: leaving it asks first (CMP-21@ds FR 6).
    await p.getByRole("alertdialog").getByRole("button", { name: "Не зберігати" }).click();
    await p.getByRole("button", { name: "Додати разовий платіж" }).click();
    const oneOff = p.locator(".debts-oneoff");
    await expect(oneOff).toHaveCount(1);
    await p.screenshot({ path: `${shotDir}/debt-oneoff-long-1280.png` });
    await expectTriggersIntact(p, oneOff, 1);
    await oneOff.locator("button[aria-haspopup='dialog']").click();
    // A month-only field (П-6 rule 5): the 12 months of the year, no day.
    const months = p.getByRole("dialog", { name: "Оберіть місяць" });
    await expect(months.locator("[data-month]")).toHaveCount(12);
    await months.locator("[data-month]").nth(5).click();
    await expectTriggersIntact(p, oneOff, 1);
    await p.screenshot({ path: `${shotDir}/debt-oneoff-chosen-1280.png` });

    // 4. The close-account dialog for the account with the long name.
    await p.goto(`/#/money/accounts/${account}`);
    await p.getByRole("button", { name: "Ще дії" }).click();
    // Enter instead of click: обхід дефекту #1408 — з довгою назвою рахунку меню «Ще дії»
    // відкривається під бічною панеллю, і `ws-nav-list` перехоплює клік.
    await p.getByRole("menuitem", { name: "Закрити рахунок" }).press("Enter");
    const dialog = p.getByRole("dialog", { name: /^Закрити рахунок/ });
    await expect(dialog).toBeVisible();
    await p.screenshot({ path: `${shotDir}/close-account-long-1280.png` });
    await expectTriggersIntact(p, dialog.locator(".aclose-date-row"), 1);
  } finally {
    await world.close();
  }
});
