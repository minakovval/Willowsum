import { cleanup, screen, waitFor } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { colors } from "@willowsum/ui";
import { fakeApi, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";

/**
 * IMP-04@main-flows AC12 (#1706): the «Можливий дубль» mark in the list of «Транзакції» follows the open pairs the
 * server lists (`GET /v1/duplicate-proposals`) — a pair an import stored as doubtful too, not only a found one. A row
 * outside every open pair has no mark; a failed read of the pairs leaves the list without marks, never without rows.
 * Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const FOOD = "00000000-0000-4000-8000-0000000000c1";
const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b1";
const C = "00000000-0000-4000-8000-0000000000c2";
const eur = (amount: string) => ({ amount, currency: "EUR" });

const tx = (id: string, counterparty: string, amount: string) => ({
  id,
  accountId: ACC,
  amount: eur(amount),
  type: "expense",
  date: "2026-10-05",
  counterparty,
  description: null,
  status: "posted",
  source: "imported",
  hidden: false,
  split: null,
  transfer: null,
  mergedInto: null,
  mergedDuplicates: [],
  note: null,
  tags: [],
  review: null,
  version: 1,
  recordedAt: "2026-10-05T09:14:00Z",
});
const ROWS = [
  tx(A, "Таблична Кава", "-9.99"),
  tx(B, "Банківська Кава", "-10.99"),
  tx(C, "Окрема Крамниця", "-3.00"),
];
const total = (amount: string) => ({
  total: eur(amount),
  converted: false,
  approximate: false,
  nearestRateCount: 0,
  partial: false,
  noRateCount: 0,
});
const pair = {
  first: { transactionId: A, accountId: ACC, amount: eur("-9.99"), date: "2026-10-05" },
  second: { transactionId: B, accountId: ACC, amount: eur("-10.99"), date: "2026-10-05" },
  reason: "amount",
  amountDifference: eur("1.00"),
};

function open(proposals: Reply) {
  const handlers: Record<string, Reply> = {
    "GET /v1/transactions": {
      status: 200,
      body: {
        items: ROWS,
        page: 1,
        pageSize: 25,
        count: 3,
        from: 1,
        to: 3,
        summary: {
          currency: "EUR",
          income: total("0.00"),
          expense: total("-23.98"),
          difference: total("-23.98"),
        },
      },
    },
    "GET /v1/accounts": {
      status: 200,
      body: {
        items: [
          {
            id: ACC,
            kind: "current",
            group: "cash",
            name: "Поточний",
            institution: null,
            number: { last4: "4417", masked: "••4417" },
            status: "active",
            closedOn: null,
            source: "manual",
            updatedOn: "2026-11-02",
            favourite: false,
            inProfileCurrency: { total: eur("1.00"), approximate: false, unavailableCount: 0 },
            currencies: [],
            creditCard: null,
            loan: null,
          },
        ],
        nextCursor: null,
      },
    },
    "GET /v1/categories": {
      status: 200,
      body: {
        groups: [
          {
            id: "g1",
            systemKey: null,
            kind: "expense",
            name: "Харчування",
            renamed: false,
            tone: colors["chart-cat-1"].light,
            categories: [
              {
                id: FOOD,
                groupId: "g1",
                systemKey: null,
                kind: "expense",
                name: "Продукти",
                renamed: false,
                icon: "budget",
                color: colors["chart-cat-1"].light,
                iconTone: "white",
                essential: null,
                hidden: false,
                deletable: true,
              },
            ],
          },
        ],
      },
    },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/merchants": { status: 200, body: { items: [] } },
    "GET /v1/duplicate-proposals": proposals,
  };
  for (const r of ROWS)
    handlers[`GET /v1/transactions/${r.id}/category`] = {
      status: 200,
      body: { transactionId: r.id, categoryId: FOOD, source: "manual" },
    };
  const api = fakeApi(handlers);
  renderAt("#/money/transactions", api.client);
  return api;
}

const rowOf = (name: string) =>
  screen.getAllByRole("link", { name: new RegExp(`^${name}`) })[0]!.closest("tr")!;
const marked = (name: string) => rowOf(name).textContent?.includes("Можливий дубль") === true;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  localStorage.clear();
  sessionStorage.clear();
  resetNavigationSession();
  resetAuthState();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("IMP-04@main-flows AC12: «Можливий дубль» in the list of transactions", () => {
  it("IMP-04@main-flows AC12: both sides of an open stored pair carry the mark; a row outside every pair does not", async () => {
    open({ status: 200, body: { count: 1, items: [pair], more: false } });
    await waitFor(() => expect(screen.getAllByRole("link", { name: /^Окрема Крамниця/ }).length).toBe(1));
    await waitFor(() => expect(marked("Таблична Кава")).toBe(true));
    expect(marked("Банківська Кава")).toBe(true);
    expect(marked("Окрема Крамниця")).toBe(false);
  });

  it("IMP-04@main-flows AC12: with no open pair no row is marked; a failed read of the pairs leaves the rows without marks", async () => {
    open({ status: 500, body: {} });
    await waitFor(() => expect(screen.getAllByRole("link", { name: /^Окрема Крамниця/ }).length).toBe(1));
    expect(["Таблична Кава", "Банківська Кава", "Окрема Крамниця"].map(marked)).toEqual([
      false,
      false,
      false,
    ]);
  });
});
