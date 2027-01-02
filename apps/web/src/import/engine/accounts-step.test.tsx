import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../../auth/testing.tsx";
import { importPath } from "../../routing/routes.ts";
import { resetNavigationSession } from "../../routing/session.ts";
import { POLLING } from "../useImportStep.ts";
import { readingOf } from "./test/fixtures.ts";

vi.setConfig({ testTimeout: 30_000 });

/** IMP-08@main-flows FR 22: «Рахунки» asks once. Synthetic data only. */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const ACC1 = "00000000-0000-4000-8000-000000000a01";
const PARSE = "00000000-0000-4000-8000-0000000000a1";
const at = `#${importPath(BATCH, "accounts")}`;
const ok = (body: unknown): Reply => ({ status: 200, body });
const COLUMN = "Card currency amount, (UAH)";

type Row = Record<string, unknown> & { parts: { fileId: string; key: string | null }[]; name: string };
const row = (fileId: string, name: string, over: Record<string, unknown> = {}): Row => ({
  parts: [{ fileId, key: null }],
  name,
  source: "statement",
  currency: null,
  currencyBasis: "unknown",
  currencyBasisColumn: null,
  multiCurrency: false,
  period: { from: "2026-11-01", to: "2026-11-26" },
  rowCount: 26,
  decision: null,
  accountId: null,
  into: null,
  awaitsConfirmation: false,
  ...over,
});
const HINTED = row(F1, "synthetic-report", {
  currencyHints: ["UAH"],
  currencyHintColumn: COLUMN,
  purchaseCurrencies: [
    { currency: "UAH", count: 22 },
    { currency: "EUR", count: 4 },
  ],
});
const HINTED_SECOND = row(F2, "synthetic-report", { currencyHints: ["UAH"], currencyHintColumn: COLUMN });
const account = {
  id: ACC1,
  kind: "current",
  group: "cash",
  name: "Daily",
  number: { last4: "4417", masked: "··4417" },
  status: "active",
  currencies: [{ currency: "UAH" }],
};

interface Model {
  rows?: Row[];
  accounts?: unknown[];
  /** The closing balance the file shows once its currency is said. */
  balance?: string;
  /** The server does not take the currency. */
  refuse?: boolean;
}

