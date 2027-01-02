import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, plain, problem, resetAuthState, type Reply } from "../auth/testing.tsx";
import { BudgetWizardPage } from "./budget/WizardPage.tsx";

/**
 * BUD-02@poc e) (wave 2, row 124): the wizard S-122 «Спосіб», S-123 «Період», S-124 «Ліміти». The page alone, on the
 * budget API (`GET /v1/budget/wizard`, `GET /v1/budget`, `GET /v1/categories`, `GET /v1/space`, `POST /v1/budget`).
 * Boards: PocPlanBudgetWiz1, Wiz1NoHist, Wiz2, Wiz3, PocPlanBudgetTexts. The figures are synthetic and the server's:
 * the screen computes none of them. The creation is on S-287 «Розподіл»; its own tests are in bud02g-distribution.test.tsx.
 */
const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const eur = (amount: string) => ({ amount, currency: "EUR" });
const category = (n: number, groupId: string, name: string) => ({
  id: id(n),
  groupId,
  systemKey: null,
  kind: "expense",
  name,
  renamed: false,
  icon: "tag",
  color: colors["chart-cat-1"].light,
  iconTone: "white",
  essential: null,
  hidden: false,
  deletable: true,
});
const TREE = {
  groups: [
    {
      id: id(100),
      systemKey: null,
      kind: "expense",
      name: "Щоденне",
      renamed: false,
      tone: "x",
      categories: [category(1, id(100), "Продукти"), category(2, id(100), "Транспорт")],
    },
    {
      id: id(101),
      systemKey: null,
      kind: "income",
      name: "Дохід",
      renamed: false,
      tone: "x",
      categories: [{ ...category(3, id(101), "Зарплата"), kind: "income" }],
    },
  ],
};
const starts = (mid: boolean) =>
  mid
    ? [
        {
          start: "period-start",
          firstPeriod: "2026-11",
          from: "2026-11-01",
          to: "2026-11-30",
          days: null,
          daysInPeriod: null,
        },
        {
          start: "next-period",
          firstPeriod: "2026-12",
          from: "2026-12-01",
          to: "2026-12-31",
          days: null,
          daysInPeriod: null,
        },
        {
          start: "proportional",
          firstPeriod: "2026-11",
          from: "2026-11-18",
          to: "2026-11-30",
          days: 13,
          daysInPeriod: 30,
        },
      ]
    : [
        {
          start: "period-start",
          firstPeriod: "2026-11",
          from: "2026-11-01",
          to: "2026-11-30",
          days: null,
          daysInPeriod: null,
        },
      ];
const RECENT = { from: "2026-08", to: "2026-10" };
type Unavailable = { reason: "no-transactions" | "uncategorized" | "too-few-months"; count: number };
const wizard = (
  over: {
    available?: boolean;
    months?: number;
    mid?: boolean;
    periods?: { from: string; to: string }[];
    base?: { from: string; to: string };
    dataTo?: string;
    unavailable?: Unavailable;
    limit?: string;
  } = {},
) => ({
  today: over.mid === false ? "2026-11-01" : "2026-11-18",
  midPeriod: over.mid !== false,
  starts: starts(over.mid !== false),
  fromSpending: {
    available: over.available !== false,
    historyMonths: over.months ?? 7,
    base: over.available === false ? null : (over.base ?? RECENT),
    outdated: over.available !== false && (over.base ?? RECENT).to !== "2026-10",
    dataTo: over.dataTo ?? "2026-10",
    periods: over.available === false ? [] : (over.periods ?? [over.base ?? RECENT]),
    unavailable:
      over.available === false
        ? (over.unavailable ?? { reason: "too-few-months" as const, count: over.months ?? 0 })
        : null,
    incomePlan: over.available === false ? null : eur("5600.00"),
    incomeIrregular: false,
    // FR 21: the income categories with their plan; the plan of the budget is their sum.
    incomes:
      over.available === false
        ? []
        : [{ categoryId: id(3), average: eur("5600.00"), plan: eur("5600.00"), irregular: false }],
    categories:
      over.available === false
        ? []
        : [
            { categoryId: id(1), average: eur("405.00"), limit: eur(over.limit ?? "410.00") },
            { categoryId: id(2), average: eur("158.20"), limit: eur("160.00") },
          ],
  },
});

