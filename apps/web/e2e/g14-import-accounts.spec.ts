import { expect, test } from "./fixtures.ts";
import type { Page, Route } from "@playwright/test";

/**
 * G14 parts 1–2 (release-main-flows) in a real browser at 1280 px: the step «Рахунки» with six synthetic accounts and long
 * names, and the same step when the server refuses «Створити рахунок» with 403 (IMP-08@main-flows FR 6, AC32; FR 8).
 * Answered in the browser; the screenshots go to `WS_SHOT` (a folder) or `test-results/`.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const LONG =
  "Дуже довга назва рахунку з файлу синтетичної родини зі словом БезЖодногоПропускуІБезПробілівУНазві";

const batch = {
  id: BATCH,
  name: null,
  state: "parsed",
  version: 3,
  createdAt: "2026-11-02T09:00:00Z",
  lastActionAt: "2026-11-02T09:14:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 1, rejected: 0 },
  fileList: [],
};
const row = (key: string, name: string, count: number, currency = "UAH") => ({
  parts: [{ fileId: F1, key }],
  name,
  source: "column",
  currency,
  period: { from: "2023-01-10", to: "2025-11-20" },
  rowCount: count,
  decision: null,
  accountId: null,
  into: null,
  awaitsConfirmation: false,
  balances: [],
  suggestedBalance: null,
  mergedRows: 0,
  mergedFrom: [],
  reissuedOf: [],
  balanceMissing: false,
});
const statement = {
  ...row("a6", "Картка Revolut", 40, "EUR"),
  parts: [{ fileId: F2, key: null }],
  source: "statement",
};
const rows = [
  {
    ...row("a0", LONG, 1420),
    suggestedBalance: { amount: "1500.00", currency: "UAH", source: "statement", date: "2025-11-20" },
  },
  statement,
  row("a1", "Revolut EUR", 790, "EUR"),
  row("a2", "Готівка", 610),
  row("a3", "Старий", 9),
  row("a4", "ПриватБанк 2023", 8),
  row("a5", "Дружина — картка", 3),
];

async function answer(
  page: Page,
  forbidCreate: boolean,
  stepRows: unknown[] = rows,
  accounts: unknown[] = [],
) {
  await page.route("**/v1/**", (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const send = (status: number, body: unknown) =>
      route.fulfill({
        status,
        contentType: status >= 400 ? "application/problem+json" : "application/json",
        body: JSON.stringify(body),
      });
    if (path === `/v1/import/batches/${BATCH}/decisions` && route.request().method() === "POST")
      return forbidCreate
        ? send(403, {
            type: "urn:willowsum:problem:forbidden",
            title: "FORBIDDEN",
            status: 403,
            code: "FORBIDDEN",
          })
        : send(200, { version: 4 });
    if (path === `/v1/import/batches/${BATCH}/accounts`) return send(200, { accounts: stepRows });
    if (path === `/v1/import/batches/${BATCH}/parse`)
      return send(200, {
        files: [{ fileId: F2, detected: { bank: "Revolut", currency: "EUR", mask: "…5678" } }],
      });
    if (path === `/v1/import/batches/${BATCH}`) return send(200, batch);
    if (path === "/v1/accounts") return send(200, { items: accounts, nextCursor: null });
    // IMP-08@main-flows FR 8: the step reads the member's permissions; the member may create accounts here.
    if (path === "/v1/me/permissions") return send(200, { permissions: ["accounts.create"] });
    if (path === "/v1/space")
      return send(200, { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" });
    return send(200, {});
  });
}

const shot = (name: string) => `${process.env["WS_SHOT"] ?? "test-results"}/g14-${name}-1280.png`;
const noSideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("IMP-08@main-flows AC32: the step «Рахунки» lists seven accounts by transactions, each «Створити рахунок», long names wrap", async ({
  page,
}) => {
  await answer(page, false);
  await page.goto(`/#/import/${BATCH}/accounts`);
  await expect(page.getByRole("heading", { name: "Рахунки з ваших файлів" })).toBeVisible();
  await expect(page.getByText("Буде створено рахунків: 7 · без залишку: 6")).toBeVisible();
  await expect(page.getByRole("combobox", { name: /Що зробити з рахунком/ })).toHaveCount(7);
  // AC30: the bank and the card of the statement, the balance of the first account from its file.
  await expect(page.getByText("картка ··5678")).toBeVisible();
  await expect(page.getByText(/З виписки, на/)).toBeVisible();
  expect(await noSideways(page)).toBe(0);
  await page.screenshot({ path: shot("accounts"), fullPage: true });
});

test("IMP-08@main-flows FR 8: a 403 on «Створити рахунок» says why and keeps «Далі» closed until every row has an answer", async ({
  page,
}) => {
  await answer(page, true);
  await page.goto(`/#/import/${BATCH}/accounts`);
  await expect(page.getByText("Створити рахунок тут не можна")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Далі: / })).toHaveAttribute("aria-disabled", "true");
  expect(await noSideways(page)).toBe(0);
  await page.screenshot({ path: shot("accounts-forbidden"), fullPage: true });
});

test("IMP-02@main-flows AC1: «Wise» in EUR and PLN shows «EUR, PLN» with the wallets choice; AC3: «Revolut» in EUR with GBP rows shows «EUR + GBP» and «+ додати ще валюту»", async ({
  page,
}) => {
  const REVOLUT = "00000000-0000-4000-8000-0000000000a1";
  const LONGACC = "00000000-0000-4000-8000-0000000000a2";
  await answer(
    page,
    false,
    [
      {
        ...row("a0", "Wise " + LONG, 120, "EUR"),
        currencies: ["EUR", "PLN"],
        source: "statement",
        parts: [{ fileId: F1, key: null }],
      },
      {
        ...row("a1", "Revolut", 80, "EUR"),
        currencies: ["EUR", "GBP"],
        parts: [{ fileId: F2, key: null }],
        decision: "existing",
        accountId: REVOLUT,
      },
      {
        ...row("a2", "Мій наявний " + LONG, 60, "EUR"),
        currencies: ["EUR", "GBP", "PLN"],
        parts: [{ fileId: F2, key: "a2" }],
        decision: "existing",
        accountId: LONGACC,
      },
    ],
    [
      {
        id: LONGACC,
        kind: "current",
        name: "Мій наявний " + LONG,
        status: "active",
        number: null,
        currencies: [{ currency: "EUR" }],
      },
      {
        id: REVOLUT,
        kind: "current",
        name: "Revolut",
        status: "active",
        number: null,
        currencies: [{ currency: "EUR" }],
      },
    ],
  );
  await page.goto(`/#/import/${BATCH}/accounts`);
  await expect(page.getByRole("heading", { name: "Рахунки з ваших файлів" })).toBeVisible();
  await expect(page.getByText(/виписка · EUR, PLN/)).toBeVisible();
  await expect(page.getByRole("radio", { name: "Один рахунок з гаманцями" })).toBeChecked();
  await expect(page.getByRole("radio", { name: /Окремий рахунок на кожну валюту/ })).toBeDisabled();
  await expect(page.getByText("EUR + GBP", { exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "+ додати ще валюту GBP" })).toHaveCount(2);
  expect(await noSideways(page)).toBe(0);
  await page.screenshot({ path: shot("currencies"), fullPage: true });
  // IMP-02@main-flows AC3: the checkbox of a lacking currency of an existing account, unchecked then checked, long names.
  const gbp = page.getByRole("checkbox", { name: "+ додати ще валюту GBP" }).first();
  await expect(gbp).not.toBeChecked();
  await page.screenshot({ path: shot("add-currency-unchecked"), fullPage: true });
  await gbp.check();
  await expect(gbp).toBeChecked();
  expect(await noSideways(page)).toBe(0);
  await page.screenshot({ path: shot("add-currency-checked"), fullPage: true });
});

test("IMP-08@main-flows AC26: the row gained «Категорії» — «!» in the row of steps (screenshot at 1280 px)", async ({
  page,
}) => {
  await answer(page, false);
  let applicable = false;
  // Later routes win: the batch lists its file and the categories answer changes between the two visits.
  await page.route(`**/v1/import/batches/${BATCH}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...batch, fileList: [{ id: F1, name: "Моно.csv", status: "accepted" }] }),
    }),
  );
  await page.route(`**/v1/import/batches/${BATCH}/files/${F1}/categories`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ applicable, categories: [], mode: "carry" }),
    }),
  );
  await page.goto(`/#/import/${BATCH}/accounts`);
  await expect(page.getByRole("heading", { name: "Рахунки з ваших файлів" })).toBeVisible();
  // CMP-14@main-flows: the row is always the same five; a step with nothing to choose says so and does not open.
  const notNeeded = page.getByRole("button", { name: "Крок 3: Категорії — не потрібен" });
  await expect(notNeeded).toBeDisabled();
  await expect(notNeeded).toHaveAttribute("data-state", "unavailable");
  applicable = true;
  await page.reload();
  const marked = page.getByRole("button", { name: /Категорії — є нове/ });
  await expect(marked).toBeVisible();
  await expect(marked).toHaveAttribute("data-state", "error");
  expect(await noSideways(page)).toBe(0);
  await page.screenshot({ path: shot("accounts-new-step"), fullPage: true });
});

