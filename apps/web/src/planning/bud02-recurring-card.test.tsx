import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import { fakeApi, plain, problem, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { findLoadError } from "../testing/findError.ts";

/**
 * BUD-02@poc FR 9 (wave 4, row 26; #1046 item 2): the card «Регулярні платежі» of «Бюджет» (S-121, board PocPlanBudget)
 * lists the month's payments with their status from `GET /v1/recurring/months/{month}`, in its states: loading, error,
 * empty and `items: null` (no history). Names and amounts are synthetic.
 */
const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const eur = (amount: string) => ({ amount, currency: "EUR" });
const G = id(100);
const LONG = "Синтетична-підписка-з-дуже-довгою-назвою-без-пробілів-для-перевірки-переносу-тексту-у-картці";

const PERIOD = {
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
  incomeActual: eur("0.00"),
  incomePlan: eur("0.00"),
  incomeCategories: [],
  outsidePlan: { categories: [], total: eur("0.00") },
  plannedSavings: eur("0.00"),
  proportional: null,
  totals: { limits: eur("400.00"), spent: eur("100.00"), remaining: eur("300.00") },
  expectedPayments: { categories: [{ categoryId: id(1), amount: eur("209.49") }], total: eur("209.49") },
};
const TREE = {
  groups: [
    {
      id: G,
      systemKey: null,
      kind: "expense",
      name: "Щоденне",
      renamed: false,
      tone: "x",
      categories: [
        {
          id: id(1),
          groupId: G,
          systemKey: null,
          kind: "expense",
          name: "Продукти",
          renamed: false,
          icon: "tag",
          color: colors["chart-cat-1"].light,
          iconTone: "white",
          essential: null,
          hidden: false,
          deletable: true,
        },
      ],
    },
  ],
};
const BUDGET = {
  budget: {
    id: "b0000000-0000-4000-8000-000000000001",
    createdOn: "2026-09-03",
    currency: "EUR",
    firstPeriod: "2026-09",
    incomePlan: eur("0.00"),
    incomePlans: [],
    limits: [],
    proportional: null,
    version: 7,
  },
};

const charge = (n: number, over: Record<string, unknown>) => ({
  kind: "payment",
  paymentId: id(200 + n),
  accountId: null,
  name: `Платіж ${n}`,
  type: "expense",
  subscription: false,
  variable: false,
  dueOn: "2026-11-05",
  expectedAmount: eur("10.00"),
  status: "expected",
  overdueDays: null,
  transactionId: null,
  paidOn: null,
  counted: true,
  interest: null,
  ...over,
});
const month = (items: unknown) => ({
  status: 200,
  body: { month: "2026-11", from: "2026-11-01", to: "2026-11-30", items },
});

function openBudget(reply: Reply | (() => Promise<Reply>)) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-18T10:00:00Z"));
  const api = fakeApi({
    "GET /v1/budget": { status: 200, body: BUDGET },
    "GET /v1/categories": { status: 200, body: TREE },
    "GET /v1/budget/periods/2026-11": { status: 200, body: PERIOD },
    "GET /v1/recurring/months/2026-11": reply,
  });
  renderAt("#/planning/budget", api.client);
  return api;
}
const card = () => document.querySelector<HTMLElement>("[data-plan-region='recurring']")!;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("BUD-02@poc «Бюджет»: the card «Регулярні платежі»", () => {
  it("BUD-02@poc FR 9: lists the month's payments, unpaid first and then by date, with name, amount and status, as a list under the card's heading", async () => {
    const api = openBudget(
      month([
        charge(1, {
          name: "Оренда",
          dueOn: "2026-11-01",
          expectedAmount: eur("1200.00"),
          status: "paid",
          paidOn: "2026-11-01",
        }),
        charge(2, { name: LONG, dueOn: "2026-11-10", status: "overdue", overdueDays: 8, variable: true }),
        charge(3, { name: "Зарплата", type: "income", dueOn: "2026-11-25", expectedAmount: eur("500.00") }),
      ]),
    );
    await screen.findByRole("table");
    const region = card();
    const list = await within(region).findByRole("list", { name: "Регулярні платежі місяця" });
    expect(within(region).getByRole("heading", { level: 2, name: "Регулярні платежі" })).toBeTruthy();
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(plain(rows[0]!.textContent)).toContain(LONG);
    expect(plain(rows[0]!.textContent)).toContain("≈");
    expect(plain(region.textContent)).not.toMatch(/\d,\d\d/);
    expect(within(rows[0]!).getByText("Статус: Прострочено на 8 днів")).toBeTruthy();
    expect(plain(rows[1]!.textContent)).toContain("+500 €");
    expect(plain(rows[2]!.textContent)).toContain("Оренда");
    expect(plain(rows[2]!.textContent)).toContain("1 200 €");
    expect(within(rows[2]!).getByText(/Статус: Сплачено/)).toBeTruthy();
    // «сплачено N з M»: the counted expense charges only; the income is not in it.
    expect(plain(region.textContent)).toContain("сплачено 1 з 2");
    // The colour is never the only sign: every row shows its marker and the word of its status.
    expect(within(list).getAllByText(/^Статус: /)).toHaveLength(3);
    expect(api.calls.some((c) => c.path === "/v1/recurring/months/2026-11")).toBe(true);
  });

  it("BUD-02@poc FR 9: an expense of the card says «−», as on «Регулярні платежі»", async () => {
    openBudget(
      month([
        charge(1, { name: "Оренда", expectedAmount: eur("1200.00") }),
        charge(2, { name: "Світло", dueOn: "2026-11-10", variable: true }),
      ]),
    );
    await screen.findByRole("table");
    const list = await within(card()).findByRole("list", { name: "Регулярні платежі місяця" });
    const amounts = [...list.querySelectorAll(".bud-recurring-amount")].map((a) => plain(a.textContent));
    expect(amounts).toEqual(["\u22121 200 €", "≈ \u221210 €"]);
  });

  it("BUD-02@poc FR 9: while the payments load the card shows a skeleton, not an empty line", async () => {
    openBudget(() => new Promise<Reply>(() => {}));
    await screen.findByRole("table");
    await waitFor(() => expect(card().querySelector(".ws-skeleton")).not.toBeNull());
    expect(plain(card().textContent)).not.toContain("регулярних платежів немає");
  });

  it("BUD-02@poc FR 9: a failed read shows the error with «Спробувати ще раз» and the code, and a retry shows the payments", async () => {
    let calls = 0;
    openBudget(async () => {
      calls += 1;
      return calls === 1 ? problem(500, "INTERNAL") : month([charge(1, { name: "Оренда" })]);
    });
    await screen.findByRole("table");
    const alert = await findLoadError(card());
    expect(plain(alert.textContent)).toContain("Не вдалося завантажити платежі місяця.");
    fireEvent.click(within(alert).getByRole("button", { name: "Спробувати ще раз" }));
    expect(await screen.findByText("Оренда")).toBeTruthy();
    expect(card().querySelector("[data-state='error']")).toBeNull();
  });

  it("BUD-02@poc FR 9: a month without payments shows the calm line, not a blank card", async () => {
    openBudget(month([]));
    await screen.findByRole("table");
    await waitFor(() =>
      expect(plain(card().textContent)).toContain("Цього місяця регулярних платежів немає"),
    );
    expect(within(card()).queryByRole("list")).toBeNull();
  });

  it("BUD-02@poc FR 9: a month older than the history (`items: null`) says it is not known, never «немає»", async () => {
    openBudget(month(null));
    await screen.findByRole("table");
    await waitFor(() => expect(plain(card().textContent)).toContain("Платежі цього місяця поки не відомі"));
    expect(plain(card().textContent)).not.toContain("регулярних платежів немає");
  });
});
