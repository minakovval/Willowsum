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
