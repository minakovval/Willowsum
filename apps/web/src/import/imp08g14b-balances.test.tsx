import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";

/**
 * G14 part 2 (release main-flows): the step «Рахунки» with the server of #1639 — the balance of an account to be made
 * is said, never asked (IMP-08@main-flows FR 8), the multi-currency account (FR 6, IMP-02 FR 1),
 * the bank and card of a statement as row data (AC30). Synthetic batches only; every request of the page is answered.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const at = `#${importPath(BATCH, "accounts")}`;
const SUGGESTED = { amount: "1500.00", currency: "UAH", source: "statement", date: "2025-11-20" };

const batch = {
  id: BATCH,
  name: null,
  state: "needs-review",
  version: 3,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 1, rejected: 0 },
  fileList: [],
};

const row = (key: string | null, name: string, count: number | null, over: Record<string, unknown> = {}) => ({
  parts: [{ fileId: F1, key }],
  name,
  source: "column",
  currency: "UAH",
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
  balanceAbsent: false,
  ...over,
});

const SIX = [
  row("a0", "Моно чорна", 1420, { suggestedBalance: SUGGESTED }),
  row("a1", "Revolut EUR", 790, { currency: "EUR" }),
  row("a2", "Готівка", 610),
  row("a3", "Старий", 9),
  row("a4", "ПриватБанк 2023", 8),
  row("a5", "Дружина — картка", 3),
];

type Handlers = Record<string, (c: Call) => Reply | Promise<Reply>>;
function api(rows: unknown[], over: Handlers = {}) {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: batch }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: rows } }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({
      status: 200,
      body: { files: [], progress: { pending: 0 } },
    }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: () => ({ status: 200, body: { version: 4 } }),
    "GET /v1/accounts": () => ({ status: 200, body: { items: [], nextCursor: null } }),
    ...over,
  });
}
const decisions = (calls: Call[]) =>
  calls
    .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
    .flatMap((c) => (c.body as { decisions: Record<string, unknown>[] }).decisions);
const body = () => within(screen.getByRole("table"));
const ready = () => screen.findByRole("heading", { name: "Рахунки з ваших файлів" });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(cleanup);

const COMPUTED = "Залишок порахуємо з транзакцій";
const nothingAsked = () => {
  expect(screen.queryAllByRole("textbox")).toEqual([]);
  expect(screen.queryByText(/Залишок на сьогодні|без залишку/)).toBeNull();
};

describe("IMP-08@main-flows G14 part 2: the balance, multi-currency, bank and card", () => {
  it("IMP-08@main-flows FR 8, AC42: six accounts — nothing asks a balance; the status line counts the accounts alone", async () => {
    const { client } = api(SIX);
    renderAt(at, client);
    await screen.findByText("Буде створено рахунків: 6");
    expect(screen.getByRole("button", { name: "Назад" })).toBeTruthy();
    expect(screen.getByText(/Перекази між цими рахунками позначимо після застосування/)).toBeTruthy();
    expect(body().getAllByText(COMPUTED)).toHaveLength(5);
    nothingAsked();
  });

  it("IMP-08@main-flows FR 8: the file's balance is shown with its own date and sent with «Створити рахунок»", async () => {
    const { client, calls } = api([
      row(null, "Моно чорна", 12, { source: "statement", suggestedBalance: SUGGESTED }),
    ]);
    renderAt(at, client);
    await ready();
    expect(await body().findByText(/^Залишок 1\s500,00\s₴ на 20\sлист\.\s2025\sр\.$/)).toBeTruthy();
    expect(
      body().getByText("З файлу. Якщо він інший, виправте його потім на сторінці рахунку."),
    ).toBeTruthy();
    nothingAsked();
    await waitFor(() =>
      expect(decisions(calls)).toEqual([
        {
          kind: "file-account",
          fileId: F1,
          account: "own",
          action: "create",
          name: "Моно чорна",
          currency: "UAH",
          balances: [{ currency: "UAH", amount: "1500.00" }],
        },
      ]),
    );
  });

  it("IMP-08@main-flows FR 8: a file with no balances says so, and no sum is shown before the operations are recorded", async () => {
    const { client, calls } = api([row(null, "Готівка", 610, { source: "statement", balanceAbsent: true })]);
    renderAt(at, client);
    await ready();
    expect(await body().findByText(COMPUTED)).toBeTruthy();
    expect(
      body().getByText("У файлі залишків немає. Якщо сума не та, виправте її потім на сторінці рахунку."),
    ).toBeTruthy();
    nothingAsked();
    await waitFor(() => expect(decisions(calls)).toHaveLength(1));
    expect(decisions(calls)[0]).not.toHaveProperty("balances");
  });

  it("IMP-08@main-flows FR 8: a file whose balance is not offered is not said to have none", async () => {
    const { client } = api([row("a1", "Готівка", 610)]);
    renderAt(at, client);
    await ready();
    expect(await body().findByText("Якщо сума не та, виправте її потім на сторінці рахунку.")).toBeTruthy();
    expect(screen.queryByText(/У файлі залишків немає/)).toBeNull();
  });

  it("IMP-08@main-flows FR 8: only a row on «Створити рахунок» says a balance", async () => {
    const { client } = api([row("a1", "Готівка", 610), row("a2", "Старий", 9)]);
    renderAt(at, client);
    await ready();
    expect(body().getAllByText(COMPUTED)).toHaveLength(2);
    fireEvent.change(body().getByRole("combobox", { name: /Що зробити з рахунком Старий/ }), {
      target: { value: "skip" },
    });
    await screen.findByText("Буде створено рахунків: 1");
    expect(body().getAllByText(COMPUTED)).toHaveLength(1);
  });

  it("IMP-08@main-flows FR 8: a refused save (409) and a lost connection are told, not swallowed", async () => {
    let n = 0;
    const { client } = api([row("a1", "Готівка", 610), row("a2", "Старий", 9)], {
      [`POST /v1/import/batches/${BATCH}/decisions`]: () => {
        n += 1;
        return n <= 1
          ? { status: 200, body: { version: 4 } }
          : n <= 3
            ? problem(409, "BATCH_STATE_CONFLICT")
            : "network";
      },
    });
    renderAt(at, client);
    await ready();
    await waitFor(() => expect(n).toBe(1));
    // A 409 is sent once more by itself (the 3rd request); only then is it told.
    const choose = (value: string) =>
      fireEvent.change(body().getByRole("combobox", { name: /Що зробити з рахунком Старий/ }), {
        target: { value },
      });
    choose("skip");
    await screen.findByText(/Файл ще читається/);
    choose("create");
    await waitFor(() => expect(n).toBe(4));
    await screen.findByText(/Не вдалося зберегти рішення/);
  });

  it("IMP-08@main-flows FR 6: a row in euro added to a row in hryvnia makes one account with both currencies", async () => {
    const { client } = api([row("a0", "Моно", 100), row("a1", "Revolut EUR", 20, { currency: "EUR" })]);
    renderAt(at, client);
    await screen.findByText("Буде створено рахунків: 2");
    fireEvent.change(body().getByRole("combobox", { name: /Що зробити з рахунком Revolut EUR/ }), {
      target: { value: "merge" },
    });
    fireEvent.change(await screen.findByRole("combobox", { name: /До якого рядка додати Revolut EUR/ }), {
      target: { value: `${F1}|a0` },
    });
    await screen.findByText("Буде створено рахунків: 1");
    expect(screen.getByText(/Кілька валют: UAH, EUR/)).toBeTruthy();
    expect(body().getAllByText(COMPUTED)).toHaveLength(1);
    nothingAsked();
  });

  it("IMP-08@main-flows AC30: the bank and the card of the statement are data of the row, with no form", async () => {
    const { client } = api([row(null, "··5678", null, { source: "statement", currency: "EUR" })], {
      [`GET /v1/import/batches/${BATCH}/parse`]: () => ({
        status: 200,
        body: { files: [{ fileId: F1, detected: { bank: "Revolut", currency: "EUR", mask: "…5678" } }] },
      }),
    });
    renderAt(at, client);
    await ready();
    const first = (await body().findByText(/Revolut/)).closest("tr")!;
    const text = within(first).getAllByRole("cell")[0]!.textContent ?? "";
    expect(text).toContain("EUR");
    expect(text).toContain("Revolut");
    expect(text).toContain("картка ··5678");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("IMP-08@main-flows AC30: when the parse cannot be read the row is still shown, without the bank and the card", async () => {
    const { client } = api([row(null, "··5678", null, { source: "statement", currency: "EUR" })], {
      [`GET /v1/import/batches/${BATCH}/parse`]: () => problem(503, "MODULE_UNAVAILABLE"),
    });
    renderAt(at, client);
    await ready();
    const first = body().getAllByRole("row")[1]!;
    expect(within(first).getAllByRole("cell")[0]!.textContent).toContain("виписка · EUR");
    expect(within(first).getAllByRole("cell")[0]!.textContent).not.toContain("картка");
  });
});
