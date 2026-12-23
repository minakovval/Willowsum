import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import { fakeApi, problem, renderAt, resetAuthState } from "../auth/testing.tsx";

/**
 * BUD-02@PoC FR 26, AC24–AC29 (part 2, web): the «…» menu of a group on «Бюджет» — «Перейменувати групу» and «Змінити
 * порядок». The server part is #1896 (`PATCH /v1/category-groups/{id}`, `PUT /v1/category-groups/order`). Today is
 * 2026-11-18. The names and amounts are synthetic. AC31 [family] (a role without rights) is not in PoC: the web
 * knows no role yet, the server answers 403.
 */
const PAGE = "#/planning/budget";
const money = (amount: string) => ({ amount, currency: "EUR" });
const G = {
  food: "9a000000-0000-4000-8000-000000000001",
  transport: "9a000000-0000-4000-8000-000000000002",
  fun: "9a000000-0000-4000-8000-000000000003",
};
const NAMES: Record<string, string> = {
  [G.food]: "Харчування",
  [G.transport]: "Транспорт",
  [G.fun]: "Дозвілля",
};
const CAT: Record<string, string> = {
  [G.food]: "c0000000-0000-4000-8000-000000000001",
  [G.transport]: "c0000000-0000-4000-8000-000000000002",
  [G.fun]: "c0000000-0000-4000-8000-000000000003",
};
const OUT_CAT = "c0000000-0000-4000-8000-000000000009";

const BUDGET = {
  budget: {
    id: "b0000000-0000-4000-8000-000000000001",
    createdOn: "2026-09-03",
    currency: "EUR",
    firstPeriod: "2026-09",
    incomePlan: money("1000.00"),
    limits: [],
    proportional: null,
    version: 1,
  },
};

