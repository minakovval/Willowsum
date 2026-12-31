import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { skippableRow } from "./accountSkip.ts";
import type { AccountRow } from "./accountsApi.ts";
import type { AccountItem } from "./api.ts";
import { readingOf } from "./engine/test/fixtures.ts";

/**
 * IMP-08@main-flows FR 6, FR 8, FR 12 (owner, 2026-12-30): «Рахунки» disappears when everything is clear — one account,
 * its currency known, no similar account in the space. Synthetic data only; every request of the page is answered.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const ACC1 = "00000000-0000-4000-8000-000000000a01";
const PARSE = "00000000-0000-4000-8000-0000000000a1";
const review = `#${importPath(BATCH, "review")}`;
const FILE = `/v1/import/batches/${BATCH}/files/${F1}`;
const ok = (body: unknown): Reply => ({ status: 200, body });

const row = (over: Record<string, unknown> = {}) =>
  ({
    parts: [{ fileId: F1, key: null }],
    name: "synthetic-report",
    source: "statement",
    currency: "UAH",
    currencyBasis: "column",
    currencyBasisColumn: "Currency",
    multiCurrency: false,
    period: { from: "2026-11-01", to: "2026-11-26" },
    rowCount: 26,
    decision: null,
    accountId: null,
    into: null,
    awaitsConfirmation: false,
    proposed: null,
    suggestedBalance: { currency: "UAH", amount: "103260.02", source: "statement", date: "2026-11-26" },
    ...over,
  }) as unknown as AccountRow;

const account = (over: Record<string, unknown> = {}) =>
  ({
    id: ACC1,
    kind: "current",
    group: "cash",
    name: "Daily",
    number: { last4: "4417", masked: "··4417" },
    status: "active",
    currencies: [{ currency: "UAH" }],
    ...over,
  }) as unknown as AccountItem;

const AGREE = [{ kind: "balance-chain", status: "verified" }];

interface Model {
  rows?: AccountRow[];
  accounts?: AccountItem[];
  controls?: { kind: string; status: string }[];
  /** The file is read by the new engine. */
  engine?: boolean;
  /** An error row of the file: a question of «Перевірка». */
  errors?: boolean;
  accountsFail?: boolean;
  refuse?: boolean;
  /** A balance of the file changes by another sum than an operation: told, not asked (IMP-17). */
  missing?: boolean;
}

const GAP = { code: "checksum-mismatch", difference: "250.00", choices: ["update", "keep"] };

/** The reading of such a file: one balance is 250 away from its operation. */
const OUT = {
  status: "mismatch",
  groups: [
    {
      account: "1",
      currency: "UAH",
      status: "mismatch",
      reason: "check-failed",
      difference: { kind: "balance-chain", value: "250.00" },
      review: [2],
    },
  ],
  outOfMovement: [],
};

