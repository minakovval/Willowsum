import { cleanup, screen, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import { fakeApi, plain, renderAt, resetAuthState } from "../auth/testing.tsx";

/**
 * DS-01@poc (design v2, owner's notes of 2026-12-28): the rows of the cards of «Бюджет». A payment is «name — amount»
 * with «date · status» under it and at most six rows are shown; «…» of an income row and of a group stands beside the
 * name. Names and amounts are synthetic.
 */
const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const eur = (amount: string) => ({ amount, currency: "EUR" });
const G = id(100);
const G_INCOME = id(101);
const category = (n: number, groupId: string, name: string, kind: "expense" | "income") => ({
  id: id(n),
  groupId,
  systemKey: null,
  kind,
  name,
  renamed: false,
  icon: "tag",
  color: colors["chart-cat-1"].light,
  iconTone: "white",
  essential: null,
  hidden: false,
  deletable: true,
});
const group = (groupId: string, name: string, kind: "expense" | "income", categories: unknown[]) => ({
  id: groupId,
  systemKey: null,
  kind,
  name,
  renamed: false,
  tone: "x",
  categories,
});

const payment = (n: number) => ({
  kind: "payment",
  paymentId: id(200 + n),
  accountId: null,
  name: `Платіж ${n}`,
  type: "expense",
  subscription: false,
  variable: false,
  dueOn: `2026-11-${String(n).padStart(2, "0")}`,
  expectedAmount: eur("10.00"),
  status: "expected",
  overdueDays: null,
  transactionId: null,
  paidOn: null,
  counted: true,
  interest: null,
});

async function openBudget(payments: number) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-18T10:00:00Z"));
  const api = fakeApi({
    "GET /v1/budget": {
      status: 200,
      body: {
        budget: {
          id: "b0000000-0000-4000-8000-000000000001",
          createdOn: "2026-09-03",
          currency: "EUR",
          firstPeriod: "2026-09",
          incomePlan: eur("100.00"),
          incomePlans: [],
          limits: [],
          proportional: null,
          version: 1,
        },
      },
    },
    "GET /v1/categories": {
      status: 200,
      body: {
        groups: [
          group(G, "Щоденне", "expense", [category(1, G, "Продукти", "expense")]),
          group(G_INCOME, "Доходи", "income", [category(2, G_INCOME, "Зарплата", "income")]),
        ],
      },
    },
    "GET /v1/budget/periods/2026-11": {
      status: 200,
      body: {
        period: "2026-11",
        mode: "current",
        currency: "EUR",
        approximate: { nearestRateCount: 0, unavailableCount: 0 },
        groups: [
          {
            groupId: G,
            categories: [
              {
                categoryId: id(1),
                groupId: G,
                limit: eur("400.00"),
                mandatory: false,
                spent: eur("100.00"),
                remaining: eur("300.00"),
              },
            ],
          },
        ],
        incomeActual: eur("100.00"),
        incomePlan: eur("100.00"),
        incomeCategories: [
          { categoryId: id(2), plan: eur("100.00"), actual: eur("100.00"), inBudgetCurrency: null },
        ],
        outsidePlan: { categories: [], total: eur("0.00") },
        plannedSavings: eur("0.00"),
        proportional: null,
        totals: { limits: eur("400.00"), spent: eur("100.00"), remaining: eur("300.00") },
        expectedPayments: { categories: [{ categoryId: id(1), amount: eur("1.00") }], total: eur("1.00") },
      },
    },
    "GET /v1/recurring/months/2026-11": {
      status: 200,
      body: {
        month: "2026-11",
        from: "2026-11-01",
        to: "2026-11-30",
        items: Array.from({ length: payments }, (_, i) => payment(i + 1)),
      },
    },
  });
  renderAt("#/planning/budget", api.client);
  await screen.findByRole("table");
  return screen.findByRole("list", { name: "Регулярні платежі місяця" });
}
const card = (region: string) => document.querySelector<HTMLElement>(`[data-plan-region='${region}']`)!;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("DS-01@poc: rows of the cards of «Бюджет» in design v2", () => {
  it("DS-01@poc: a payment row is the name, the amount and one line with the date and the status", async () => {
    const list = await openBudget(1);
    const row = within(list).getByRole("listitem");
    expect([...row.children].map((c) => c.className)).toEqual([
      "bud-recurring-name",
      "bud-recurring-amount",
      "bud-recurring-meta",
    ]);
    const meta = row.querySelector(".bud-recurring-meta")!;
    expect([...meta.children].map((c) => c.className)).toEqual([
      "bud-recurring-date",
      "bud-recurring-status",
    ]);
  });

  it("DS-01@poc: six payments are all shown", async () => {
    const list = await openBudget(6);
    expect(within(list).getAllByRole("listitem")).toHaveLength(6);
    expect(card("recurring").querySelector(".bud-recurring-more")).toBeNull();
  });

  it("DS-01@poc: more than six are five rows and «Ще N …» that opens «Регулярні платежі»", async () => {
    const list = await openBudget(8);
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
    const more = card("recurring").querySelector<HTMLAnchorElement>("a.bud-recurring-more")!;
    expect(plain(more.textContent)).toBe("Ще 3 платежі");
    expect(more.getAttribute("href")).toContain("recurring");
    expect(plain(card("recurring").textContent)).toContain("0 з 8");
  });

  it("DS-01@poc: the name of an income row and of a group is its rename button; «+» ends the group row", async () => {
    await openBudget(1);
    const income = card("income").querySelector(".bud-income-list li")!;
    expect(income.querySelector(".bud-name button")).toBeTruthy();
    expect(income.querySelector(".bud-income-figures button")).toBeNull();
    const header = screen.getByRole("columnheader", { name: "Щоденне" });
    expect(within(header).getByRole("button")).toBeTruthy();
    expect(header.textContent).toBe("Щоденне");
    expect(header.closest("tr")!.querySelector("td.bud-group-add button")).toBeTruthy();
  });
});