test("IMP-02@main-flows AC2: «Винести в окремий рахунок» and «Приєднати рахунок як гаманець» under the table, long names wrap (screenshot at 1280 px)", async ({
  page,
}) => {
  const WISE = "00000000-0000-4000-8000-0000000000a1";
  const MONO = "00000000-0000-4000-8000-0000000000a3";
  const item = (id: string, name: string, codes: string[]) => ({
    id,
    kind: "current",
    name,
    status: "active",
    number: null,
    currencies: codes.map((currency) => ({ currency })),
  });
  await answer(
    page,
    false,
    [],
    [item(WISE, "Wise " + LONG, ["EUR", "PLN"]), item(MONO, "Моно " + LONG, ["UAH"])],
  );
  await page.goto(`/#/import/${BATCH}/accounts`);
  await expect(page.getByRole("heading", { name: "Наявні рахунки: гаманці" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Винести в окремий рахунок гаманець PLN/ })).toBeVisible();
  expect(await noSideways(page)).toBe(0);
  await page.screenshot({ path: shot("wallets"), fullPage: true });
});

test("IMP-08@main-flows FR 7, AC43: a row whose account currency was not recognised is not sent; a refusal names the account; the focus ring is not clipped", async ({
  page,
}) => {
  const several = (fileId: string, name: string, currencies: string[]) => ({
    ...row("own", name, 0, "UAH"),
    parts: [{ fileId, key: null }],
    source: "statement",
    currency: null,
    currencies,
    rowCount: null,
  });
  const ACCOUNT = {
    id: "00000000-0000-4000-8000-0000000000a9",
    kind: "current",
    name: "Основна картка",
    status: "active",
    number: null,
    currencies: [{ currency: "UAH" }],
  };
  await answer(
    page,
    false,
    [
      several(F1, "Мандрівна картка", ["EUR", "UAH", "USD"]),
      several(F2, "Запасна картка", ["EUR", "USD"]),
      row("a1", "Готівка", 61),
      row("a2", "Скарбничка", 12),
    ],
    [ACCOUNT],
  );
  const sent: { account: string; action: string }[][] = [];
  await page.route(`**/v1/import/batches/${BATCH}/decisions`, (route) => {
    const list = (route.request().postDataJSON() as { decisions: (typeof sent)[number] }).decisions;
    sent.push(list);
    const i = list.findIndex((d) => d.action === "create" && d.account === "a2");
    return route.fulfill(
      i < 0
        ? { status: 200, contentType: "application/json", body: JSON.stringify({ version: 4 }) }
        : {
            status: 422,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "urn:willowsum:problem:import-decision-invalid",
              title: "IMPORT_DECISION_INVALID",
              status: 422,
              code: "IMPORT_DECISION_INVALID",
              errors: [{ in: "body", path: `decisions[${i}]`, issue: "ACCOUNT_NAME_REQUIRED" }],
            }),
          },
    );
  });
  await page.goto(`/#/import/${BATCH}/accounts`);
  await expect(page.getByText(/Валюту цього рахунку не розпізнано/)).toHaveCount(2);
  await expect.poll(() => sent.map((s) => s.map((d) => d.account))).toEqual([["a1", "a2"], ["a1"]]);
  await expect(page.getByRole("alert")).toContainText("Скарбничка: немає назви для нового рахунку");
  const next = page.getByRole("button", { name: /^Далі: / });
  await expect(next).toHaveAttribute("aria-disabled", "true");
  // The cell clips: the ring (2 px at 2 px) needs at least 4 px on every side of each control.
  const gaps = await page.locator("td.ws-dtable-decision").evaluateAll((cells) =>
    cells.flatMap((cell) => {
      const c = cell.getBoundingClientRect();
      return [...cell.querySelectorAll("select, input:not([type])")].map((el) => {
        const r = el.getBoundingClientRect();
        return Math.min(r.top - c.top, c.bottom - r.bottom, r.left - c.left, c.right - r.right);
      });
    }),
  );
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(4);
  expect(await noSideways(page)).toBe(0);
  await page.screenshot({ path: shot("accounts-unknown-currency"), fullPage: true });
  await page
    .getByRole("combobox", { name: /Що зробити з рахунком Мандрівна картка/ })
    .selectOption("existing");
  await page
    .getByRole("combobox", { name: /Мандрівна картка/ })
    .nth(1)
    .selectOption(ACCOUNT.id);
  await expect(page.getByText(/Валюту цього рахунку не розпізнано/)).toHaveCount(1);
  await page.screenshot({ path: shot("accounts-unknown-currency-existing"), fullPage: true });
  await page.getByRole("combobox", { name: /Що зробити з рахунком Запасна картка/ }).selectOption("skip");
  await page.getByRole("combobox", { name: /Що зробити з рахунком Скарбничка/ }).selectOption("skip");
  await expect(next).not.toHaveAttribute("aria-disabled", "true");
});

