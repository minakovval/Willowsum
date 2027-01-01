import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { shownAmount, shownName } from "./shown.ts";

/**
 * FIN-03@poc FR 13 (E-2, part 2; canvas ScreenTransactions, remarks 27 and 40): the first column shows the merchant
 * name (fallback: counterparty, bank description), an own transfer shows the other account; the main amount is in the
 * space currency with the own-currency amount under it, or «немає курсу». Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const PAIR = "00000000-0000-4000-8000-000000000002";
const txId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const money = (amount: string, currency: string) => ({ amount, currency });
const noBase = {
  amount: null,
  converted: true,
  approximate: false,
  rate: null,
  unavailable: "no-rate",
} as const;
const sameBase = (a: string) => ({
  amount: money(a, "EUR"),
  converted: false,
  approximate: false,
  rate: null,
  unavailable: null,
});

function tx(n: number, over: Record<string, unknown> = {}) {
  return {
    id: txId(n),
    accountId: ACC,
    amount: money("-250.50", "UAH"),
    type: "expense",
    date: "2026-11-20",
    counterparty: null,
    bankDescription: null,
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
    recordedAt: "2026-11-20T18:48:00Z",
    merchantName: null,
    pairAccount: null,
    baseAmount: {
      amount: money("-9.95", "EUR"),
      converted: true,
      approximate: false,
      rate: { source: "NBU", date: "2026-11-20" },
      unavailable: null,
    },
    ...over,
  };
}

const ROWS = [
  tx(1, { merchantName: "Нова пошта", bankDescription: "NOVA POSHTA 1724", counterparty: "ФОП Нова" }),
  tx(2, { counterparty: "ФОП Коваленко О. В.", amount: money("-796.59", "UAH"), baseAmount: noBase }),
  tx(3, {
    bankDescription: "Переказ з картки 5375…4411",
    amount: money("-42.90", "EUR"),
    baseAmount: sameBase("-42.90"),
  }),
  tx(4, {
    type: "expense",
    transfer: { id: txId(90), role: "outflow", pairTransactionId: txId(5) },
    pairAccount: { id: PAIR, name: "Monobank EUR" },
    amount: money("-100.00", "EUR"),
    baseAmount: sameBase("-100.00"),
  }),
  tx(5, { amount: money("-5.00", "UAH"), baseAmount: noBase }),
];
// A row with nothing to name it (the last): «Без отримувача / платника».
const SUMMARY = {
  currency: "EUR",
  income: {
    total: null,
    converted: false,
    approximate: false,
    nearestRateCount: 0,
    partial: false,
    noRateCount: 0,
  },
  expense: {
    total: null,
    converted: false,
    approximate: false,
    nearestRateCount: 0,
    partial: false,
    noRateCount: 0,
  },
  difference: {
    total: null,
    converted: false,
    approximate: false,
    nearestRateCount: 0,
    partial: false,
    noRateCount: 0,
  },
};

function handlers(rows = ROWS): Record<string, Reply | ((c: Call, u: URL) => Reply)> {
  const out: Record<string, Reply | ((c: Call, u: URL) => Reply)> = {
    "GET /v1/transactions": {
      status: 200,
      body: {
        items: rows,
        page: 1,
        pageSize: 25,
        count: rows.length,
        from: 1,
        to: rows.length,
        summary: SUMMARY,
      },
    },
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/merchants": { status: 200, body: { items: [] } },
  };
  for (const r of rows)
    out[`GET /v1/transactions/${r.id}/category`] = {
      status: 200,
      body: { transactionId: r.id, categoryId: null, source: "manual" },
    };
  return out;
}

/** Text with the no-break and thin spaces of the formatter as plain spaces. */
const plain = (text: string | null) => (text ?? "").replace(/[\u00a0\u202f]/g, " ");
const row = (name: RegExp) => screen.getByRole("link", { name }).closest("tr")!;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  localStorage.clear();
  sessionStorage.clear();
  resetNavigationSession();
  resetAuthState();
});
afterEach(cleanup);