const ALLOCATION = {
  period: "2026-11",
  incomePlan: eur("5600.00"),
  limits: eur("2860.00"),
  balance: {
    recurringOutsideLimits: eur("0.00"),
    unallocated: eur("2740.00"),
    debtMinimums: eur("0.00"),
    difference: eur("2740.00"),
    kind: "surplus",
    amount: eur("2740.00"),
  },
  choice: null,
  spendable: { period: "2026-11", amount: eur("2902.34"), missing: [] },
};

function mount(over: Parameters<typeof fakeApi>[0] = {}, locale?: "en") {
  const api = fakeApi({
    "GET /v1/budget": { status: 200, body: { budget: null } },
    "GET /v1/budget/wizard": { status: 200, body: wizard() },
    "GET /v1/categories": { status: 200, body: TREE },
    "GET /v1/space": { status: 200, body: { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR" } },
    "POST /v1/budget": { status: 201, body: { id: "b1" } },
    "POST /v1/budget/allocation": { status: 200, body: ALLOCATION },
    "GET /v1/goals": { status: 200, body: { goals: [] } },
    "GET /v1/debts": { status: 200, body: { debts: [] } },
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    ...over,
  });
  render(
    <I18nProvider {...(locale ? { initialLocale: locale } : {})}>
      <AuthApiProvider value={api.client}>
        <BudgetWizardPage />
      </AuthApiProvider>
    </I18nProvider>,
  );
  return api;
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  window.location.hash = "#/planning/budget/new";
});
afterEach(cleanup);

const create = async () => {
  next();
  await screen.findByRole("heading", { name: "Розподіл профіциту" });
  const button = screen.getByRole("button", { name: "Створити бюджет" });
  await waitFor(() => expect(button.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(button);
};
const next = () => fireEvent.click(screen.getByRole("button", { name: /Далі/ }));
const postBody = (api: ReturnType<typeof mount>) =>
  api.calls.find((c) => c.method === "POST" && c.path === "/v1/budget")?.body as {
    firstPeriod: string;
    proportional: boolean;
    incomePlan?: { amount: string; currency: string };
    incomePlans?: { categoryId: string; amount: { amount: string; currency: string } }[];
    limits: { categoryId: string; amount: { amount: string } }[];
  };

describe("BUD-02@poc e) S-122 «Спосіб»", () => {
  it("BUD-02@poc FR 2: the step offers «Створити за моїми витратами» and «Почати з нуля» with the budget currency (FLW-34@poc FR 3)", async () => {
    mount();
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    expect(screen.getByText("Валюта бюджету — EUR.")).toBeTruthy();
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => (r as HTMLInputElement).checked)).toEqual([true, false]);
    expect(screen.getByText("Створити за моїми витратами")).toBeTruthy();
    expect(screen.getByText("Почати з нуля")).toBeTruthy();
    expect(plain(document.body.textContent)).toContain("Є 7 повних місяців категоризованих транзакцій.");
    expect(plain(document.body.textContent)).toContain("План доходу — середній дохід за ці місяці: 5 600 €");
  });

  it("BUD-02@poc EC 2: with fewer than 3 months the first option is inactive with the reason, «Почати з нуля» is chosen (FLW-34@poc AC2, FR 3)", async () => {
    mount({ "GET /v1/budget/wizard": { status: 200, body: wizard({ available: false, months: 2 }) } });
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios[0]!.disabled).toBe(true);
    expect(radios[1]!.checked).toBe(true);
    expect(plain(document.body.textContent)).toContain(
      "Потрібно щонайменше 3 місяці категоризованих транзакцій поспіль · зараз є 2 повні місяці",
    );
  });
});