/** IMP-08@main-flows FR 7: the currency of each account, with the server's answers made here (the server is its own PR). */
test.describe("account currency", () => {
  test.use({ deviceScaleFactor: 2 });

  const reading = (
    currency: string | null,
    multiCurrency: boolean,
    currencyBasis: string,
    currencyBasisColumn: string | null = null,
  ) => ({ currency, multiCurrency, currencyBasis, currencyBasisColumn });
  const travel = (r: ReturnType<typeof reading>) => ({
    ...row("t1", "Картка для подорожей", 240),
    ...r,
    currencies: ["EUR", "PLN"],
  });
  const family = {
    ...row("t2", "Родинна картка", 130),
    ...reading(null, true, "column", "Валюта рахунку"),
    currencies: ["UAH", "EUR"],
  };
  const savings = {
    ...row("t3", "Заощадження", 24),
    ...reading(null, false, "unknown"),
    currencies: ["EUR"],
  };
  const wrong = reading("EUR", false, "header", "Валюта операції");
  const chosen = reading("UAH", false, "chosen");
  const money = (amount: string, currency = "UAH") => ({ amount, currency });
  const effect = (balanceCheck: "matches" | "differs") => ({
    previous: wrong,
    next: chosen,
    rowsChanged: 12,
    rowsToAsk: 2,
    balanceCheck,
    examples: [
      {
        date: "2025-10-04",
        description: "Квитки на потяг",
        before: money("-48.00", "EUR"),
        after: money("-2236.80"),
        purchase: money("-48.00", "EUR"),
      },
      {
        date: "2025-10-11",
        description: "Кавʼярня біля вокзалу у місті з довгою назвою",
        before: money("-27.00", "PLN"),
        after: money("-305.10"),
        purchase: money("-27.00", "PLN"),
      },
      {
        date: "2025-10-19",
        description: "Повернення за готель",
        before: money("96.00", "EUR"),
        after: null,
        purchase: null,
      },
    ],
  });

  async function open(page: Page, balanceCheck: "matches" | "differs") {
    const saved: unknown[] = [];
    await answer(page, false);
    await page.route("**/v1/import/batches/*/accounts", (route) =>
      route.fulfill({
        json: { accounts: [travel(saved.length > 0 ? chosen : wrong), family, savings] },
      }),
    );
    await page.route("**/v1/import/batches/*/account-currency/preview", (route) =>
      route.fulfill({ json: effect(balanceCheck) }),
    );
    await page.route("**/v1/import/batches/*/decisions", (route) => {
      const body = route.request().postDataJSON() as { decisions: { kind: string }[] };
      saved.push(...body.decisions.filter((d) => d.kind === "account-currency"));
      return route.fulfill({ json: { version: 4 } });
    });
    await page.goto(`/#/import/${BATCH}/accounts`);
    await expect(page.getByRole("heading", { name: "Рахунки з ваших файлів" })).toBeVisible();
    return saved;
  }

  const chooseUah = async (page: Page) => {
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("radio", { name: /В одній валюті/ }).click();
    await dialog.getByRole("button", { name: /^Валюта рахунку/ }).click();
    await page.getByRole("option", { name: /· UAH ·/ }).click();
    await expect(dialog.getByText("Зміниться транзакцій: 12 з 240")).toBeVisible();
  };

  test("IMP-08@main-flows AC44: every account row says its currency and the ground, with «Змінити» or «Вказати»", async ({
    page,
  }) => {
    await open(page, "matches");
    await expect(page.getByText("EUR · одна валюта")).toBeVisible();
    await expect(page.getByText("Припущення за заголовком колонки «Валюта операції»")).toBeVisible();
    await expect(page.getByText("UAH, EUR · кілька валют", { exact: true })).toBeVisible();
    await expect(page.getByText("Валюту рахунку не визначено")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Змінити валюту рахунку/ })).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Вказати валюту рахунку Заощадження" })).toBeVisible();
    expect(await noSideways(page)).toBe(0);
    // In a tall row the name, the count and the choice start on one line: the cells are top-aligned.
    for (const tr of await page.locator(".imp-accounts tbody tr").all()) {
      const tops = await tr
        .locator(".imp-acc-name, .imp-acc-count, .imp-acc-decision")
        .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
    }
    await page.screenshot({ path: shot("currency-rows"), fullPage: true });
  });

  test("IMP-08@main-flows AC46, AC47: the dialog shows what changes, why and the balance; «Застосувати» saves and the row says «Вказали ви»", async ({
    page,
  }) => {
    const saved = await open(page, "matches");
    const change = page.getByRole("button", { name: "Змінити валюту рахунку Картка для подорожей" });
    await change.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.screenshot({ path: shot("currency-dialog-open") });
    await dialog.screenshot({ path: shot("currency-dialog-open-crop") });
    await chooseUah(page);
    await expect(dialog.getByText("Залишок із файлу сходиться з новим прочитанням.")).toBeVisible();
    expect(saved).toHaveLength(0);
    // Without scrolling: the count, why it was read otherwise and how it is read now.
    for (const text of ["Зміниться транзакцій: 12 з 240", "Чому було інакше:", "Тепер:"])
      await expect(dialog.getByText(text)).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: shot("currency-preview") });
    await dialog.screenshot({ path: shot("currency-preview-crop") });
    // The dialog's body scrolls: the rest of the preview (the reason, the balance, the questions).
    await dialog.getByText("Залишок із файлу сходиться з новим прочитанням.").scrollIntoViewIfNeeded();
    await dialog.getByRole("button", { name: "Перечитати файл з цим вибором" }).focus();
    await dialog.screenshot({ path: shot("currency-preview-end-crop") });
    await dialog.getByRole("button", { name: "Перечитати файл з цим вибором" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("UAH · одна валюта")).toBeVisible();
    await expect(page.getByText("Вказали ви")).toBeVisible();
    await expect(change).toBeFocused();
    expect(saved).toHaveLength(1);
    await page.screenshot({ path: shot("currency-applied"), fullPage: true });
  });

  test("IMP-08@main-flows FR 7: «Спробувати ще раз» by the keyboard keeps focus in the dialog and Esc closes it", async ({
    page,
  }) => {
    await open(page, "matches");
    let n = 0;
    await page.route("**/v1/import/batches/*/account-currency/preview", (route) =>
      n++ === 0 ? route.fulfill({ status: 500, json: {} }) : route.fulfill({ json: effect("matches") }),
    );
    await page.getByRole("button", { name: "Змінити валюту рахунку Картка для подорожей" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("radio", { name: /У кількох валютах/ }).click();
    await dialog.getByRole("button", { name: "Спробувати ще раз" }).press("Enter");
    await expect(dialog.getByText("Зміниться транзакцій: 12 з 240")).toBeVisible();
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("IMP-08@main-flows AC46: a balance that does not agree is a warning in the dialog", async ({
    page,
  }) => {
    await open(page, "differs");
    await page.getByRole("button", { name: "Змінити валюту рахунку Картка для подорожей" }).click();
    await chooseUah(page);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText(/не сходиться з новим прочитанням/)).toBeVisible();
    await page.screenshot({ path: shot("currency-differs") });
    await dialog.screenshot({ path: shot("currency-differs-crop") });
    await dialog.getByText(/не сходиться з новим прочитанням/).scrollIntoViewIfNeeded();
    await dialog.screenshot({ path: shot("currency-differs-end-crop") });
  });
});

test.describe("the currency line of a row, light theme, device scale 2", () => {
  test.use({ deviceScaleFactor: 2, colorScheme: "light" });

  test("IMP-08@main-flows FR 7: every variant of the currency line wraps a long column name (screenshot at 1280 px)", async ({
    page,
  }) => {
    const EUR_ONLY = "00000000-0000-4000-8000-0000000000a4";
    const TWO = "00000000-0000-4000-8000-0000000000a5";
    const COLUMN = "Валюта операції за випискою БезЖодногоПропускуІБезПробілівУНазвіКолонки";
    const read = (
      key: string,
      name: string,
      currency: string | null,
      currencyBasis: string,
      currencyBasisColumn: string | null = null,
      over: Record<string, unknown> = {},
    ) => ({
      ...row(key, name, 40),
      currency,
      currencies: [currency ?? "EUR"],
      multiCurrency: false,
      currencyBasis,
      currencyBasisColumn,
      ...over,
    });
    const account = (id: string, name: string, codes: string[]) => ({
      id,
      kind: "current",
      name,
      status: "active",
      number: null,
      currencies: codes.map((currency) => ({ currency })),
    });
    await answer(
      page,
      false,
      [
        read("c1", "За заголовком " + LONG, "EUR", "header", COLUMN),
        read("c2", "Кілька валют", null, "column", COLUMN, {
          multiCurrency: true,
          currencies: ["UAH", "EUR"],
        }),
        read("c3", "Не визначено", null, "unknown"),
        read("c4", "Рівні суми", "UAH", "equal-amounts"),
        read("c5", "Вказана вами", "UAH", "chosen"),
        read("c6", "За колонкою без назви", "UAH", "column"),
        read("c7", "За заголовком без назви", "UAH", "header"),
        read("c8", "Як наявний", "UAH", "account"),
        read("c9", "Мій наявний в євро", "EUR", "header", COLUMN, {
          currencies: ["EUR", "PLN"],
          decision: "existing",
          accountId: EUR_ONLY,
        }),
        read("c10", "Мій наявний у двох валютах", "UAH", "column", COLUMN, {
          decision: "existing",
          accountId: TWO,
        }),
      ],
      [account(EUR_ONLY, "Євро " + LONG, ["EUR"]), account(TWO, "Дві валюти", ["UAH", "EUR"])],
    );
    await page.goto(`/#/import/${BATCH}/accounts`);
    await expect(page.getByRole("heading", { name: "Рахунки з ваших файлів" })).toBeVisible();
    for (const words of [
      `Припущення за заголовком колонки «${COLUMN}»`,
      `За колонкою «${COLUMN}»`,
      "UAH, EUR · кілька валют",
      "Валюту рахунку не визначено",
      "Файл не називає валюту рахунку",
      "Вкажіть валюту, щоб створити рахунок.",
      "Припущення: суми в рядках збігаються",
      "Вказали ви",
      "За колонкою файлу",
      "Припущення за заголовком колонки",
      "Валюта наявного рахунку",
      "Валюта наявного рахунку, замінити її не можна",
    ])
      await expect(page.getByText(words, { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "+ додати ще валюту PLN" })).toBeVisible();
    expect(await noSideways(page)).toBe(0);
    // No line of the account's cell is wider than the cell: the long column name wraps.
    const overflow = await page
      .locator(".imp-acc-currency .imp-note")
      .evaluateAll((lines) =>
        Math.max(
          ...lines.map(
            (l) => l.getBoundingClientRect().right - l.closest("td")!.getBoundingClientRect().right,
          ),
        ),
      );
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: shot("accounts-currency-line"), fullPage: true });
  });
});