describe("FIN-03@poc FR 13: the shown name", () => {
  it("FIN-03@poc FR 13 (name): the first column shows merchant → counterparty → bank description → «Без отримувача / платника»", () => {
    const none = "Без отримувача / платника";
    expect(shownName({ merchantName: "Нова пошта", counterparty: "ФОП", bankDescription: "NP" }, none)).toBe(
      "Нова пошта",
    );
    expect(shownName({ merchantName: null, counterparty: "ФОП", bankDescription: "NP" }, none)).toBe("ФОП");
    expect(shownName({ merchantName: null, counterparty: " ", bankDescription: "NP 1" }, none)).toBe("NP 1");
    expect(shownName({ merchantName: null, counterparty: null, bankDescription: null }, none)).toBe(none);
    // An older reply without the new fields still names the row.
    expect(shownName({ counterparty: "ФОП", bankDescription: null }, none)).toBe("ФОП");
  });

  it("FIN-03@poc FR 13 (name): the table names each row by the rule, and an own transfer by the other account without a «переказ» mark beside it", async () => {
    renderAt("#/money/transactions", fakeApi(handlers()).client);
    await waitFor(() => expect(screen.getAllByRole("row").length).toBe(ROWS.length + 1));
    expect(within(row(/^Нова пошта,/)).getByText("Нова пошта")).toBeTruthy();
    expect(within(row(/^ФОП Коваленко О. В.,/)).getByText("ФОП Коваленко О. В.")).toBeTruthy();
    expect(within(row(/^Переказ з картки 5375…4411,/)).getByText("Переказ з картки 5375…4411")).toBeTruthy();
    expect(within(row(/^Без отримувача \/ платника,/)).getByText("Без отримувача / платника")).toBeTruthy();
    const transfer = row(/^Monobank EUR,/);
    expect(within(transfer).getByText("Monobank EUR")).toBeTruthy();
    // The type column says «переказ»; the name cell holds no badge of it.
    expect(within(transfer).getAllByText("переказ").length).toBeGreaterThan(0);
    expect(transfer.querySelector(".ws-tx-who .ws-badge")).toBeNull();
  });
});

describe("FIN-03@poc FR 13: the amount in the space currency", () => {
  it("FIN-03@poc FR 13 (amount): converted record — the main amount in the space currency, the own-currency amount smaller under it; copeks stay", () => {
    expect(shownAmount(ROWS[0]!)).toEqual({
      amount: { value: "-9.95", currency: "EUR" },
      secondary: { value: "-250.50", currency: "UAH" },
    });
    // The space currency itself: one line.
    expect(shownAmount(ROWS[2]!)).toEqual({ amount: { value: "-42.90", currency: "EUR" } });
  });

  it("FIN-03@poc FR 13 (amount): no rate on the date — the own amount stays and «немає курсу» stands under it", () => {
    expect(shownAmount(ROWS[1]!)).toEqual({ amount: { value: "-796.59", currency: "UAH" }, noRate: true });
  });

  it("FIN-03@poc FR 13 (amount): the table shows both lines, formatted by the shared formatter with the currency, and speaks both", async () => {
    renderAt("#/money/transactions", fakeApi(handlers()).client);
    await waitFor(() => expect(screen.getAllByRole("row").length).toBe(ROWS.length + 1));
    const converted = row(/^Нова пошта,/);
    const cell = converted.querySelector(".ws-row-money")!;
    expect(plain(cell.textContent)).toContain("−9,95 €");
    expect(plain(cell.querySelector(".ws-row-money-sub")!.textContent)).toBe("−250,50 ₴");
    const link = within(converted).getByRole("link");
    expect(plain(link.getAttribute("aria-label"))).toMatch(/мінус 9,95 євро/);
    expect(plain(link.getAttribute("aria-label"))).toMatch(/у валюті рахунку мінус 250,50 гривні/);
    const noRate = row(/^ФОП Коваленко О. В.,/);
    expect(plain(noRate.querySelector(".ws-row-money")!.textContent)).toContain("−796,59 ₴");
    expect(noRate.querySelector(".ws-row-money-sub")!.textContent).toBe("немає курсу");
    expect(plain(within(noRate).getByRole("link").getAttribute("aria-label"))).toMatch(/немає курсу/);
    // One-line record: no second line.
    expect(row(/^Переказ з картки/).querySelector(".ws-row-money-sub")).toBeNull();
  });
});