function mount(
  over: Record<
    string,
    (call: { body?: unknown }) => ReturnType<typeof problem> | { status: number; body: unknown }
  > = {},
) {
  const state = { order: [G.food, G.transport, G.fun], names: { ...NAMES } };
  const tree = () => ({
    groups: state.order.map((id) => ({
      id,
      systemKey: null,
      kind: "expense",
      name: state.names[id]!,
      renamed: false,
      tone: "neutral",
      categories: [
        {
          id: CAT[id]!,
          groupId: id,
          systemKey: null,
          kind: "expense",
          name: `Категорія ${NAMES[id]}`,
          renamed: false,
          icon: "shopping",
          color: colors["chart-cat-1"].light,
          iconTone: "white",
          essential: false,
          hidden: false,
          deletable: true,
        },
      ],
    })),
  });
  const period = () => ({
    period: "2026-11",
    mode: "current",
    currency: "EUR",
    approximate: { nearestRateCount: 0, unavailableCount: 0 },
    groups: state.order.map((g) => ({
      groupId: g,
      categories: [
        {
          categoryId: CAT[g]!,
          groupId: g,
          limit: money("100.00"),
          mandatory: false,
          spent: money("10.00"),
          remaining: money("90.00"),
        },
      ],
    })),
    incomeActual: money("0.00"),
    incomeCategories: [],
    incomePlan: money("1000.00"),
    outsidePlan: { categories: [{ categoryId: OUT_CAT, spent: money("5.00") }], total: money("5.00") },
    plannedSavings: money("0.00"),
    proportional: null,
    totals: { limits: money("300.00"), spent: money("30.00"), remaining: money("270.00") },
  });
  const f = fakeApi({
    "GET /v1/budget": { status: 200, body: BUDGET },
    "GET /v1/categories": () => ({ status: 200, body: tree() }),
    "GET /v1/budget/periods/2026-11": () => ({ status: 200, body: period() }),
    ...over,
  });
  return { ...f, state };
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-18T10:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const open = async (m: ReturnType<typeof mount>) => {
  renderAt(PAGE, m.client);
  await screen.findByRole("table");
};
const groupNames = () =>
  [...document.querySelectorAll<HTMLElement>(".bud-table tbody[data-group] tr.bud-group th")].map((h) =>
    (h.textContent ?? "").trim(),
  );
const menuOf = (group: string) => {
  fireEvent.click(screen.getByRole("button", { name: `Ще дії: ${group}` }));
  return screen.getByRole("menu");
};
const items = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((i) => i.textContent);
const renameDialog = async (group: string, to: string) => {
  fireEvent.click(within(menuOf(group)).getByRole("menuitem", { name: "Перейменувати групу" }));
  const dialog = await screen.findByRole("dialog", { name: `Перейменувати «${group}»` });
  fireEvent.change(within(dialog).getByRole("textbox", { name: /Назва/ }), { target: { value: to } });
  return dialog;
};

describe("BUD-02@PoC FR 26: the menu of a group", () => {
  it("BUD-02@PoC FR 26: the menu «…» of a group has «Додати категорію», «Перейменувати групу» and «Змінити порядок»", async () => {
    await open(mount());
    expect(items(menuOf("Харчування"))).toEqual([
      "Додати категорію",
      "Перейменувати групу",
      "Змінити порядок",
    ]);
  });

  it("BUD-02@PoC AC24: «Перейменувати групу» saves «Їжа»; the group is «Їжа» on the screen and its category is unchanged", async () => {
    const m = mount({
      [`PATCH /v1/category-groups/${G.food}`]: (call) => {
        m.state.names[G.food] = (call.body as { name: string }).name;
        return { status: 200, body: {} };
      },
    });
    await open(m);
    const dialog = await renameDialog("Харчування", "Їжа");
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(groupNames()).toContain("Їжа"));
    expect(groupNames()).toEqual(["Їжа", "Транспорт", "Дозвілля", expect.stringContaining("Поза планом")]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Категорія Харчування")).toBeTruthy();
    expect(m.calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([{ name: "Їжа" }]);
  });

  it("BUD-02@PoC AC25: a taken name — «Така назва вже існує» next to the field, the dialog stays open, the name is not changed", async () => {
    const m = mount({ [`PATCH /v1/category-groups/${G.food}`]: () => problem(409, "CATEGORY_NAME_TAKEN") });
    await open(m);
    const dialog = await renameDialog("Харчування", "Транспорт");
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    const field = within(dialog).getByRole("textbox", { name: /Назва/ });
    await waitFor(() => expect(field.getAttribute("aria-invalid")).toBe("true"));
    expect(within(dialog).getByText(/Така назва вже існує/)).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Перейменувати «Харчування»" })).toBeTruthy();
    expect(groupNames()[0]).toBe("Харчування");
  });

  it("BUD-02@PoC AC25: any other failure of the rename shows the general error in the dialog, which stays open", async () => {
    const m = mount({ [`PATCH /v1/category-groups/${G.food}`]: () => problem(500, "INTERNAL") });
    await open(m);
    const dialog = await renameDialog("Харчування", "Їжа");
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    expect(await within(dialog).findByText(/Не вдалося/)).toBeTruthy();
    expect(groupNames()[0]).toBe("Харчування");
  });

  it.each([
    ["an empty name", ""],
    ["only spaces", "   "],
  ])(
    "BUD-02@PoC AC26: %s — an error next to the field, nothing is sent, the name is not changed",
    async (_, value) => {
      const m = mount();
      await open(m);
      const dialog = await renameDialog("Харчування", value);
      const field = within(dialog).getByRole("textbox", { name: /Назва/ });
      fireEvent.blur(field);
      await waitFor(() => expect(field.getAttribute("aria-invalid")).toBe("true"));
      fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
      expect(m.calls.filter((c) => c.method === "PATCH")).toEqual([]);
      expect(groupNames()[0]).toBe("Харчування");
    },
  );
});

describe("BUD-02@PoC FR 26: «Змінити порядок»", () => {
  const reorder = async () => {
    fireEvent.click(within(menuOf("Транспорт")).getByRole("menuitem", { name: "Змінити порядок" }));
    return screen.findByRole("dialog", { name: "Порядок груп" });
  };
  const listed = (dialog: HTMLElement) =>
    within(dialog)
      .getAllByRole("listitem")
      .map((li) => li.querySelector("span")?.textContent);

  it("BUD-02@PoC AC27: «Дозвілля» moved to the first place with «Вгору» — the order on the screen is «Дозвілля», «Харчування», «Транспорт», «Поза планом»", async () => {
    const m = mount({
      "PUT /v1/category-groups/order": (call) => {
        m.state.order = (call.body as { groupIds: string[] }).groupIds.filter((id) => id !== "outside-plan");
        return { status: 200, body: {} };
      },
    });
    await open(m);
    const dialog = await reorder();
    expect(listed(dialog)).toEqual(["Харчування", "Транспорт", "Дозвілля", "Поза планом"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Вгору: Дозвілля" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Вгору: Дозвілля" }));
    expect(listed(dialog)).toEqual(["Дозвілля", "Харчування", "Транспорт", "Поза планом"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(groupNames()[0]).toBe("Дозвілля"));
    expect(groupNames()).toEqual([
      "Дозвілля",
      "Харчування",
      "Транспорт",
      expect.stringContaining("Поза планом"),
    ]);
    expect(m.calls.find((c) => c.method === "PUT")!.body).toEqual({
      groupIds: [G.fun, G.food, G.transport, "outside-plan"],
    });
    // After the page is read again the order is the same.
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("BUD-02@PoC AC27: «Вниз» moves a group down; the first has no «Вгору» action and the last no «Вниз»", async () => {
    const m = mount();
    await open(m);
    const dialog = await reorder();
    fireEvent.click(within(dialog).getByRole("button", { name: "Вгору: Харчування" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Вниз: Дозвілля" }));
    expect(listed(dialog)).toEqual(["Харчування", "Транспорт", "Дозвілля", "Поза планом"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Вниз: Харчування" }));
    expect(listed(dialog)).toEqual(["Транспорт", "Харчування", "Дозвілля", "Поза планом"]);
  });

  it("BUD-02@PoC AC28: «Поза планом» is last in the dialog and has no «Вгору» or «Вниз»: nothing can be put after it", async () => {
    const m = mount();
    await open(m);
    const dialog = await reorder();
    const last = within(dialog).getAllByRole("listitem").at(-1)!;
    expect(last.textContent).toBe("Поза планом");
    expect(within(last).queryAllByRole("button")).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Вниз: Дозвілля" }));
    expect(listed(dialog)).toEqual(["Харчування", "Транспорт", "Дозвілля", "Поза планом"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(m.calls.filter((c) => c.method === "PUT")).toEqual([]);
    expect(groupNames()).toEqual([
      "Харчування",
      "Транспорт",
      "Дозвілля",
      expect.stringContaining("Поза планом"),
    ]);
  });

  it("BUD-02@PoC AC27: a failed save shows the error in the dialog, which stays open; the order on the screen is not changed", async () => {
    const m = mount({ "PUT /v1/category-groups/order": () => problem(500, "INTERNAL") });
    await open(m);
    const dialog = await reorder();
    fireEvent.click(within(dialog).getByRole("button", { name: "Вгору: Дозвілля" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    expect(await within(dialog).findByText(/Не вдалося/)).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Порядок груп" })).toBeTruthy();
    expect(groupNames()[0]).toBe("Харчування");
  });
});

describe("BUD-02@PoC AC29: «Поза планом»", () => {
  it("BUD-02@PoC AC29: the heading of «Поза планом» has no «…» menu, so no «Перейменувати групу» and no «Змінити порядок»", async () => {
    await open(mount());
    const outside = document.querySelector<HTMLElement>("tbody[data-group='outside']")!;
    expect(outside).toBeTruthy();
    expect(within(outside.querySelector("tr.bud-group")!).queryAllByRole("button")).toEqual([]);
    expect(screen.queryByRole("button", { name: /Ще дії: Поза планом/ })).toBeNull();
    // The direct request is refused by the server (GROUP_OUTSIDE_PLAN_FIXED, 409): apps/api `BUD-02@PoC AC29`.
  });
});

/** AC24 «…і на кроці лімітів майстра»; Escape and the focus of the new dialogs (reviewer, #1931). */
const W1 = "9a000000-0000-4000-8000-000000000001";
const W2 = "9a000000-0000-4000-8000-000000000002";
const WC1 = "c0000000-0000-4000-8000-000000000001";
const WC2 = "c0000000-0000-4000-8000-000000000002";

function mountWizard() {
  const state = { names: { [W1]: "Харчування", [W2]: "Транспорт" } as Record<string, string> };
  const cat = (id: string, groupId: string, name: string) => ({
    id,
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
  const tree = () => ({
    groups: [
      {
        id: W1,
        systemKey: null,
        kind: "expense",
        name: state.names[W1],
        renamed: false,
        tone: "x",
        categories: [cat(WC1, W1, "Продукти")],
      },
      {
        id: W2,
        systemKey: null,
        kind: "expense",
        name: state.names[W2],
        renamed: false,
        tone: "x",
        categories: [cat(WC2, W2, "Пальне")],
      },
    ],
  });
  const f = fakeApi({
    "GET /v1/budget": { status: 200, body: { budget: null } },
    "GET /v1/budget/wizard": {
      status: 200,
      body: {
        today: "2026-11-01",
        midPeriod: false,
        starts: [
          {
            start: "period-start",
            firstPeriod: "2026-11",
            from: "2026-11-01",
            to: "2026-11-30",
            days: null,
            daysInPeriod: null,
          },
        ],
        fromSpending: {
          available: false,
          historyMonths: 0,
          base: { from: "2026-08", to: "2026-10" },
          outdated: false,
          dataTo: "2026-10",
          periods: [{ from: "2026-08", to: "2026-10" }],
          unavailable: null,
          incomePlan: money("0.00"),
          incomeIrregular: false,
          categories: [],
          incomes: [],
        },
      },
    },
    "GET /v1/categories": () => ({ status: 200, body: tree() }),
    "GET /v1/space": { status: 200, body: { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR" } },
    "POST /v1/budget/allocation": {
      status: 200,
      body: {
        period: "2026-11",
        incomePlan: money("0.00"),
        limits: money("0.00"),
        balance: {
          recurringOutsideLimits: money("0.00"),
          unallocated: money("0.00"),
          debtMinimums: money("0.00"),
          difference: money("0.00"),
          kind: "surplus",
          amount: money("0.00"),
        },
        choice: null,
        spendable: { period: "2026-11", amount: money("0.00"), missing: [] },
      },
    },
    "GET /v1/goals": { status: 200, body: { goals: [] } },
    "GET /v1/debts": { status: 200, body: { debts: [] } },
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    "GET /v1/me/features": { status: 200, body: { features: ["budget.period", "budget.plan"] } },
    [`PATCH /v1/category-groups/${W1}`]: (call) => {
      state.names[W1] = (call.body as { name: string }).name;
      return { status: 200, body: {} };
    },
  });
  return { ...f, state };
}

const toWizardLimits = async (m: ReturnType<typeof mountWizard>) => {
  renderAt("#/planning/budget/new", m.client);
  await screen.findByRole("heading", { name: "Як створити бюджет?" });
  fireEvent.click(screen.getByRole("button", { name: /Далі/ }));
  await screen.findByRole("heading", { name: "Період бюджету" });
  fireEvent.click(screen.getByRole("button", { name: /Далі/ }));
  await screen.findByRole("heading", { name: "Ліміти категорій" });
};

describe("BUD-02@PoC FR 26: the limits step of the wizard", () => {
  it("BUD-02@PoC AC24: the limits step of the wizard — «Перейменувати групу» renames «Харчування» to «Їжа», its category stays", async () => {
    const m = mountWizard();
    await toWizardLimits(m);
    fireEvent.click(screen.getByRole("button", { name: "Ще дії: Харчування" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Перейменувати групу" }));
    const dialog = await screen.findByRole("dialog", { name: "Перейменувати «Харчування»" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Назва/ }), { target: { value: "Їжа" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await screen.findByRole("button", { name: "Ще дії: Їжа" });
    expect(screen.queryByRole("button", { name: "Ще дії: Харчування" })).toBeNull();
    expect(screen.getByRole("rowheader", { name: (n) => n.startsWith("Продукти") })).toBeTruthy();
    expect(m.calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([{ name: "Їжа" }]);
  });

  it.each([
    ["Змінити порядок", "Порядок груп"],
    ["Перейменувати групу", "Перейменувати «Транспорт»"],
  ])("BUD-02@PoC FR 26: «%s» closed with Escape returns focus to the group's «…»", async (item, title) => {
    const m = mountWizard();
    await toWizardLimits(m);
    const more = screen.getByRole("button", { name: "Ще дії: Транспорт" });
    more.focus();
    fireEvent.click(more);
    fireEvent.click(screen.getByRole("menuitem", { name: item }));
    const dialog = await screen.findByRole("dialog", { name: title });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(more));
  });
});