/**
 * IMP-08@main-flows FR 21 (IMP-08@import FR 22): files of one account. The server's grouping is made here: a proven
 * group is one row until the files get decisions of their own, an offered group stays separate rows with the offer.
 */
test.describe("files of one account", () => {
  test.use({ deviceScaleFactor: 2, colorScheme: "light" });

  const id = (i: number) => `00000000-0000-4000-8000-000000000${String(100 + i)}`;
  const span = (from: string, to: string) => ({ from, to });
  const ELEVEN = [
    ...[2017, 2018, 2019, 2020].map((y) => span(`${y}-01-01`, `${y}-12-31`)),
    span("2021-01-01", "2021-03-11"),
    span("2021-05-05", "2021-12-31"),
    ...[2022, 2023, 2024, 2025].map((y) => span(`${y}-01-01`, `${y}-12-31`)),
    span("2026-01-01", "2026-11-30"),
  ];
  const NAME = "Мостобанк ··0000 UAH";

  interface Decision {
    kind: string;
    fileId: string;
    intoFile?: string;
    name?: string;
  }

  async function open(
    page: Page,
    files: readonly { from: string; to: string }[],
    status: "proven" | "offered",
    reasons: string[],
    gaps: { from: string; to: string }[],
  ) {
    const own = new Map<string, Decision>();
    const single = (i: number) => ({
      ...row("own", NAME, 0),
      parts: [{ fileId: id(i), key: null }],
      source: "statement",
      currencies: ["UAH"],
      rowCount: null,
      period: files[i]!,
      suggestedBalance: {
        amount: `${1000 + i * 100}.00`,
        currency: "UAH",
        source: "statement",
        date: files[i]!.to,
      },
      name: null,
      suggestedName: NAME,
      joined: null as unknown,
      offer: null as unknown,
    });
    const together = (how: "proven" | "offered") => {
      const all = files.map((_, i) => single(i));
      return {
        ...all[0]!,
        parts: all.flatMap((r) => r.parts),
        period: span(files[0]!.from, files[files.length - 1]!.to),
        suggestedBalance: all[all.length - 1]!.suggestedBalance,
        joined: { status: how, reasons, gaps },
      };
    };
    const accounts = () => {
      const decided = [...own.values()];
      if (decided.some((d) => d.intoFile)) return [together(status)];
      if (decided.length === 0 && status === "proven") return [together("proven")];
      return files.map((_, i) => ({
        ...single(i),
        name: own.get(id(i))?.name ?? null,
        decision: own.has(id(i)) ? "create" : null,
        offer:
          decided.length === 0 && status === "offered"
            ? { fileIds: files.map((_, n) => id(n)), reasons }
            : null,
      }));
    };
    await answer(page, false);
    await page.route(`**/v1/import/batches/${BATCH}`, (route) =>
      route.fulfill({
        json: {
          ...batch,
          files: { accepted: files.length, rejected: 0 },
          fileList: files.map((_, i) => ({ id: id(i), fileName: `synthetic-statement-${i + 1}.csv` })),
        },
      }),
    );
    await page.route(`**/v1/import/batches/${BATCH}/parse`, (route) =>
      route.fulfill({
        json: {
          files: files.map((f, i) => ({
            fileId: id(i),
            detected: { bank: "Мостобанк", currency: "UAH" },
            checks: { currency: "UAH", bounds: { start: f.from, end: f.to } },
          })),
        },
      }),
    );
    await page.route(`**/v1/import/batches/${BATCH}/accounts`, (route) =>
      route.fulfill({ json: { accounts: accounts() } }),
    );
    await page.route(`**/v1/import/batches/${BATCH}/decisions`, (route) => {
      for (const d of (route.request().postDataJSON() as { decisions: Decision[] }).decisions)
        if (d.kind === "file-account") own.set(d.fileId, d);
      return route.fulfill({ json: { version: 4 } });
    });
    await page.goto(`/#/import/${BATCH}/accounts`);
    await expect(page.getByRole("heading", { name: "Рахунки з ваших файлів" })).toBeVisible();
  }

  /**
   * The whole page in a viewport of its height, so the sticky bar stands at the bottom, with nothing focused: the skip
   * link is not painted over the table.
   */
  const exact = async (page: Page, name: string) => {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: 1280, height: Math.max(800, height) });
    await page.screenshot({ path: `${process.env["WS_SHOT"] ?? "test-results"}/${name}.png` });
    await page.setViewportSize({ width: 1280, height: 800 });
  };
  const rowsOf = (page: Page) => page.locator(".imp-accounts tbody tr");

  test("IMP-08@main-flows AC51, AC55, AC56: eleven files of one account are one row; «Розділити» and «Об’єднати назад»", async ({
    page,
  }) => {
    await open(page, ELEVEN, "proven", [], [span("2021-03-12", "2021-05-04")]);
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(page.getByText("Один рахунок · 11 файлів · 2017–2026")).toBeVisible();
    await expect(page.getByText(/Немає операцій за .*2021.*: жоден файл не покриває ці дні\./)).toBeVisible();
    await expect(page.getByText("Буде створено рахунків: 1")).toBeVisible();
    expect(await noSideways(page)).toBe(0);
    await exact(page, "joined-11-files");
    await page.getByRole("button", { name: /^Розділити/ }).click();
    await expect(rowsOf(page)).toHaveCount(11);
    const back = page.getByRole("button", { name: "Об’єднати назад" });
    await expect(back).toBeFocused();
    await expect(page.getByText("Буде створено рахунків: 11")).toBeVisible();
    expect(await noSideways(page)).toBe(0);
    await exact(page, "split");
    await back.click();
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(page.getByRole("button", { name: /^Розділити/ })).toBeFocused();
  });

  test("IMP-08@main-flows AC53: an offer is one line and «Об’єднати» makes one row the person joined", async ({
    page,
  }) => {
    await open(page, ELEVEN.slice(0, 3), "offered", ["balance-mismatch"], []);
    await expect(rowsOf(page)).toHaveCount(3);
    await expect(page.getByText(/Схоже, це один рахунок: ще\s2\sфайли/)).toHaveCount(1);
    expect(await noSideways(page)).toBe(0);
    await exact(page, "offer");
    await page.getByRole("button", { name: "Об’єднати", exact: true }).click();
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(page.getByText(/Об’єднано вами/)).toBeVisible();
  });
});

