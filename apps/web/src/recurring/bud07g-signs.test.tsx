import { cleanup, screen, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, plain, renderAt, resetAuthState } from "../auth/testing.tsx";

/**
 * BUD-07@poc: an expense says «−», and «Очікується» of the next charge stands in «Наступне», so that «Останнє списання»
 * holds only what has already been charged. Today is 2026-11-16 in Kyiv.
 */
const money = (amount: string) => ({ amount, currency: "EUR" });
const [ACC_CARD, ACC_CURRENT, CAT_SUBS, CAT_UTIL, CAT_SALARY] = ["a1", "a2", "c1", "c2", "c3"];

function payment(over: Record<string, unknown>) {
  return {
    id: "p0000000-0000-4000-8000-000000000000",
    name: "Spotify",
    type: "expense",
    frequency: "month",
    expectedAmount: money("17.99"),
    anchorDate: "2026-08-03",
    nextDate: "2026-12-03",
    endDate: null,
    categoryId: CAT_SUBS,
    accountId: ACC_CARD,
    merchantId: null,
    source: "manual",
    subscription: true,
    variable: false,
    createdOn: "2026-11-01",
    version: 1,
    ...over,
  };
}

const PAYMENTS = [
  payment({ id: "p1", name: "YouTube", nextDate: "2026-11-18" }),
  payment({ id: "p2", name: "Spotify", nextDate: "2026-12-03" }),
  payment({
    id: "p3",
    name: "Квартплата",
    subscription: false,
    variable: true,
    expectedAmount: money("90.00"),
    categoryId: CAT_UTIL,
    accountId: ACC_CURRENT,
    nextDate: "2026-11-28",
  }),
  payment({
    id: "p4",
    name: "Зарплата · Олена",
    type: "income",
    subscription: false,
    expectedAmount: money("3400.00"),
    categoryId: CAT_SALARY,
    accountId: ACC_CURRENT,
    nextDate: "2026-12-01",
  }),
];

const charge = (over: Record<string, unknown>) => ({
  dueOn: "2026-11-05",
  expectedAmount: money("17.99"),
  status: "expected",
  transactionId: null,
  paidOn: null,
  amount: null,
  overdueDays: null,
  markedOn: null,
  approximate: false,
  amountChange: null,
  ...over,
});

const status = (paymentId: string, over: Record<string, unknown>) => ({
  paymentId,
  state: "active",
  expectedAmount: money("17.99"),
  amountChange: null,
  missesInRow: 0,
  approximate: false,
  lastCharge: null,
  nextCharge: null,
  ...over,
});

const proposal = {
  key: "m1|expense|EUR|month|2026-08-20",
  merchant: { id: "m0000000-0000-4000-8000-000000000001", name: "Megogo" },
  type: "expense",
  frequency: "month",
  variable: false,
  expectedAmount: money("5.99"),
  nextDate: "2026-11-20",
  anchorDate: "2026-08-20",
  lastDate: "2026-10-20",
  accountId: "a1",
  transactionIds: ["t1", "t2", "t3"],
  origin: "current",
  dataEndsOn: null,
};

const expected = (dueOn: string) => charge({ dueOn, status: "expected" });
const STATUSES = [
  status("p1", { lastCharge: expected("2026-11-18") }),
  status("p2", { lastCharge: expected("2026-12-03") }),
  status("p3", { lastCharge: null }),
  status("p4", { lastCharge: expected("2026-12-01") }),
];
const CHARGES: Record<string, unknown[]> = {
  p1: [
    charge({ dueOn: "2026-09-18", status: "skipped" }),
    charge({ dueOn: "2026-10-18", status: "paid", paidOn: "2026-10-18" }),
    expected("2026-11-18"),
  ],
  p2: [expected("2026-12-03")],
  p4: [expected("2026-12-01")],
};

function api(payments = PAYMENTS) {
  const handlers: Parameters<typeof fakeApi>[0] = {
    "GET /v1/recurring/payments": { status: 200, body: { items: payments } },
    "GET /v1/recurring/proposals": {
      status: 200,
      body: { items: [proposal], more: false, noCounterparty: false },
    },
    "GET /v1/recurring/statuses": { status: 200, body: { items: STATUSES } },
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
  };
  for (const p of PAYMENTS)
    handlers[`GET /v1/recurring/payments/${p.id}/charges`] = {
      status: 200,
      body: { paymentId: p.id, items: CHARGES[p.id] ?? [] },
    };
  return fakeApi(handlers);
}

const cells = (name: string) =>
  within(screen.getByRole("rowheader", { name: new RegExp(name) }).closest("tr")!)
    .getAllByRole("cell")
    .map((c) => plain(c.textContent));

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-16T10:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("BUD-07@poc S-141: signs and the next charge", () => {
  it("BUD-07@poc FR 3: «≈» is explained once under the table and once under «Найближчі»", async () => {
    renderAt("#/planning/recurring", api().client);
    await screen.findByRole("table");
    const note = "≈ — сума щоразу інша, показано очікувану";
    for (const name of [/^Усі/, /^Найближчі/])
      expect(within(screen.getByRole("region", { name })).getAllByText(note)).toHaveLength(1);
  });

  it("BUD-07@poc FR 3: without a variable payment there is no note about «≈»", async () => {
    renderAt("#/planning/recurring", api(PAYMENTS.map((p) => ({ ...p, variable: false }))).client);
    await screen.findByRole("table");
    expect(screen.queryByText(/сума щоразу інша/)).toBeNull();
  });

  it("BUD-07@poc FR 7: an expense says «−» in the table, income «+», a variable one «≈» before the sign", async () => {
    renderAt("#/planning/recurring", api().client);
    await screen.findByRole("table");
    expect(cells("^YouTube")[3]).toBe("\u221217,99 €");
    expect(cells("^Квартплата")[3]).toBe("≈ \u221290,00 €");
    expect(cells("^Зарплата")[3]).toBe("+3 400,00 €");
  });

  it("BUD-07@poc FR 7: proposals, «Найближчі» and the calendar say «−» as the table does", async () => {
    renderAt("#/planning/recurring", api().client);
    await screen.findByRole("table");
    expect(plain(document.querySelector(".rec-proposal-list")!.textContent)).toContain("\u22125,99 €");
    const nearest = plain(screen.getByRole("region", { name: "Найближчі" }).textContent);
    expect(nearest).toContain("\u221217,99 €");
    expect(nearest).toContain("≈ \u221290,00 €");
    const days = [...document.querySelectorAll(".rec-cal-amount")].map((a) => plain(a.textContent));
    expect(days.length).toBeGreaterThan(0);
    for (const amount of days) expect(amount).toMatch(/^(≈ )?[\u2212+]/);
  });

  it("BUD-07@poc FR 9: «Очікується» stands in «Наступне»; «Останнє списання» shows the latest closed charge or «ще не було»", async () => {
    renderAt("#/planning/recurring", api().client);
    await screen.findByRole("table");
    expect(cells("^YouTube")[1]).toMatch(/^18 лист\..*Очікується/);
    expect(cells("^YouTube")[4]).toContain("Сплачено 18 жовт.");
    expect(cells("^YouTube")[4]).not.toContain("Очікується");
    expect(cells("^Spotify")[1]).toContain("Очікується");
    expect(cells("^Spotify")[4]).toBe("ще не було");
    expect(cells("^Квартплата")[1]).toBe("28 лист.");
    expect(cells("^Квартплата")[4]).toBe("ще не було");
    expect(cells("^Зарплата")[1]).toContain("Очікується");
    expect(cells("^Зарплата")[4]).toBe("ще не було");
  });
});