describe("BUD-02@poc e) S-123 «Період»", () => {
  it("BUD-02@poc FR 14: on the last day of a month the start names that day only: no «посеред періоду», no «1/30»", async () => {
    const last = wizard();
    mount({
      "GET /v1/budget/wizard": {
        status: 200,
        body: {
          ...last,
          today: "2026-11-30",
          starts: last.starts.map((st) =>
            st.start === "proportional" ? { ...st, from: "2026-11-30", days: 1 } : st,
          ),
        },
      },
    });
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    next();
    await screen.findByRole("heading", { name: "Період бюджету" });
    // Owner 2027-01-01: on the last day there is no «посеред періоду» and no «1/30».
    expect(
      screen.getByText("Сьогодні 30 листопада, останній день місяця. З якого дня рахувати бюджет?"),
    ).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "З якого дня рахувати бюджет" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: /^Лише\s30\sлистопада/ })).toBeTruthy();
    expect(
      screen.getByText(
        "Ліміти, план доходу й заощадження порахуємо за один день. З наступного місяця повні суми.",
      ),
    ).toBeTruthy();
    expect(plain(document.body.textContent)).not.toContain("1/30");
    expect(document.body.textContent).not.toContain("30–30");
    expect(document.body.innerHTML).not.toContain("посеред періоду");
  });

  it("BUD-02@poc AC15 and EC 3: in the middle of a month three starts are shown, none chosen, and «Далі» is inactive until one is (FLW-34@poc FR 5)", async () => {
    mount();
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    next();
    await screen.findByRole("heading", { name: "Період бюджету" });
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.checked)).toEqual([false, false, false]);
    expect(screen.getByRole("radiogroup", { name: "Ви починаєте посеред періоду" })).toBeTruthy();
    expect(screen.getByText("З 1 листопада")).toBeTruthy();
    expect(screen.getByText("З наступного місяця (1 грудня)")).toBeTruthy();
    expect(screen.getByText("Пропорційно на 18–30 листопада (13/30)")).toBeTruthy();
    expect(screen.queryByRole("radio", { name: /тиждень/i })).toBeNull();
    const button = screen.getByRole("button", { name: /Далі/ });
    expect(button.getAttribute("aria-disabled") === "true" || (button as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByText("Оберіть, як порахувати перший період")).toBeTruthy();
    fireEvent.click(radios[2]!);
    expect(screen.getByRole("button", { name: /Далі/ }).getAttribute("aria-disabled")).not.toBe("true");
  });

  it("BUD-02@poc FR 5: on the first of a month there is no choice of a start", async () => {
    mount({ "GET /v1/budget/wizard": { status: 200, body: wizard({ mid: false }) } });
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    next();
    await screen.findByRole("heading", { name: "Період бюджету" });
    expect(screen.queryAllByRole("radio").length).toBe(0);
    next();
    await screen.findByRole("heading", { name: "Ліміти категорій" });
  });
});