function api(m: Model = {}) {
  const decided: Record<string, unknown>[] = [];
  const listed = () =>
    (m.rows ?? [row()]).map((r, i) => {
      const d = i === 0 ? decided.at(-1) : undefined;
      return d ? { ...r, decision: d["action"], balances: d["balances"] ?? [] } : r;
    });
  const errorRow = {
    row: 7,
    date: null,
    valueDate: null,
    currency: "UAH",
    legs: [],
    fee: null,
    balance: null,
    original: null,
    rate: null,
    description: "Corner shop",
    counterparty: null,
    reference: null,
    currencyMark: null,
    issue: "date",
    account: null,
    flags: [],
  };
  const handlers: Record<string, (c: Call, u: URL) => Reply> = {
    [`GET /v1/import/batches/${BATCH}`]: () =>
      ok({
        id: BATCH,
        state: "needs-review",
        version: 1,
        files: { accepted: 1, rejected: 0 },
        fileList: [
          {
            id: F1,
            position: 1,
            fileName: "synthetic-report.csv",
            status: "accepted",
            format: "csv",
            sizeBytes: 100,
          },
        ],
      }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () =>
      m.accountsFail ? problem(500, "INTERNAL_ERROR") : ok({ accounts: listed() }),
    "GET /v1/accounts": () => ok({ items: m.accounts ?? [], nextCursor: null }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () =>
      ok({
        batch: { id: BATCH, state: "needs-review" },
        progress: { pending: 0, parsed: 1, failed: 0 },
        files: [
          {
            fileId: F1,
            state: "parsed",
            accountId: null,
            rowCount: 26,
            checks: {
              currency: "UAH",
              flags: m.missing ? [GAP] : [],
              controls: m.controls ?? AGREE,
              ...(m.engine && { engine: { open: [], review: null } }),
            },
          },
        ],
      }),
    [`GET ${FILE}/reading`]: () =>
      ok({ reading: { ...readingOf([]), parseId: PARSE, ...(m.missing && { status: OUT }) } }),
    [`GET ${FILE}/reading/rows`]: () => ok({ parseId: PARSE, items: [], nextCursor: null }),
    [`GET ${FILE}/categories`]: () => ok({ applicable: false, categories: [] }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
      if (m.refuse) return problem(403, "PERMISSION_DENIED");
      decided.push(...(c.body as { decisions: Record<string, unknown>[] }).decisions);
      return ok({ version: 2 });
    },
    [`GET /v1/import/batches/${BATCH}/decisions`]: () =>
      ok({
        decisions: decided.map((d) => ({ decision: d, decidedAt: "2026-11-02T10:00:00Z" })),
        nextCursor: null,
      }),
    [`GET /v1/import/batches/${BATCH}/readiness`]: () => {
      const refusals =
        decided.length === 0 && !m.rows
          ? [
              {
                code: "file-accounts",
                files: [{ fileId: F1, missing: true }],
                message: { uk: "Виберіть рахунок", en: "Choose an account" },
              },
            ]
          : [];
      const plan = {
        fileId: F1,
        balance: "keep",
        balanceAuto: "keep",
        balanceChoices: ["update", "keep"],
        openFlags: [],
        system: {},
      };
      return ok({ ready: refusals.length === 0, refusals, codes: [], files: m.missing ? [plan] : [] });
    },
    [`GET ${FILE}/review`]: () =>
      ok({
        counts: {
          rows: 26,
          states: {
            ok: 26,
            "needs-review": 0,
            "needs-clarification": 0,
            error: m.errors ? 1 : 0,
            excluded: 0,
          },
          changed: 0,
          signUnconfirmed: 0,
        },
        signGroup: { rows: 0, action: null },
        analysis: { table: { headerRow: 1, dataRows: 26, evidence: [] }, columns: [], dates: null },
        checks: { currency: "UAH", flags: m.missing ? [GAP] : [], openFlags: [] },
        recipe: null,
        fileName: "synthetic-report.csv",
      }),
    [`GET ${FILE}/review/duplicates`]: () => ok({ items: [], nextCursor: null }),
    [`GET ${FILE}/duplicates`]: () => ok({ items: [], nextCursor: null }),
    [`GET ${FILE}/review/rows`]: (_, u) =>
      ok({ items: m.errors && u.searchParams.get("filter") === "error" ? [errorRow] : [], nextCursor: null }),
    [`GET ${FILE}/comparison`]: () => ok({ comparison: null }),
    [`GET /v1/import/batches/${BATCH}/error-rows`]: () => ok({ files: [] }),
    [`GET ${FILE}/review/original`]: () =>
      ok({ page: 1, pages: 1, rows: [{ row: 2, cells: ["03.11", "Corner shop", "12,50"] }] }),
  };
  const fake = fakeApi(handlers);
  const decisions = () =>
    fake.calls
      .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
      .flatMap((c) => (c.body as { decisions: Record<string, unknown>[] }).decisions);
  return { ...fake, decisions };
}

const text = () => document.body.textContent?.replace(/\s+/g, " ") ?? "";
const title = () => screen.getByRole("heading", { level: 2 }).textContent;
const step = () => screen.getByRole("button", { name: /^Крок 2: Рахунки|^Рахунки/ }).closest("li")!;
const apply = () => screen.getByRole("button", { name: "Застосувати" });
const ready = () => screen.findByRole("heading", { level: 2, name: "Усе готово до запису" });

beforeEach(() => installMatchMedia({ width: 1280 }));
afterEach(() => {
  cleanup();
  resetAuthState();
  resetNavigationSession();
  window.localStorage.clear();
  window.location.hash = "";
});

describe("IMP-08@main-flows FR 6: «Рахунки» is skipped when everything is clear", () => {
  it("IMP-08@main-flows AC70: one account of a known currency in an empty space is a summary on «Перевірка», recorded as the step would record it", async () => {
    const fake = api();
    renderAt(review, fake.client);
    await ready();
    expect(fake.decisions()).toEqual([
      expect.objectContaining({
        kind: "file-account",
        fileId: F1,
        action: "create",
        name: "synthetic-report",
        currency: "UAH",
        byDefault: true,
        balances: [{ currency: "UAH", amount: "103260.02" }],
      }),
    ]);
    expect(text()).toContain("Новий рахунок «\u2068synthetic-report\u2069»");
    expect(text()).toContain("Гривня (UAH) · у просторі ще немає рахунків, тому створимо новий");
    expect(text()).toContain("Залишок 103 260,02 ₴ на 26 лист. 2026 р.");
    expect(text()).toContain("З файлу. Якщо він інший, виправте його потім на сторінці рахунку.");
    expect(text()).toContain("26 операцій, 1–26 лист. 2026 р.");
    expect(text()).toContain("Залишки у файлі збігаються з операціями");
    expect(text()).toContain("Імпорт можна скасувати протягом 30 днів");
    await waitFor(() => expect(step().textContent).toContain("не потрібен"));
    expect(apply().getAttribute("aria-disabled")).not.toBe("true");
    expect(screen.getByRole("link", { name: "Змінити: рахунок" }).getAttribute("href")).toBe(
      `#${importPath(BATCH, "accounts")}`,
    );
    // The balance has nothing to change: the person types none in the import.
    expect(screen.getAllByRole("link", { name: /^Змінити/ })).toHaveLength(1);
  });

  it("IMP-08@main-flows AC71: «Показати операції» opens the rows of the file", async () => {
    renderAt(review, api().client);
    await ready();
    const files = () => screen.queryByRole("list", { name: "Файли імпорту" });
    expect(files()).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Показати операції" }));
    expect(files()).toBeTruthy();
    expect(await screen.findByText("Corner shop")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Сховати операції" }));
    expect(files()).toBeNull();
  });

  it("IMP-08@main-flows AC71: of a file read by the new engine the card of its rows opens", async () => {
    renderAt(review, api({ engine: true }).client);
    await ready();
    expect(screen.queryByRole("heading", { level: 3, name: /рядк/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Показати операції" }));
    expect(await screen.findByRole("heading", { level: 3, name: /рядк/ })).toBeTruthy();
  });

  it.each([
    [false, "Якщо сума не та, виправте її потім на сторінці рахунку."],
    [true, "У файлі залишків немає."],
  ])(
    "IMP-08@main-flows EC4: with no balance of the file (none at all: %s) it is computed from the operations, with no number",
    async (balanceAbsent, note) => {
      const fake = api({ rows: [row({ suggestedBalance: null, balanceAbsent })], controls: [] });
      renderAt(review, fake.client);
      await ready();
      expect(text()).toContain("Залишок порахуємо з операцій");
      expect(text()).toContain(note);
      expect(text()).not.toContain("₴");
      expect(text()).not.toContain("збігаються");
      expect(fake.decisions()[0]).not.toHaveProperty("balances");
      expect(apply().getAttribute("aria-disabled")).not.toBe("true");
    },
  );

  it.each([
    ["a mismatch of a check", [...AGREE, { kind: "closing-balance", status: "mismatch" }]],
    ["no balance check", [{ kind: "count", status: "verified" }]],
  ])("IMP-08@main-flows EC5: with %s «збігаються» is not said", async (_, controls) => {
    renderAt(review, api({ controls }).client);
    await ready();
    expect(text()).not.toContain("збігаються");
  });

  it("IMP-08@main-flows AC72: with accounts of which none is similar the reason says so", async () => {
    renderAt(review, api({ accounts: [account()] }).client);
    await ready();
    expect(text()).toContain("серед рахунків простору немає схожого, тому створимо новий");
    expect(text()).not.toContain("ще немає рахунків");
  });

  it("IMP-08@main-flows EC6: a notice of missing operations keeps nothing: the step is skipped, «Застосувати» works and «збігаються» is not said", async () => {
    renderAt(review, api({ engine: true, missing: true }).client);
    await ready();
    expect(text()).toContain("Можливо, у файлі бракує операції. Запису це не заважає.");
    expect(text()).toContain("Новий рахунок «\u2068synthetic-report\u2069»");
    expect(text()).not.toContain("Залишки у файлі збігаються з операціями");
    await waitFor(() => expect(step().textContent).toContain("не потрібен"));
    expect(apply().getAttribute("aria-disabled")).not.toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Показати операції" }));
    expect(text()).not.toContain("Залишки у файлі збігаються з операціями");
  });

  it("IMP-08@main-flows EC7: a saved «Створити» with another balance than the file gives is recorded again with the file's", async () => {
    const fake = api({
      rows: [row({ decision: "create", balances: [{ currency: "UAH", amount: "5.00" }] })],
    });
    renderAt(review, fake.client);
    await ready();
    expect(fake.decisions()).toEqual([
      expect.objectContaining({ action: "create", balances: [{ currency: "UAH", amount: "103260.02" }] }),
    ]);
    expect(text()).toContain("Залишок 103 260,02 ₴ на 26 лист. 2026 р.");
    expect(text()).not.toContain("5,00 ₴");
  });

  it.each([
    ["a similar account", { rows: [row({ name: "··4417" })], accounts: [account()] }],
    ["a currency only offered", { rows: [row({ currency: null, currencyBasis: "unknown" })] }],
    ["a currency the server asks", { rows: [row({ currencyBasis: "unknown" })] }],
    ["two accounts", { rows: [row(), row({ parts: [{ fileId: F1, key: "a1" }], name: "second" })] }],
    ["a failed read of the accounts", { accountsFail: true }],
    ["a decision the server refuses", { refuse: true }],
  ])("IMP-08@main-flows EC8: %s keeps the step", async (_, model) => {
    const fake = api(model);
    renderAt(review, fake.client);
    await screen.findByRole("list", { name: "Файли імпорту" });
    expect(text()).not.toContain("Новий рахунок «");
    expect(screen.queryByRole("heading", { level: 2, name: "Усе готово до запису" })).toBeNull();
    expect(step().textContent).not.toContain("не потрібен");
    if (!("refuse" in model)) expect(fake.decisions()).toEqual([]);
  });

  it("IMP-08@main-flows AC73: with a question on «Перевірка» the account and its balance stay in sight", async () => {
    renderAt(review, api({ errors: true }).client);
    await screen.findByRole("list", { name: "Файли імпорту" });
    expect(title()).toContain("питання");
    expect(text()).toContain("Новий рахунок «\u2068synthetic-report\u2069»");
    expect(text()).toContain("Залишок 103 260,02 ₴");
    expect(screen.getByRole("link", { name: "Змінити: рахунок" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Показати операції" })).toBeNull();
    expect(text()).not.toContain("скасувати протягом");
  });

  it("IMP-08@main-flows AC74: a later change that makes the step needed marks it «є нове» and holds «Застосувати»", async () => {
    const model: Model = {};
    renderAt(review, api(model).client);
    await ready();
    await waitFor(() => expect(step().textContent).toContain("не потрібен"));
    cleanup();
    resetNavigationSession();
    // An account with the same name appears in the space meanwhile.
    model.accounts = [account({ name: "synthetic-report" })];
    model.rows = [row({ decision: "create" })];
    renderAt(review, api(model).client);
    expect(await screen.findByText("Відкрийте крок «Рахунки»", { exact: false })).toBeTruthy();
    expect(apply().getAttribute("aria-disabled")).toBe("true");
    expect(step().textContent).toMatch(/нове/);
  });

  it("IMP-08@main-flows FR 9: «Далі» of «Файли» goes past «Рахунки» and «Назад» of «Перевірка» comes to «Файли»", async () => {
    renderAt(review, api().client);
    await ready();
    await waitFor(() => expect(step().textContent).toContain("не потрібен"));
    await userEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(window.location.hash).toBe(`#${importPath(BATCH, "files")}`);
  });
});

describe("IMP-08@main-flows FR 6: what keeps the step", () => {
  const no = new Map();
  it.each([
    ["no account", [], []],
    ["a joined account", [row({ joined: { files: 2 } })], []],
    ["an offer to join", [row({ offer: { files: 2 } })], []],
    ["a waiting confirmation", [row({ awaitsConfirmation: true })], []],
    ["a chosen existing account", [row({ decision: "existing", accountId: ACC1 })], []],
    ["several currencies", [row({ currencies: ["UAH", "EUR"] })], []],
    ["a multi-currency account", [row({ multiCurrency: true })], []],
    ["a currency the person chose", [row({ currencyBasis: "chosen" })], []],
    ["no name", [row({ name: null })], []],
    ["a server's offer", [row({ proposed: { accountId: ACC1, sure: false, reasons: [] } })], [account()]],
    ["the account of the last import", [row({ previousAccountId: ACC1 })], [account()]],
    ["a card of the same digits", [row({ name: "Card 4417" })], [account()]],
    ["an account of the same name", [row()], [account({ name: " Synthetic-Report " })]],
  ])("IMP-08@main-flows EC8: %s", (_, rows, accounts) => {
    expect(skippableRow(rows, accounts, true, no)).toBeNull();
  });

  it("IMP-08@main-flows EC8: a member who may not create accounts", () => {
    expect(skippableRow([row()], [], false, no)).toBeNull();
    expect(skippableRow([row()], [], true, no)).not.toBeNull();
  });

  const atBank = [account({ institution: { name: "Revolut", country: "LT" }, number: null })];
  it("IMP-08@main-flows EC8: an account of the same currency at the bank the file names is a similar one", () => {
    const rows = [row({ name: "revolut-uah-2026" })];
    expect(skippableRow(rows, atBank, true, no, ["revolut-uah-2026.csv"])).toBeNull();
    expect(skippableRow(rows, atBank, true, no, ["export.csv", "Revolut Bank UAB"])).toBeNull();
  });

  it("IMP-08@main-flows FR 6: another currency, another bank or only the word «bank» is not similar", () => {
    const rows = [row({ currency: "EUR" })];
    expect(skippableRow(rows, atBank, true, no, ["revolut.csv"])).not.toBeNull();
    expect(skippableRow([row()], atBank, true, no, ["monobank.csv"])).not.toBeNull();
    const generic = [account({ institution: { name: "Raiffeisen Bank", country: "UA" }, number: null })];
    expect(skippableRow([row()], generic, true, no, ["bank-statement.csv"])).not.toBeNull();
  });
});
