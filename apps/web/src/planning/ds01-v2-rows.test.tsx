import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import { fakeApi, plain, renderAt, resetAuthState } from "../auth/testing.tsx";

/**
 * DS-01@poc (design v2, owner's notes of 2026-12-28): the rows of the cards of «Бюджет». A payment is «name — amount»
 * with «date · status» under it, three rows until «Ще N …» expands them, the totals are at the bottom of the cards; «…» of an income row and of a group stands beside the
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
  paidOn: null as string | null,
  counted: true,
  interest: null,
});

type Payment = ReturnType<typeof payment>;
const paid = (n: number) => ({ ...payment(n), status: "paid", paidOn: payment(n).dueOn });

async function openBudget(payments: number | Payment[], extra: { hash?: string } = {}) {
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
        summary: {
          spent: eur("100.00"),
          limits: eur("400.00"),
          overspend: { amount: eur("0.00"), count: 0 },
          optionalLimits: eur("400.00"),
          mandatoryRemaining: eur("0.00"),
          unpaidRecurring: eur("1.00"),
          mandatoryNeeded: eur("0.00"),
          free: eur("300.00"),
        },
      },
    },
    "GET /v1/recurring/months/2026-11": {
      status: 200,
      body: {
        month: "2026-11",
        from: "2026-11-01",
        to: "2026-11-30",
        items: Array.isArray(payments)
          ? payments
          : Array.from({ length: payments }, (_, i) => payment(i + 1)),
      },
    },
  });
  renderAt(extra.hash ?? "#/planning/budget", api.client);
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

  const region = () => card("recurring");
  const more = () => within(region()).queryByRole("button", { name: /^(Ще \d|Згорнути)/ });
  const all = () => within(region()).queryByRole("link", { name: "Усі платежі" });
  const rows = (list: HTMLElement) => within(list).getAllByRole("listitem");

  it("BUD-02@poc FR 9: three payments are all shown, with no button and no link", async () => {
    const list = await openBudget(3);
    expect(rows(list)).toHaveLength(3);
    expect(more()).toBeNull();
    expect(all()).toBeNull();
  });

  it("BUD-02@poc FR 9: more than three are three rows and «Ще N …», which expands in place and keeps the focus", async () => {
    const list = await openBudget(8);
    expect(rows(list)).toHaveLength(3);
    const button = more()!;
    expect(plain(button.textContent)).toBe("Ще 5 платежів");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    button.focus();
    fireEvent.click(button);
    expect(rows(list)).toHaveLength(8);
    expect(more()).toBe(button);
    expect(plain(button.textContent)).toBe("Згорнути");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(button);
    expect(all()).toBeNull();
    // The card grows down in its column; nothing holds the height of the others (GRID-04 FR 1, owner 2026-12-31).
    expect(region().parentElement!.className).toContain("plan-stack");
    expect(document.querySelector("[data-bud-cards]")).toBeNull();
    fireEvent.click(button);
    expect(rows(list)).toHaveLength(3);
  });

  it("BUD-02@poc FR 9: expanded shows at most eight rows, then «Усі платежі» to «Регулярні платежі»", async () => {
    const list = await openBudget(11);
    expect(all()).toBeNull();
    expect(plain(more()!.textContent)).toBe("Ще 8 платежів");
    fireEvent.click(more()!);
    expect(rows(list)).toHaveLength(8);
    expect(all()!.getAttribute("href")).toContain("recurring");
  });

  it("BUD-02@poc FR 9: unpaid charges stand first; a paid row has no date beside its status", async () => {
    const list = await openBudget([paid(1), paid(2), paid(3), payment(4)]);
    expect(rows(list).map((r) => r.querySelector(".bud-recurring-name")!.textContent)).toEqual([
      "Платіж 4",
      "Платіж 1",
      "Платіж 2",
    ]);
    expect(rows(list)[0]!.querySelector(".bud-recurring-date")).not.toBeNull();
    expect(rows(list)[1]!.querySelector(".bud-recurring-date")).toBeNull();
  });

  it("BUD-02@poc FR 9: the totals are the last line of «Дохід» and «Регулярні платежі»", async () => {
    await openBudget(2);
    const income = card("income").querySelector("section > :last-child")!;
    expect(plain(income.textContent)).toBe("Отримано з 100 €100 €");
    const left = region().querySelector("section > :last-child")!;
    expect(plain(left.textContent)).toBe("Ще сплатити1 €");
    expect(card("income").querySelector(".bud-figures")).toBeNull();
    expect(region().querySelector(".bud-figures")).toBeNull();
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