describe("BUD-02@poc e) S-124 «Ліміти» and the creation", () => {
  async function toLimits(api = mount()) {
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    next();
    fireEvent.click((await screen.findAllByRole("radio"))[2]!);
    next();
    await screen.findByRole("heading", { name: "Ліміти категорій" });
    return api;
  }

  it("BUD-02@poc AC1: an amount that does not parse keeps «Створити бюджет» inactive and nothing is sent in its place", async () => {
    const api = await toLimits();
    const income = screen.getByRole("textbox", { name: /План доходу: Зарплата/ });
    fireEvent.change(income, { target: { value: "12,345" } });
    fireEvent.blur(income);
    const limit = screen.getByRole("textbox", { name: "Ліміт: Продукти" });
    fireEvent.change(limit, { target: { value: "abc" } });
    fireEvent.blur(limit);
    const forward = screen.getByRole("button", { name: /Далі/ });
    expect(forward.getAttribute("aria-disabled") === "true" || (forward as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(plain(document.body.textContent)).toContain(
      "Щоб продовжити, виправте: План доходу: Зарплата, Продукти",
    );
    fireEvent.click(forward);
    expect(api.calls.some((c) => c.method === "POST" && c.path === "/v1/budget")).toBe(false);
    // Corrected: the button works again and the corrected amounts go as typed.
    fireEvent.change(income, { target: { value: "5000" } });
    fireEvent.blur(income);
    fireEvent.change(limit, { target: { value: "300" } });
    fireEvent.blur(limit);
    await create();
    await waitFor(() => expect(postBody(api)).toBeTruthy());
    expect(postBody(api).incomePlans).toEqual([
      { categoryId: id(3), amount: { amount: "5000.00", currency: "EUR" } },
    ]);
    expect(postBody(api).limits[0]!.amount.amount).toBe("300.00");
  });

  it("BUD-02@poc AC1: an empty income plan is not sent as 0", async () => {
    const api = await toLimits();
    const income = screen.getByRole("textbox", { name: /План доходу: Зарплата/ });
    fireEvent.change(income, { target: { value: "" } });
    fireEvent.blur(income);
    await create();
    await waitFor(() => expect(postBody(api)).toBeTruthy());
    expect(postBody(api).incomePlan).toBeUndefined();
    expect(postBody(api).incomePlans).toBeUndefined();
  });

  it("BUD-02@poc AC1: «Назад» and «Далі» keep the edited limits (FLW-34@poc FR 6)", async () => {
    await toLimits();
    const field = screen.getByRole("textbox", { name: "Ліміт: Транспорт" });
    fireEvent.change(field, { target: { value: "170" } });
    fireEvent.blur(field);
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    next();
    expect(plain((screen.getByRole("textbox", { name: "Ліміт: Транспорт" }) as HTMLInputElement).value)).toBe(
      "170,00",
    );
  });

  it("BUD-02@poc AC1: an invalid amount left behind by «Назад» does not keep «Створити бюджет» inactive when the step opens again", async () => {
    const api = await toLimits();
    const limit = screen.getByRole("textbox", { name: "Ліміт: Продукти" });
    fireEvent.change(limit, { target: { value: "abc" } });
    fireEvent.blur(limit);
    expect(plain(document.body.textContent)).toContain("Щоб продовжити, виправте");
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    next();
    expect(plain(document.body.textContent)).not.toContain("Щоб продовжити, виправте");
    await create();
    await waitFor(() => expect(postBody(api)).toBeTruthy());
  });

  it("BUD-02@poc AC1: «За моїми витратами» fills the limits and the income plan with the server's figures; they can be changed and go as decimal strings", async () => {
    const api = mount();
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    next();
    fireEvent.click((await screen.findAllByRole("radio"))[2]!);
    next();
    await screen.findByRole("heading", { name: "Ліміти категорій" });
    expect(screen.getByText("Продукти")).toBeTruthy();
    expect(screen.getByRole("rowheader", { name: "Зарплата" })).toBeTruthy();
    expect(plain(document.body.textContent)).toContain("405 €");
    expect((screen.getByRole("textbox", { name: "Ліміт: Продукти" }) as HTMLInputElement).value).toBe(
      "410,00",
    );
    expect(
      plain((screen.getByRole("textbox", { name: /План доходу: Зарплата/ }) as HTMLInputElement).value),
    ).toBe("5 600,00");
    const field = screen.getByRole("textbox", { name: "Ліміт: Транспорт" });
    fireEvent.change(field, { target: { value: "170" } });
    fireEvent.blur(field);
    await create();
    await waitFor(() => expect(postBody(api)).toBeTruthy());
    const body = postBody(api);
    expect(body.firstPeriod).toBe("2026-11");
    expect(body.proportional).toBe(true);
    expect(body.incomePlans).toEqual([{ categoryId: id(3), amount: { amount: "5600.00", currency: "EUR" } }]);
    expect(body.limits.map((l) => [l.categoryId, l.amount.amount])).toEqual([
      [id(1), "410.00"],
      [id(2), "170.00"],
    ]);
  });

  it("BUD-02@poc FR 2: «Почати з нуля» opens the limits without amounts and creates a budget without limits", async () => {
    const api = mount();
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    fireEvent.click(screen.getAllByRole("radio")[1]!);
    next();
    fireEvent.click((await screen.findAllByRole("radio"))[1]!);
    next();
    await screen.findByRole("heading", { name: "Ліміти категорій" });
    expect((screen.getByRole("textbox", { name: "Ліміт: Продукти" }) as HTMLInputElement).value).toBe("");
    expect(screen.queryByText("Середнє 3 міс.")).toBeNull();
    await create();
    await waitFor(() => expect(postBody(api)).toBeTruthy());
    const body = postBody(api);
    expect(body.limits).toEqual([]);
    expect(body.proportional).toBe(false);
    expect(body.incomePlan).toBeUndefined();
    expect(body.incomePlans).toBeUndefined();
  });

  it("BUD-02@poc FR 2: the wizard opened by «Почати з нуля» has that way chosen and starts with empty amounts", async () => {
    window.location.hash = "#/planning/budget/new?method=zero";
    const api = mount();
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    expect((screen.getByRole("radio", { name: /Почати з нуля/ }) as HTMLInputElement).checked).toBe(true);
    next();
    fireEvent.click((await screen.findAllByRole("radio"))[1]!);
    next();
    await screen.findByRole("heading", { name: "Ліміти категорій" });
    expect((screen.getByRole("textbox", { name: "Ліміт: Продукти" }) as HTMLInputElement).value).toBe("");
    await create();
    await waitFor(() => expect(postBody(api)).toBeTruthy());
    expect(postBody(api).limits).toEqual([]);
  });

  it("BUD-02 e) error state: a refused creation shows the error and keeps the entered amounts", async () => {
    const api = mount({ "POST /v1/budget": problem(500, "INTERNAL") });
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    next();
    fireEvent.click((await screen.findAllByRole("radio"))[0]!);
    next();
    await screen.findByRole("heading", { name: "Ліміти категорій" });
    await create();
    await screen.findByText("Не вдалося створити бюджет. Спробуйте ще раз");
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect((screen.getByRole("textbox", { name: "Ліміт: Продукти" }) as HTMLInputElement).value).toBe(
      "410,00",
    );
    expect(api.calls.filter((c) => c.method === "POST" && c.path === "/v1/budget").length).toBe(1);
  });

  it("BUD-02 e) error state: a failed load shows «Не вдалося завантажити бюджет» with a retry", async () => {
    mount({ "GET /v1/budget/wizard": problem(500, "INTERNAL") });
    await screen.findByText("Не вдалося завантажити бюджет.");
    expect(screen.getByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
  });

  it.each([
    ["GET /v1/space", problem(404, "NOT_FOUND")],
    ["GET /v1/budget/wizard", problem(503, "MODULE_UNAVAILABLE")],
    ["GET /v1/budget", problem(404, "NOT_FOUND")],
  ])(
    "BUD-02 e) error state: a function not available (%s) reads «Не вдалося завантажити бюджет», never the sign-in text",
    async (call, reply) => {
      mount({ [call]: reply });
      await screen.findByText("Не вдалося завантажити бюджет.");
      expect(screen.queryByText(/Реєстрація і вхід/)).toBeNull();
    },
  );
});

const OLD = { from: "2025-10", to: "2025-12" };
const EARLIER = { from: "2025-06", to: "2025-08" };
const reply = (over: Parameters<typeof wizard>[0]): Reply => ({ status: 200, body: wizard(over) });
const text = () => plain(document.body.textContent);

describe("BUD-02@poc: the base of the wizard is the last months with data", () => {
  it("BUD-02@poc AC30: an old base names its months with the year and warns that the data ends there", async () => {
    mount({ "GET /v1/budget/wizard": reply({ base: OLD, dataTo: "2025-12" }) });
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    expect(text()).toContain("середні витрати за жовтень–грудень 2025, округлені");
    expect(text()).toContain("Дані закінчуються в грудні 2025");
    expect(text()).toContain("Перевірте ліміти: витрати могли змінитися.");
    // One period: nothing to choose.
    expect(screen.queryByRole("combobox", { name: "За які місяці рахувати" })).toBeNull();
    next();
    fireEvent.click((await screen.findAllByRole("radio"))[0]!);
    next();
    await screen.findByRole("heading", { name: "Ліміти категорій" });
    expect(text()).toContain("за середніми витратами жовтня–грудня 2025");
    expect(text()).toContain("Дані закінчуються в грудні 2025");
  });

  it("BUD-02@poc AC30: a base ending with the last month reads as before, without the year, a warning or a choice", async () => {
    mount();
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    expect(text()).toContain("середні витрати за серпень–жовтень, округлені");
    expect(text()).not.toContain("Перевірте ліміти");
    expect(screen.queryByRole("combobox", { name: "За які місяці рахувати" })).toBeNull();
  });

  it("BUD-02@poc AC30: newer data after the base is not called the end of the data; a year boundary names both years", async () => {
    mount({
      "GET /v1/budget/wizard": reply({ base: { from: "2025-11", to: "2026-01" }, dataTo: "2026-10" }),
    });
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    expect(text()).toContain("Це не останні місяці: листопад 2025 – січень 2026");
    expect(text()).not.toContain("Дані закінчуються");
  });

  it("BUD-02@poc AC32: another period can be chosen; the limits and the income plan come from it", async () => {
    const api = mount({
      "GET /v1/budget/wizard": (_call: unknown, url: URL) =>
        url.searchParams.get("to") === "2025-08"
          ? reply({ base: EARLIER, periods: [OLD, EARLIER], dataTo: "2025-12", limit: "90.00" })
          : reply({ base: OLD, periods: [OLD, EARLIER], dataTo: "2025-12" }),
    });
    const select = await screen.findByRole("combobox", { name: "За які місяці рахувати" });
    expect([...select.querySelectorAll("option")].slice(1).map((o) => plain(o.textContent))).toEqual([
      "Жовтень–грудень 2025",
      "Червень–серпень 2025",
    ]);
    fireEvent.change(select, { target: { value: "2025-08" } });
    await waitFor(() => expect(text()).toContain("середні витрати за червень–серпень 2025"));
    expect(text()).toContain("Це не останні місяці: червень–серпень 2025");
    expect(api.calls.filter((c) => c.path === "/v1/budget/wizard")).toHaveLength(2);
    next();
    fireEvent.click((await screen.findAllByRole("radio"))[0]!);
    next();
    await screen.findByRole("heading", { name: "Ліміти категорій" });
    expect((screen.getByRole("textbox", { name: "Ліміт: Продукти" }) as HTMLInputElement).value).toBe(
      "90,00",
    );
  });

  it.each([
    [
      { reason: "uncategorized", count: 42 },
      "Транзакції є, але 42 з них без категорії.",
      "Призначити категорії",
      "#/money/transactions/review",
    ],
    [{ reason: "no-transactions", count: 0 }, "Транзакцій ще немає.", "Імпортувати виписки", "#/import"],
    [
      { reason: "too-few-months", count: 0 },
      "повних місяців з транзакціями ще немає",
      "Імпортувати виписки",
      "#/import",
    ],
    [{ reason: "too-few-months", count: 1 }, "зараз є 1 повний місяць", "Імпортувати виписки", "#/import"],
  ] as const)(
    "BUD-02@poc AC31: the method says why it is not available and where to go (%o)",
    async (unavailable, message, link, href) => {
      mount({
        "GET /v1/budget/wizard": reply({ available: false, months: unavailable.count, unavailable }),
      });
      await screen.findByRole("heading", { name: "Як створити бюджет?" });
      expect((screen.getAllByRole("radio")[0] as HTMLInputElement).disabled).toBe(true);
      expect(text()).toContain(message);
      expect(screen.getByRole("link", { name: link }).getAttribute("href")).toBe(href);
    },
  );

  it("BUD-02@poc AC32: another period keeps the amounts typed under «Почати з нуля»", async () => {
    mount({
      "GET /v1/budget/wizard": (_call: unknown, url: URL) =>
        reply({
          base: url.searchParams.get("to") === "2025-08" ? EARLIER : OLD,
          periods: [OLD, EARLIER],
          dataTo: "2025-12",
        }),
    });
    await screen.findByRole("combobox", { name: "За які місяці рахувати" });
    fireEvent.click(screen.getByRole("radio", { name: /Почати з нуля/ }));
    next();
    fireEvent.click((await screen.findAllByRole("radio"))[0]!);
    next();
    await screen.findByRole("heading", { name: "Ліміти категорій" });
    const limit = () => screen.getByRole("textbox", { name: "Ліміт: Продукти" }) as HTMLInputElement;
    fireEvent.change(limit(), { target: { value: "120" } });
    fireEvent.blur(limit());
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    fireEvent.change(screen.getByRole("combobox", { name: "За які місяці рахувати" }), {
      target: { value: "2025-08" },
    });
    await waitFor(() => expect(text()).toContain("червень–серпень 2025"));
    next();
    next();
    await screen.findByRole("heading", { name: "Ліміти категорій" });
    expect(limit().value).toContain("120");
  });

  it("BUD-02@poc AC31: in English one operation without a category «has» none", async () => {
    mount(
      {
        "GET /v1/budget/wizard": reply({
          available: false,
          unavailable: { reason: "uncategorized", count: 1 },
        }),
      },
      "en",
    );
    await screen.findByRole("heading", { name: "How do you want to create the budget?" });
    expect(text()).toContain("1 of them has no category");
  });
});

describe("BUD-02@poc FR 3: the limits cover the regular payments of the budget's first month (#2949)", () => {
  const answer = () => {
    const body = wizard();
    const categories = [
      // A category with payments and no spending: no average; only next month's payments.
      { categoryId: id(1), average: eur("0"), limit: null, nextPeriodLimit: eur("100") },
      { categoryId: id(2), average: eur("23.98"), limit: eur("30"), nextPeriodLimit: eur("20") },
    ];
    return { status: 200, body: { ...body, fromSpending: { ...body.fromSpending, categories } } };
  };
  const field = (name: string) =>
    (screen.getByRole("textbox", { name: `Ліміт: ${name}` }) as HTMLInputElement).value;
  const back = () => fireEvent.click(screen.getByRole("button", { name: "Назад" }));
  const choose = async (index: number) => {
    fireEvent.click((await screen.findAllByRole("radio"))[index]!);
    next();
    await screen.findByRole("heading", { name: "Ліміти категорій" });
  };

  it("BUD-02@poc FR 3: «З наступного місяця» opens with that month's limits; another start moves only the untouched ones", async () => {
    mount({ "GET /v1/budget/wizard": answer() });
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    next();
    await choose(1);
    expect(field("Продукти")).toContain("100");
    expect(field("Транспорт")).toContain("20");
    const groceries = screen.getByRole("textbox", { name: "Ліміт: Продукти" });
    fireEvent.change(groceries, { target: { value: "150" } });
    fireEvent.blur(groceries);
    back();
    await choose(0);
    expect(field("Продукти")).toContain("150");
    expect(field("Транспорт")).toContain("30");
    expect(plain(document.body.textContent)).toContain("не менше за регулярні платежі категорії");
  });

  it("BUD-02@poc FR 3: a limit the person removed stays removed after another start is chosen", async () => {
    mount({ "GET /v1/budget/wizard": answer() });
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    next();
    await choose(1);
    expect(field("Транспорт")).toContain("20");
    const row = screen.getByRole("textbox", { name: "Ліміт: Транспорт" }).closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Ще дії: Транспорт" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Прибрати з бюджету" }));
    expect(field("Транспорт")).toBe("");
    back();
    await choose(0);
    expect(field("Транспорт")).toBe("");
  });

  it("BUD-02@poc FR 3: a category with average 0 shows no average, only its limit", async () => {
    mount({ "GET /v1/budget/wizard": answer() });
    await screen.findByRole("heading", { name: "Як створити бюджет?" });
    next();
    await choose(1);
    const row = screen.getByRole("textbox", { name: "Ліміт: Продукти" }).closest("tr")!;
    expect(row.querySelector("td.bud-num")!.textContent).toBe("—");
  });
});
