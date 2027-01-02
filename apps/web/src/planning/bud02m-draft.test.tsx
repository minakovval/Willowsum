import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import { vi } from "vitest";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, plain, resetAuthState } from "../auth/testing.tsx";
import { endSession } from "../auth/session.ts";
import { forgetBudgetDraft } from "./budget/draft.ts";
import { BudgetWizardPage } from "./budget/WizardPage.tsx";

/**
 * BUD-02@PoC FR 2 (owner, 2027-01-01): the unfinished budget stays in this tab until sign-out, close or reload.
 * All figures are synthetic.
 */
const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const eur = (amount: string) => ({ amount, currency: "EUR" });
const category = (n: number, groupId: string, name: string, kind = "expense") => ({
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
const group = (n: number, kind: string, name: string, categories: unknown[]) => ({
  id: id(n),
  systemKey: null,
  kind,
  name,
  renamed: false,
  tone: "x",
  categories,
});
type Server = {
  currency: string;
  today: string;
  space: string;
  email: string;
  /** Category numbers that are gone meanwhile. */
  gone: number[];
  transport: string;
};
const server = (): Server => ({
  currency: "EUR",
  today: "2026-11-18",
  space: "s-1",
  email: "a@example.test",
  gone: [],
  transport: "160.00",
});
const RECENT = { from: "2026-08", to: "2026-10" };
const START = {
  start: "period-start",
  firstPeriod: "2026-11",
  from: "2026-11-01",
  to: "2026-11-30",
  days: null,
  daysInPeriod: null,
};
const wizard = (s: Server) => ({
  today: s.today,
  midPeriod: true,
  starts: [START],
  fromSpending: {
    available: true,
    historyMonths: 7,
    base: RECENT,
    outdated: false,
    dataTo: "2026-10",
    periods: [RECENT],
    unavailable: null,
    incomePlan: eur("3000.00"),
    incomeIrregular: false,
    incomes: [{ categoryId: id(3), average: eur("2990.00"), plan: eur("3000.00"), irregular: false }],
    categories: [
      { categoryId: id(1), average: eur("405.00"), limit: eur("410.00") },
      { categoryId: id(2), average: eur("158.20"), limit: eur(s.transport) },
    ].filter((c) => !s.gone.some((n) => id(n) === c.categoryId)),
  },
});
const tree = (s: Server) => ({
  groups: [
    group(
      100,
      "expense",
      "Щоденне",
      [category(1, id(100), "Продукти"), category(2, id(100), "Транспорт")].filter(
        (c) => !s.gone.some((n) => id(n) === c.id),
      ),
    ),
    group(101, "income", "Дохід", [category(3, id(101), "Зарплата", "income")]),
  ],
});
const ALLOCATION = {
  period: "2026-11",
  incomePlan: eur("3000.00"),
  limits: eur("570.00"),
  balance: {
    recurringOutsideLimits: eur("0.00"),
    unallocated: eur("2430.00"),
    debtMinimums: eur("0.00"),
    goalContributions: eur("0.00"),
    difference: eur("2430.00"),
    kind: "surplus",
    amount: eur("2430.00"),
  },
  choice: null,
  spendable: { period: "2026-11", amount: eur("1902.00"), missing: [] },
};
const ok = (body: unknown) => ({ status: 200, body });

let now: Server;
function mount(over: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi({
    "GET /v1/session": ok({ email: now.email, name: "Тест" }),
    "GET /v1/spaces": ok({ spaces: [{ id: now.space, name: "Дім", current: true, role: "owner" }] }),
    "GET /v1/budget": ok({ budget: null }),
    "GET /v1/budget/wizard": ok(wizard(now)),
    "GET /v1/categories": ok(tree(now)),
    "GET /v1/space": ok({ name: "Дім", dataRegion: "eu", reportingCurrency: now.currency }),
    "POST /v1/budget": { status: 201, body: { id: "b1" } },
    "POST /v1/budget/allocation": ok(ALLOCATION),
    ...over,
  });
  render(
    <I18nProvider>
      <AuthApiProvider value={api.client}>
        <BudgetWizardPage />
      </AuthApiProvider>
    </I18nProvider>,
  );
  return api;
}

const FORM = "#/planning/budget/new";
beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  forgetBudgetDraft();
  window.localStorage.clear();
  window.sessionStorage.clear();
  now = server();
  window.location.hash = FORM;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const startButton = () => screen.getByRole("button", { name: "Почати з цим бюджетом" });
const ready = async () => {
  await screen.findByRole("button", { name: "Почати з цим бюджетом" });
  await waitFor(() => expect(startButton().getAttribute("aria-disabled")).not.toBe("true"));
};
const open = async () => {
  const api = mount();
  await ready();
  return api;
};
const field = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;
const type = (name: string, value: string) => {
  fireEvent.focus(field(name));
  fireEvent.change(field(name), { target: { value } });
  fireEvent.blur(field(name));
};
const PRODUCTS = "Ліміт: Продукти";
const TRANSPORT = "Ліміт: Транспорт";
const SALARY = "План доходу: Зарплата";
const digits = (name: string) => plain(field(name).value).replace(/[^\d,]/g, "");
const startOver = () => screen.queryByRole("button", { name: "Почати спочатку" });
const tabAsks = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
const goTo = async (hash: string) => {
  await act(async () => {
    window.location.hash = hash;
    await new Promise((r) => setTimeout(r, 0));
  });
};
/** Leaves by an address and comes back, as a link and then «Створити бюджет» do. */
const leaveAndReturn = async () => {
  await goTo("#/transactions");
  cleanup();
  await goTo(FORM);
  return open();
};

describe("BUD-02@PoC FR 2: the unfinished budget stays in this tab", () => {
  it("BUD-02@PoC AC40, CMP-21@ds AC33: leaving by a link asks nothing, and the typed amounts are there on return", async () => {
    await open();
    type(PRODUCTS, "500");
    type(SALARY, "3500");
    expect(tabAsks()).toBe(true);
    await goTo("#/transactions");
    expect(window.location.hash).toBe("#/transactions");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    now.transport = "170.00";
    await goTo(FORM);
    await open();
    expect(digits(PRODUCTS)).toBe("500,00");
    expect(digits(SALARY)).toContain("3500");
    // What was not touched comes from the fresh data.
    expect(digits(TRANSPORT)).toBe("170,00");
  });

  it("BUD-02@PoC AC40: the cross closes without a question and keeps the amounts", async () => {
    await open();
    type(PRODUCTS, "500");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Закрити" })));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    cleanup();
    await goTo(FORM);
    await open();
    expect(digits(PRODUCTS)).toBe("500,00");
  });

  it("BUD-02@PoC AC40: «Назад» of the browser asks nothing and keeps even the amount still in the focused field", async () => {
    await goTo("#/planning/budget");
    await goTo(FORM);
    await open();
    act(() => field(PRODUCTS).focus());
    fireEvent.change(field(PRODUCTS), { target: { value: "505" } });
    await act(async () => {
      window.history.back();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(window.location.hash).toBe("#/planning/budget");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    cleanup();
    await goTo(FORM);
    await open();
    expect(digits(PRODUCTS)).toBe("505,00");
  });

  it("BUD-02@PoC AC40: the step of the wizard and the amounts typed on it come back", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Скласти бюджет інакше" }));
    const next = () => fireEvent.click(screen.getByRole("button", { name: /Далі/ }));
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    next();
    fireEvent.click(screen.getAllByRole("radio")[0]!);
    next();
    type(PRODUCTS, "480");
    await goTo("#/transactions");
    cleanup();
    await goTo(FORM);
    mount();
    await waitFor(() => expect(digits(PRODUCTS)).toBe("480,00"));
    expect(startOver()).not.toBeNull();
  });

  it("BUD-02@PoC AC41: «Почати спочатку» brings the proposed amounts back at once, with «Відмінити»", async () => {
    await open();
    expect(startOver()).toBeNull();
    type(PRODUCTS, "500");
    fireEvent.click(startOver()!);
    expect(digits(PRODUCTS)).toBe("410,00");
    expect(startOver()).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Відмінити" }));
    expect(digits(PRODUCTS)).toBe("500,00");
    fireEvent.click(startOver()!);
    await leaveAndReturn();
    expect(digits(PRODUCTS)).toBe("410,00");
    expect(startOver()).toBeNull();
  });

  it("BUD-02@PoC AC42: signing out forgets the amounts", async () => {
    await open();
    type(PRODUCTS, "500");
    act(() => endSession("signed-out"));
    cleanup();
    await goTo(FORM);
    await open();
    expect(digits(PRODUCTS)).toBe("410,00");
  });

  it.each([
    ["another space", { space: "s-2" }],
    ["another user", { email: "b@example.test" }],
  ])("BUD-02@PoC AC42: %s does not see the amounts", async (_, other) => {
    await open();
    type(PRODUCTS, "500");
    cleanup();
    Object.assign(now, other);
    await open();
    expect(digits(PRODUCTS)).toBe("410,00");
    cleanup();
    now = server();
    await open();
    expect(digits(PRODUCTS)).toBe("500,00");
  });

  it("BUD-02@PoC AC43: a category that is gone leaves the amounts and the request", async () => {
    await open();
    type(PRODUCTS, "500");
    type(TRANSPORT, "200");
    now.gone = [2];
    const api = await leaveAndReturn();
    expect(screen.queryByRole("textbox", { name: TRANSPORT })).toBeNull();
    fireEvent.click(startButton());
    await waitFor(() =>
      expect(api.calls.some((c) => c.method === "POST" && c.path === "/v1/budget")).toBe(true),
    );
    const body = api.calls.find((c) => c.method === "POST" && c.path === "/v1/budget")!.body as {
      limits: { categoryId: string; amount: { amount: string } }[];
    };
    expect(body.limits).toEqual([{ categoryId: id(1), amount: eur("500.00") }]);
  });

  it.each([
    ["the currency of the space changed", { currency: "USD" }],
    ["the month passed", { today: "2026-12-02" }],
  ])("BUD-02@PoC AC43: %s — old amounts are not applied", async (_, change) => {
    await open();
    type(PRODUCTS, "500");
    Object.assign(now, change);
    await leaveAndReturn();
    expect(digits(PRODUCTS)).toBe("410,00");
    expect(startOver()).toBeNull();
  });

  it("BUD-02@PoC AC44: after the budget is created the next open is clean", async () => {
    await open();
    type(PRODUCTS, "500");
    await waitFor(() => expect(startButton().getAttribute("aria-disabled")).not.toBe("true"));
    await act(async () => void fireEvent.click(startButton()));
    await waitFor(() => expect(window.location.hash).not.toBe(FORM));
    await leaveAndReturn();
    expect(digits(PRODUCTS)).toBe("410,00");
  });

  it("BUD-02@PoC AC44: the amounts stay out of the address, the browser storage and the console", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    await open();
    type(PRODUCTS, "987654");
    await leaveAndReturn();
    const stored = JSON.stringify([
      { ...window.localStorage },
      { ...window.sessionStorage },
      window.location.href,
      window.history.state,
      logs.flatMap((l) => l.mock.calls.map(String)),
    ]);
    expect(stored).not.toContain("987654");
    expect(within(document.body).getByDisplayValue(/987/)).toBeTruthy();
  });

  it("BUD-02@PoC AC40: a base the person did not choose follows the fresh data", async () => {
    const older = { from: "2026-05", to: "2026-07" };
    let imported = false;
    const openOnce = async () => {
      mount({
        "GET /v1/budget/wizard": (_, url) => {
          const old = !imported || url.searchParams.get("to") === older.to;
          const body = wizard({ ...now, transport: old ? "160.00" : "900.00" });
          const periods = imported ? [RECENT, older] : [older];
          return ok({
            ...body,
            fromSpending: { ...body.fromSpending, base: old ? older : RECENT, periods },
          });
        },
      });
      await ready();
    };
    await openOnce();
    type(PRODUCTS, "500");
    await goTo("#/transactions");
    cleanup();
    imported = true;
    await goTo(FORM);
    await openOnce();
    expect(digits(PRODUCTS)).toBe("500,00");
    expect(digits(TRANSPORT)).toBe("900,00");
  });

  it("BUD-02@PoC AC40: the chosen base stays through two returns and «Почати спочатку»", async () => {
    const older = { from: "2026-05", to: "2026-07" };
    const over = {
      "GET /v1/budget/wizard": (_: unknown, url: URL) => {
        const old = url.searchParams.get("to") === older.to;
        const body = wizard({ ...now, transport: old ? "900.00" : "160.00" });
        const base = old ? older : RECENT;
        return ok({ ...body, fromSpending: { ...body.fromSpending, base, periods: [RECENT, older] } });
      },
    };
    const again = async () => {
      await goTo("#/transactions");
      cleanup();
      await goTo(FORM);
      mount(over);
      await waitFor(() => expect(digits(TRANSPORT)).toBe("900,00"));
    };
    const next = () => fireEvent.click(screen.getByRole("button", { name: /Далі/ }));
    mount(over);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Скласти бюджет інакше" }));
    await act(
      async () => void fireEvent.change(screen.getByRole("combobox"), { target: { value: older.to } }),
    );
    next();
    fireEvent.click(screen.getAllByRole("radio")[0]!);
    next();
    type(PRODUCTS, "480");
    await again();
    await again();
    expect(digits(PRODUCTS)).toBe("480,00");
    fireEvent.click(startOver()!);
    type(PRODUCTS, "470");
    await again();
    expect(digits(PRODUCTS)).toBe("470,00");
  });

  it("BUD-02@PoC AC41: the heading takes the focus after «Почати спочатку» and «Відмінити»", async () => {
    await open();
    const heading = () => document.querySelector(".bud-ready h2");
    type(PRODUCTS, "500");
    await act(async () => void fireEvent.click(startOver()!));
    expect(document.activeElement).toBe(heading());
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Відмінити" })));
    expect(document.activeElement).toBe(heading());
  });

  it("BUD-02@PoC AC41: with only an unreadable text there is nothing for «Відмінити» to bring back", async () => {
    await open();
    type(PRODUCTS, "abc");
    await act(async () => void fireEvent.click(startOver()!));
    expect(digits(PRODUCTS)).toBe("410,00");
    expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull();
  });

  it("BUD-02@PoC AC40: a person who left while the budget was being created is not pulled back", async () => {
    let answer = () => {};
    const api = mount({
      "POST /v1/budget": () =>
        new Promise((resolve) => {
          answer = () => resolve({ status: 201, body: { id: "b1" } });
        }),
    });
    await ready();
    fireEvent.click(startButton());
    await waitFor(() =>
      expect(api.calls.some((c) => c.path === "/v1/budget" && c.method === "POST")).toBe(true),
    );
    await goTo("#/transactions");
    cleanup();
    await act(async () => {
      answer();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(window.location.hash).toBe("#/transactions");
  });

  const unknownOwner = { "GET /v1/session": { status: 500, body: {} } };

  it("BUD-02@PoC AC40, CMP-21@ds AC33: when nothing can be kept, leaving with typed amounts asks first", async () => {
    mount(unknownOwner);
    await ready();
    type(PRODUCTS, "500");
    await goTo("#/transactions");
    await waitFor(() => expect(screen.getByRole("alertdialog")).toBeTruthy());
    expect(window.location.hash).toBe(FORM);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Не зберігати" }));
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(window.location.hash).toBe("#/transactions");
  });

  it("BUD-02@PoC AC44: when nothing can be kept, creating the budget still asks nothing", async () => {
    mount(unknownOwner);
    await ready();
    type(PRODUCTS, "500");
    await waitFor(() => expect(startButton().getAttribute("aria-disabled")).not.toBe("true"));
    await act(async () => {
      fireEvent.click(startButton());
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(window.location.hash).not.toBe(FORM);
  });
});