function api(m: Model = {}) {
  const rows = m.rows ?? [HINTED];
  const files = [...new Set(rows.map((r) => r.parts[0]!.fileId))];
  const decided = new Map<string, Record<string, unknown>>();
  const currencies = new Map<string, string>();
  let parse = 0;
  const listed = () =>
    rows.map((r) => {
      const key = `${r.parts[0]!.fileId}|own`;
      const d = decided.get(key);
      const currency = currencies.get(key);
      return {
        ...r,
        ...(currency && {
          currency,
          currencyBasis: "chosen",
          ...(m.balance && { suggestedBalance: { currency, amount: m.balance, date: "2026-11-26" } }),
        }),
        ...(d && { decision: d.action, accountId: d.accountId ?? null, balances: d.balances ?? [] }),
      };
    });
  const reading = () => ({
    ...readingOf([]),
    parseId: `${PARSE.slice(0, -1)}${parse}`,
  });
  const handlers: Record<string, (c: Call) => Reply> = {
    [`GET /v1/import/batches/${BATCH}`]: () =>
      ok({
        id: BATCH,
        state: "needs-review",
        version: 1,
        files: { accepted: files.length, rejected: 0 },
        fileList: files.map((id, i) => ({
          id,
          position: i + 1,
          fileName: `synthetic-${i + 1}.csv`,
          status: "accepted",
          format: "csv",
        })),
      }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () => ok({ accounts: listed() }),
    "GET /v1/accounts": () => ok({ items: m.accounts ?? [], nextCursor: null }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () =>
      ok({
        batch: { id: BATCH, state: "needs-review" },
        progress: { pending: 0, parsed: files.length, failed: 0 },
        files: files.map((fileId) => ({
          fileId,
          state: "parsed",
          accountId: null,
          rowCount: 26,
          checks: { currency: null, flags: [], engine: { open: [], review: null } },
        })),
      }),
    ...Object.fromEntries(
      [F1, F2].flatMap((f) => [
        [`GET /v1/import/batches/${BATCH}/files/${f}/reading`, () => ok({ reading: reading() })],
        [
          `GET /v1/import/batches/${BATCH}/files/${f}/review/original`,
          () => ok({ page: 1, pages: 1, rows: [{ row: 2, cells: ["03.11", "Corner shop", "12,50"] }] }),
        ],
        [`GET /v1/import/batches/${BATCH}/files/${f}/review/rows`, () => ok({ items: [{ row: 2 }] })],
      ]),
    ),
    [`POST /v1/import/batches/${BATCH}/account-currency/preview`]: () => {
      const read = {
        currency: null,
        multiCurrency: false,
        currencyBasis: "unknown",
        currencyBasisColumn: null,
      };
      const counts = { rowsChanged: 26, rowsToAsk: 0, balanceCheck: "unknown", examples: [] };
      return ok({ previous: read, next: { ...read, currency: "UAH" }, ...counts });
    },
    [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
      const sent = (c.body as { decisions: Record<string, unknown>[] }).decisions;
      if (m.refuse && sent.some((d) => d.kind === "account-currency")) return problem(500, "INTERNAL_ERROR");
      for (const d of sent) {
        const key = `${String(d.fileId)}|${String(d.account)}`;
        if (d.kind === "account-currency") {
          currencies.set(key, String(d.currency));
          parse += 1;
        } else decided.set(key, d);
      }
      return ok({ version: 2 });
    },
    [`GET /v1/import/batches/${BATCH}/readiness`]: () => ok({ ready: false, refusals: [], codes: [] }),
  };
  const fake = fakeApi(handlers);
  const decisions = () =>
    fake.calls
      .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
      .flatMap((c) => (c.body as { decisions: Record<string, unknown>[] }).decisions);
  return { ...fake, decisions };
}

const card = async (name: string) => within(await screen.findByRole("region", { name }));
const next = () => screen.getByRole("button", { name: "Далі: перевірка" });
const closed = () => next().getAttribute("aria-disabled") === "true";
const left = () => window.location.hash !== at;
const radio = (name: RegExp) => screen.getByRole("radio", { name });
const checked = () => screen.queryAllByRole("radio", { checked: true });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  vi.spyOn(POLLING, "ms", "get").mockReturnValue(1);
});
afterEach(() => {
  cleanup();
  resetAuthState();
  resetNavigationSession();
  vi.restoreAllMocks();
  window.location.hash = "";
});

