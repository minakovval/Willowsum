import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";

/**
 * G14 part 2 (release main-flows): the step «Рахунки» with the server of #1639 — the balance for today of an account
 * to be made (IMP-08@main-flows FR 8), «без залишку: N» (FR 8, AC42), the multi-currency account (FR 6, IMP-02 FR 1),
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

describe("IMP-08@main-flows G14 part 2: balance for today, multi-currency, bank and card", () => {
  it("IMP-08@main-flows AC42: six accounts, five without a balance — the status line says so, «Назад», and the text about transfers and merging", async () => {
    const { client } = api(SIX);
    renderAt(at, client);
    await screen.findByText("Буде створено рахунків: 6 · без залишку: 5");
    expect(screen.getByRole("button", { name: "Назад" })).toBeTruthy();
    expect(screen.getByText(/Перекази між цими рахунками позначимо після застосування/)).toBeTruthy();
  });

  it("IMP-08@main-flows FR 8: the closing balance of the statement is offered with its date and sent with «Створити рахунок»", async () => {
    const { client, calls } = api([
      row(null, "Моно чорна", 12, { source: "statement", suggestedBalance: SUGGESTED }),
    ]);
    renderAt(at, client);
    await ready();
    const field = within(
      await screen.findByRole("group", { name: "Залишок на сьогодні, UAH, для рахунку Моно чорна" }),
    ).getByRole("textbox") as HTMLInputElement;
    expect(field.value).toMatch(/^1\s500,00$/);
    expect(screen.getByText(/З виписки, на/)).toBeTruthy();
    await screen.findByText("Буде створено рахунків: 1");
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

  it("IMP-08@main-flows FR 8: a balance typed into an empty field is saved when the field is left, and the row stops being «без залишку»", async () => {
    const { client, calls } = api([row("a1", "Готівка", 610), row("a2", "Старий", 9)]);
    renderAt(at, client);
    await screen.findByText("Буде створено рахунків: 2 · без залишку: 2");
    await waitFor(() => expect(decisions(calls)).toHaveLength(2));
    const field = within(
      body().getByRole("group", { name: "Залишок на сьогодні, UAH, для рахунку Готівка" }),
    ).getByRole("textbox");
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "250,5" } });
    fireEvent.blur(field);
    await screen.findByText("Буде створено рахунків: 2 · без залишку: 1");
    await waitFor(() =>
      expect(decisions(calls)).toContainEqual({
        kind: "file-account",
        fileId: F1,
        account: "a1",
        action: "create",
        name: "Готівка",
        currency: "UAH",
        balances: [{ currency: "UAH", amount: "250.50" }],
      }),
    );
  });

  it("IMP-08@main-flows FR 8: text that is not an amount is shown as an error and is not saved", async () => {
    const { client, calls } = api([row("a1", "Готівка", 610)]);
    renderAt(at, client);
    await screen.findByText("Буде створено рахунків: 1 · без залишку: 1");
    await waitFor(() => expect(decisions(calls)).toHaveLength(1));
    const field = within(
      body().getByRole("group", { name: "Залишок на сьогодні, UAH, для рахунку Готівка" }),
    ).getByRole("textbox");
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "abc" } });
    fireEvent.blur(field);
    await waitFor(() => expect(field.getAttribute("aria-invalid")).toBe("true"));
    expect(decisions(calls).filter((d) => d.balances !== undefined)).toEqual([]);
    expect(screen.getByText("Буде створено рахунків: 1 · без залишку: 1")).toBeTruthy();
  });

  it("IMP-08@main-flows FR 8: only a row on «Створити рахунок» has a balance field", async () => {
    const { client } = api([row("a1", "Готівка", 610), row("a2", "Старий", 9)]);
    renderAt(at, client);
    await ready();
    expect(body().getAllByRole("textbox")).toHaveLength(2);
    fireEvent.change(body().getByRole("combobox", { name: /Що зробити з рахунком Старий/ }), {
      target: { value: "skip" },
    });
    await screen.findByText("Буде створено рахунків: 1 · без залишку: 1");
    expect(body().getAllByRole("textbox")).toHaveLength(1);
  });

  it("IMP-08@main-flows FR 8: a refused save of the balance (409) and a lost connection are told, not swallowed", async () => {
    let n = 0;
    const { client } = api([row("a1", "Готівка", 610)], {
      [`POST /v1/import/batches/${BATCH}/decisions`]: () => {
        n += 1;
        return n === 1
          ? { status: 200, body: { version: 4 } }
          : n <= 3
            ? problem(409, "BATCH_STATE_CONFLICT")
            : "network";
      },
    });
    renderAt(at, client);
    await screen.findByText("Буде створено рахунків: 1 · без залишку: 1");
    const field = within(
      body().getByRole("group", { name: "Залишок на сьогодні, UAH, для рахунку Готівка" }),
    ).getByRole("textbox");
    // A 409 is sent once more by itself (the 3rd request); only then is it told.
    const type = (v: string) => {
      fireEvent.focus(field);
      fireEvent.change(field, { target: { value: v } });
      fireEvent.blur(field);
    };
    type("10");
    await screen.findByText(/Файл ще читається/);
    type("20");
    await waitFor(() => expect(n).toBe(4));
    await screen.findByText(/не вдалося зберегти рішення/);
  });

  it("IMP-08@main-flows FR 8: a balance saved before is shown again when the step is opened", async () => {
    const { client } = api([
      row("a1", "Готівка", 610, { decision: "create", balances: [{ currency: "UAH", amount: "42.00" }] }),
    ]);
    renderAt(at, client);
    await screen.findByText("Буде створено рахунків: 1");
    const field = within(
      await body().findByRole("group", { name: "Залишок на сьогодні, UAH, для рахунку Готівка" }),
    ).getByRole("textbox") as HTMLInputElement;
    expect(field.value).toBe("42,00");
  });

  it("IMP-08@main-flows FR 6: a row in euro added to a row in hryvnia makes one account with a field for each currency", async () => {
    const { client, calls } = api([
      row("a0", "Моно", 100),
      row("a1", "Revolut EUR", 20, { currency: "EUR" }),
    ]);
    renderAt(at, client);
    await screen.findByText("Буде створено рахунків: 2 · без залишку: 2");
    fireEvent.change(body().getByRole("combobox", { name: /Що зробити з рахунком Revolut EUR/ }), {
      target: { value: "merge" },
    });
    fireEvent.change(await screen.findByRole("combobox", { name: /До якого рядка додати Revolut EUR/ }), {
      target: { value: `${F1}|a0` },
    });
    await screen.findByText("Буде створено рахунків: 1 · без залишку: 1");
    expect(screen.getByText(/Кілька валют: UAH, EUR/)).toBeTruthy();
    const eur = within(
      body().getByRole("group", { name: "Залишок на сьогодні, EUR, для рахунку Моно" }),
    ).getByRole("textbox");
    fireEvent.focus(eur);
    fireEvent.change(eur, { target: { value: "5" } });
    fireEvent.blur(eur);
    await screen.findByText("Буде створено рахунків: 1");
    await waitFor(() =>
      expect(decisions(calls)).toContainEqual({
        kind: "file-account",
        fileId: F1,
        account: "a0",
        action: "create",
        name: "Моно",
        currency: "UAH",
        balances: [{ currency: "EUR", amount: "5.00" }],
      }),
    );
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