/** IMP-08@main-flows FR 7: the offered account and why. The server's offers are made here; names are invented. */
test.describe("the offered account", () => {
  test.use({ deviceScaleFactor: 2, colorScheme: "light" });

  const MINE = "00000000-0000-4000-8000-0000000000a1";
  const SPARE = "00000000-0000-4000-8000-0000000000a2";
  const account = (id: string, name: string) => ({
    id,
    kind: "current",
    name,
    status: "active",
    number: null,
    currencies: [{ currency: "UAH" }],
  });
  const file = (fileId: string, proposed: unknown, over: Record<string, unknown> = {}) => ({
    ...row("own", "Приклад Банк", 120),
    parts: [{ fileId, key: null }],
    source: "statement",
    currencies: ["UAH"],
    proposed,
    ...over,
  });
  const joinedParts = [F1, F2].map((fileId) => ({ fileId, key: null }));

  async function open(page: Page, rows: unknown[], fileNames: string[]) {
    await answer(page, false, rows, [account(MINE, "Повсякденний"), account(SPARE, "Мостобанк заощадження")]);
    await page.route(`**/v1/import/batches/${BATCH}`, (route) =>
      route.fulfill({
        json: { ...batch, fileList: fileNames.map((fileName, i) => ({ id: [F1, F2][i], fileName })) },
      }),
    );
    await page.route(`**/v1/import/batches/${BATCH}/parse`, (route) =>
      route.fulfill({ json: { files: [] } }),
    );
    await page.goto(`/#/import/${BATCH}/accounts`);
    await expect(page.getByRole("heading", { name: "Рахунки з ваших файлів" })).toBeVisible();
  }

  test("IMP-08@main-flows AC57: a sure offer is chosen on a joined row and on a single one, with the reasons", async ({
    page,
  }) => {
    await open(
      page,
      [
        file(
          F1,
          { accountId: MINE, sure: true, reasons: [{ kind: "operations", matched: 18, checked: 20 }] },
          { parts: joinedParts, joined: { status: "proven", reasons: [], gaps: [] } },
        ),
        {
          ...row("a1", "Мостобанк ··0000", 61),
          proposed: { accountId: SPARE, sure: true, reasons: [{ kind: "number" }] },
        },
      ],
      ["qx7_2025-11.csv", "qx8_2025-12.csv"],
    );
    await expect(page.getByText(/^Це\sваш\sрахунок/)).toHaveCount(2);
    await expect(page.getByText(/18\sз\s20\sперевірених\sоперацій\sуже\sє\sв\sньому/)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Обрати цей рахунок/ })).toHaveCount(0);
    expect(await noSideways(page)).toBe(0);
    await page.screenshot({ path: shot("proposal-sure"), fullPage: true });
  });

  test("IMP-08@main-flows AC58: an unsure offer is marked and not chosen; one quiet button chooses it", async ({
    page,
  }) => {
    await open(
      page,
      [
        file(
          F1,
          { accountId: MINE, sure: false, reasons: [{ kind: "balance", date: "2025-11-20" }] },
          { name: null },
        ),
        {
          ...row("a1", "Витрати 2025", 61),
          proposed: { accountId: SPARE, sure: false, reasons: [{ kind: "only-bank" }] },
        },
      ],
      ["qx7_2025-11.csv"],
    );
    await expect(page.getByText("Рахунок UAH", { exact: true })).toBeVisible();
    await expect(page.getByText(/^Можливо,\sце\sваш\sрахунок/)).toHaveCount(2);
    expect(await noSideways(page)).toBe(0);
    await page.screenshot({ path: shot("proposal-unsure"), fullPage: true });
    await page.getByRole("button", { name: "Обрати цей рахунок для Рахунок UAH" }).click();
    const check = page.getByText(/Перевірте,\sчи\sце\sтой\sрахунок/);
    await expect(check).toBeVisible();
    await expect(page.locator("[data-focus^='proposal-']:focus")).toContainText("Перевірте");
  });
});