describe("IMP-08@main-flows FR 22: «Рахунки» asks each thing once", () => {
  it("IMP-08@main-flows AC64: in an empty space only the currency is asked, the header's one selected and explained", async () => {
    renderAt(at, api().client);
    const one = await card("synthetic-report");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "У якій валюті цей рахунок? *, обов’язкове поле",
    );
    expect(one.getByText(/^26\sтранзакцій, .*2026/)).toBeTruthy();
    expect(radio(/^Гривня\s\(UAH\)\s*є\sв\sназві\sколонки\sсуми/).getAttribute("aria-checked")).toBe("true");
    expect(radio(/^Євро\s\(EUR\)\s*є\sу\s4\sпокупках/).getAttribute("aria-checked")).toBe("false");
    expect(one.getByRole("button", { name: /Інша валюта/ })).toBeTruthy();
    expect(
      one.getByText(
        `Запропонували гривню, бо у файлі є колонка «${COLUMN}». Покупки в євро збережуть свою суму поруч.`,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/наявн/i)).toBeNull();
    expect(screen.queryByText(/Створити рахунок/)).toBeNull();
    expect(document.body.textContent?.replace(/\s+/g, " ")).toContain("Буде створено рахунок у гривні");
    expect(closed()).toBe(false);
  });

  it("IMP-08@main-flows AC65: one «Далі» saves the currency and the new account; nothing of the currency before it", async () => {
    const fake = api();
    renderAt(at, fake.client);
    await card("synthetic-report");
    await userEvent.click(radio(/^Євро/));
    await userEvent.click(radio(/^Гривня/));
    expect(fake.decisions()).toEqual([]);
    await userEvent.click(next());
    await waitFor(() => expect(left()).toBe(true));
    expect(fake.decisions()).toContainEqual(
      expect.objectContaining({ kind: "account-currency", fileId: F1, currency: "UAH" }),
    );
    expect(fake.decisions()).toContainEqual(
      expect.objectContaining({ kind: "file-account", fileId: F1, action: "create" }),
    );
  });

  it.each([
    ["two header currencies", ["UAH", "EUR"]],
    ["no header currency", []],
  ])("IMP-08@main-flows AC66: with %s nothing is selected until the person picks", async (_, hints) => {
    renderAt(
      at,
      api({
        rows: [
          row(F1, "synthetic-report", {
            ...(hints.length > 0 && { currencyHints: hints }),
            purchaseCurrencies: [
              { currency: "EUR", count: 4 },
              { currency: "USD", count: 1 },
            ],
          }),
        ],
      }).client,
    );
    const one = await card("synthetic-report");
    expect(checked()).toEqual([]);
    expect(closed()).toBe(true);
    expect(screen.queryByText(/Запропонували/)).toBeNull();
    // No currency is named in the footer before the pick.
    expect(document.body.textContent?.replace(/\s+/g, " ")).not.toMatch(/рахунок (у|в) (гривні|євро)/);
    const group = screen.getByRole("radiogroup", { name: "У якій валюті рахунок «synthetic-report»?" });
    const radios = within(group).getAllByRole("radio");
    radios[0]!.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(radios[1]!.getAttribute("aria-checked")).toBe("true");
    // Around the circle and back: the arrows stay among the currencies.
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowRight}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(closed()).toBe(false);
    await userEvent.click(one.getByRole("button", { name: /Інша валюта/ }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it.each([
    ["one currency", ["UAH"]],
    ["many currencies", ["USD", "CAD", "AUD", "NZD", "HKD", "SGD"]],
  ])(
    "IMP-08@main-flows AC66: a sign for %s is offered by its own words and selects nothing",
    async (_, hints) => {
      const rows = [row(F1, "synthetic-report", { currencyHints: hints, currencyHintsShown: hints })];
      renderAt(at, api({ rows }).client);
      await card("synthetic-report");
      expect(checked()).toEqual([]);
      expect(closed()).toBe(true);
      expect(screen.getAllByText("підходить до позначки у файлі")).toHaveLength(Math.min(hints.length, 4));
      expect(screen.queryByText("є в назві колонки суми")).toBeNull();
      expect(screen.queryByText(/Запропонували/)).toBeNull();
    },
  );

  it("IMP-08@main-flows AC67: with accounts in the space, existing or new is asked once, the currency after «Створити рахунок»", async () => {
    renderAt(at, api({ accounts: [account] }).client);
    const one = await card("synthetic-report");
    expect(screen.getAllByRole("group", { name: /synthetic-report/ })).toHaveLength(1);
    expect(screen.queryAllByRole("radio")).toEqual([]);
    expect(one.queryByText("Валюту рахунку не визначено")).toBeNull();
    await userEvent.click(one.getByRole("button", { name: "Створити рахунок" }));
    expect(radio(/^Гривня/).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Рахунки з ваших файлів");
    expect(screen.getAllByText("У якій валюті цей рахунок?")).toHaveLength(1);
  });

  it("IMP-08@main-flows AC67: a proven match is shown chosen, not asked", async () => {
    renderAt(
      at,
      api({
        accounts: [account],
        rows: [
          row(F1, "··4417", {
            currency: "UAH",
            currencyBasis: "column",
            proposed: { accountId: ACC1, sure: true, reasons: ["number"] },
          }),
        ],
      }).client,
    );
    const one = await card("··4417");
    await waitFor(() => expect(one.getAllByText("Daily", { exact: false }).length).toBeGreaterThan(0));
    expect(one.queryByRole("button", { name: "Створити рахунок" })).toBeNull();
    expect(screen.queryAllByRole("radio")).toEqual([]);
  });

  it("IMP-08@main-flows AC68: two files are two cards on one page; the one with nothing to ask is one line with «Змінити»", async () => {
    renderAt(
      at,
      api({
        rows: [
          row(F1, "known", { currency: "UAH", currencyBasis: "column", currencyBasisColumn: "Currency" }),
          row(F2, "asked", { currencyHints: ["EUR"], currencyHintColumn: "Amount (EUR)", rowCount: 3 }),
        ],
      }).client,
    );
    const known = await card("known");
    const asked = await card("asked");
    expect(known.getByText("Новий рахунок у гривні · залишок порахуємо з транзакцій")).toBeTruthy();
    expect(known.queryByRole("textbox")).toBeNull();
    expect(asked.getByRole("radiogroup")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Рахунки з ваших файлів");
    await userEvent.click(known.getByRole("button", { name: "Змінити: known" }));
    expect((await card("known")).getByText("Залишок порахуємо з транзакцій")).toBeTruthy();
    expect((await card("known")).queryByRole("textbox")).toBeNull();
  });

  it("IMP-08@main-flows FR 8: the one line of a new account also says the file has no balances", async () => {
    renderAt(
      at,
      api({ rows: [row(F1, "bare", { balanceAbsent: true, currency: "UAH", currencyBasis: "file" })] })
        .client,
    );
    const one = await card("bare");
    expect(
      one.getByText("Новий рахунок у гривні · залишок порахуємо з транзакцій · у файлі залишків немає"),
    ).toBeTruthy();
  });

  it.each(["XAU", "BTC"])(
    "ENG-05@engine FR 3: %s, which an account cannot be kept in, is neither offered nor selected",
    async (code) => {
      const column = `Amount (${code})`;
      renderAt(
        at,
        api({
          rows: [
            row(F1, "odd", {
              currencyHints: [code],
              currencyHintsShown: [code],
              currencyHintColumn: column,
              purchaseCurrencies: [
                { currency: code, count: 2 },
                { currency: "EUR", count: 4 },
              ],
            }),
          ],
        }).client,
      );
      const one = await card("odd");
      expect(one.queryByText(code, { exact: false, selector: "label, label *" })).toBeNull();
      expect(one.getByRole("radio", { name: /EUR/ })).toBeTruthy();
      expect(one.queryAllByRole("radio", { checked: true })).toEqual([]);
    },
  );

  it("IMP-08@main-flows AC69: a balance the file shows in the new currency is seen before the step is left", async () => {
    const fake = api({ balance: "1500.00" });
    renderAt(at, fake.client);
    await card("synthetic-report");
    await userEvent.click(next());
    const one = await card("synthetic-report");
    await waitFor(() => expect(one.getByText(/алишок 1.?500,00.₴ на 26/)).toBeTruthy());
    expect(left()).toBe(false);
    await waitFor(() => expect(next().getAttribute("aria-busy")).not.toBe("true"));
    await userEvent.click(next());
    await waitFor(() => expect(left()).toBe(true));
    expect(fake.decisions().filter((d) => d.kind === "account-currency")).toHaveLength(1);
  });

  it("IMP-08@main-flows EC3: a currency the server does not take keeps the step, says it is not saved, and «Далі» does not go on", async () => {
    renderAt(at, api({ refuse: true }).client);
    await card("synthetic-report");
    await userEvent.click(next());
    expect(await screen.findByText("Не вдалося зберегти рішення", { exact: false })).toBeTruthy();
    expect(left()).toBe(false);
  });
});

/** The findings of the screen review of the step (IMP-08@main-flows FR 6, FR 8, FR 22). */
describe("IMP-08@main-flows FR 22: the screen review of «Рахунки»", () => {
  const text = () => document.body.textContent?.replace(/\s+/g, " ") ?? "";
  const bought = [{ currency: "EUR", count: 4 }];

  it.each([
    ["purchases", bought, "У файлі не названо валюти рахунку. Валюти нижче є лише в окремих покупках."],
    ["no purchases", [], "У файлі не названо валюти рахунку."],
  ])(
    "IMP-08@main-flows AC66: with %s the card says the file names no account currency",
    async (_, list, said) => {
      renderAt(at, api({ rows: [row(F1, "synthetic-report", { purchaseCurrencies: list })] }).client);
      const one = await card("synthetic-report");
      const note = one.getByText(said);
      const group = one.getByRole("radiogroup", { hidden: true });
      expect(note.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getByText("Виберіть валюту рахунку «\u2068synthetic-report\u2069»")).toBeTruthy();
    },
  );

  it("IMP-08@main-flows FR 8: while nothing is chosen the footer says so, and the reason says what to choose", async () => {
    renderAt(at, api({ accounts: [account] }).client);
    await card("synthetic-report");
    expect(screen.getByText("Рахунок ще не вибрано")).toBeTruthy();
    expect(text()).not.toContain("Нових рахунків не буде");
    expect(
      screen.getByText("Виберіть, куди додати транзакції з «\u2068synthetic-report\u2069»"),
    ).toBeTruthy();
  });

  it("IMP-08@main-flows FR 8: of several files with nothing chosen the footer speaks of accounts", async () => {
    renderAt(at, api({ accounts: [account], rows: [row(F1, "first"), row(F2, "second")] }).client);
    await card("second");
    expect(screen.getByText("Рахунки ще не вибрано")).toBeTruthy();
    expect(screen.getByText("Лишилось вибрати: \u2068first\u2069; \u2068second\u2069")).toBeTruthy();
  });

  it("IMP-08@main-flows AC67: the answer is one line above the currency, the balance is said, not asked", async () => {
    renderAt(at, api({ accounts: [account] }).client);
    const one = await card("synthetic-report");
    expect(one.getByText("Який це рахунок?")).toBeTruthy();
    expect(text()).toContain("Поля з * обов’язкові.");
    await userEvent.click(one.getByRole("button", { name: "Створити рахунок" }));
    const answer = one.getByText("Ваша відповідь:", { exact: false }).parentElement!;
    expect(answer.classList.contains("imp-card-line")).toBe(true);
    const question = one.getByText("У якій валюті цей рахунок?");
    expect(answer.compareDocumentPosition(question) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(question.parentElement!.textContent).toContain("*, обов’язкове поле");
    const balance = one.getByText("Залишок порахуємо з транзакцій");
    expect(one.queryByRole("textbox")).toBeNull();
    expect(balance.closest(".imp-card-balance")).toBeTruthy();
    // One account on the step: there are no transfers between «these accounts».
    expect(screen.queryByText(/Перекази між цими рахунками/)).toBeNull();
    // The one button to every other choice, after the balance.
    await userEvent.click(one.getByRole("button", { name: /Змінити/ }));
    const other = one.getByRole("button", { name: "Інші варіанти: synthetic-report" });
    expect(balance.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(other);
    const select = one.getByRole("combobox", { name: /Що зробити/ });
    expect(other.compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("IMP-08@main-flows AC68: of two files the same button stands after the balance", async () => {
    renderAt(at, api({ rows: [row(F1, "first"), HINTED_SECOND] }).client);
    const one = await card("synthetic-report");
    const other = one.getByRole("button", { name: "Інші варіанти: synthetic-report" });
    expect(
      one.getByText("Залишок порахуємо з транзакцій").compareDocumentPosition(other) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText(/Перекази між цими рахунками/)).toBeTruthy();
  });
});

describe("IMP-08@main-flows FR 22: the made account is money to the reading", () => {
  it("IMP-08@main-flows AC64: the account of an empty space is sent as chosen and the file is read again", async () => {
    const fake = api({ rows: [row(F1, "synthetic-report", { currency: "UAH", currencyBasis: "header" })] });
    renderAt(at, fake.client);
    await card("synthetic-report");
    await waitFor(() => expect(fake.decisions()).toHaveLength(1));
    expect(fake.decisions()[0]).toMatchObject({ kind: "file-account", action: "create" });
    // `byDefault` is no answer to the server: it would go on asking «гроші чи борг» of the new account.
    expect(fake.decisions()[0]).not.toHaveProperty("byDefault");
    await waitFor(() => expect(fake.calls.filter((c) => c.path === "/v1/accounts")).toHaveLength(2));
  });
});
