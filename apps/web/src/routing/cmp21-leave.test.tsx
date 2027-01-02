import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { colors } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, problem, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { forgetOrigins } from "./origin.ts";
import { resetNavigationSession } from "./session.ts";
import { methodStep } from "../planning/budget-wizard.testing.ts";

/**
 * CMP-21@ds FR 6 (UX guide 9.7, 20.1; owner 2026-12-30): entered data never disappears without a question — on the
 * five forms that lost it silently, on every way out. Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const CAT = "c0000000-0000-4000-8000-000000000001";
const GROUP = "c0000000-0000-4000-8000-000000000100";
const eur = (amount: string) => ({ amount, currency: "EUR" });
const ok = (body: unknown): Reply => ({ status: 200, body });

const ACCOUNT = {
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
  currencies: [
    {
      currency: "EUR",
      amount: eur("1.00"),
      equivalent: null,
      rateDate: null,
      approximate: false,
      restricted: false,
    },
  ],
  creditCard: null,
  loan: null,
};
const TREE = {
  groups: [
    {
      id: GROUP,
      systemKey: null,
      kind: "expense",
      name: "Щоденне",
      renamed: false,
      tone: "x",
      categories: [
        {
          id: CAT,
          groupId: GROUP,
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
const MONTH = {
  start: "period-start",
  firstPeriod: "2026-11",
  from: "2026-11-01",
  to: "2026-11-30",
  days: null,
  daysInPeriod: null,
};
const RECENT = { from: "2026-08", to: "2026-10" };
const WIZARD = {
  today: "2026-11-01",
  midPeriod: false,
  starts: [MONTH],
  fromSpending: {
    available: true,
    historyMonths: 7,
    base: RECENT,
    outdated: false,
    dataTo: "2026-10",
    periods: [RECENT],
    unavailable: null,
    incomePlan: eur("5600.00"),
    incomeIrregular: false,
    incomes: [],
    categories: [{ categoryId: CAT, average: eur("405.00"), limit: eur("410.00") }],
  },
};
const ALLOCATION = {
  period: "2026-11",
  incomePlan: eur("5600.00"),
  limits: eur("2860.00"),
  balance: {
    recurringOutsideLimits: eur("0.00"),
    unallocated: eur("2740.00"),
    debtMinimums: eur("0.00"),
    goalContributions: eur("0.00"),
    difference: eur("2740.00"),
    kind: "surplus",
    amount: eur("2740.00"),
  },
  choice: null,
  spendable: { period: "2026-11", amount: eur("2902.34"), missing: [] },
};
const PROFILE = {
  name: "Олена Коваленко",
  email: "olena@example.test",
  locale: "uk-UA",
  timeZone: "Europe/Kyiv",
};

const BUDGET = {
  budget: {
    id: "b0000000-0000-4000-8000-000000000001",
    currency: "EUR",
    firstPeriod: "2026-11",
    incomePlan: eur("5600.00"),
    limits: [],
    createdOn: "2026-11-01",
    proportional: null,
    version: 1,
  },
};
const HANDLERS: Record<string, Reply> = {
  "GET /v1/accounts": ok({ items: [ACCOUNT], nextCursor: null }),
  "GET /v1/merchants": ok({ items: [] }),
  "GET /v1/categories": ok(TREE),
  "GET /v1/profile": ok(PROFILE),
  "GET /v1/budget": ok({ budget: null }),
  "GET /v1/budget/wizard": ok(WIZARD),
  "GET /v1/budget/accounts": ok({
    accounts: [{ accountId: ACC, kind: "current", status: "active", included: true }],
  }),
  "GET /v1/goals": ok({ goals: [] }),
  "GET /v1/debts": ok({ debts: [] }),
  "GET /v1/recurring/payments": ok({ items: [] }),
  "GET /v1/duplicate-proposals": ok({ items: [], count: 0, more: false }),
  "GET /v1/transaction-review": ok({ count: 0 }),
};

const hash = () => window.location.hash;
const START = "#/money/accounts";

async function go(to: string) {
  if (hash() === to) return;
  const arrived = new Promise<void>((resolve) => {
    window.addEventListener("hashchange", () => resolve(), { once: true });
  });
  await act(async () => {
    window.location.hash = to;
    await arrived;
  });
}
/** A link or a typed address: the guard may hold it, so nothing is awaited here. */
const leaveTo = (to: string) =>
  act(async () => {
    window.location.hash = to;
  });
const back = () =>
  act(async () => {
    window.history.back();
  });
const at = (to: string) => waitFor(() => expect(hash()).toBe(to));

/** Opens the app on `START`, then moves to the form as a link does. */
async function open(form: string, over: Record<string, Reply> = {}) {
  await go(START);
  forgetOrigins();
  resetNavigationSession();
  const api = fakeApi({ ...HANDLERS, ...over });
  renderAt(START, api.client);
  await go(form);
  return api;
}

const question = () => screen.findByRole("alertdialog");
const noQuestion = () => expect(screen.queryByRole("alertdialog")).toBeNull();
const names = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("button")
    .map((b) => b.textContent);
const press = (dialog: HTMLElement, name: string) =>
  act(async () => void fireEvent.click(within(dialog).getByRole("button", { name })));
/** Would closing or reloading the tab ask the browser's own question? */
const tabAsks = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
const type = (field: HTMLElement, value: string) =>
  act(async () => {
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  });
const textbox = (name: RegExp) => screen.findByRole("textbox", { name });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const BOTH = ["Редагувати далі", "Не зберігати", "Зберегти"];
const TWO = ["Редагувати далі", "Не зберігати"];

describe("CMP-21@ds FR 6: the profile", () => {
  const FORM = "#/settings/profile";
  const name = () => textbox(/^Ім’я/) as Promise<HTMLInputElement>;

  it("CMP-21@ds AC10, AC26: a link is held on the form, names what is not saved and offers three actions; «Редагувати далі» keeps the input", async () => {
    await open(FORM);
    await type(await name(), "Олена");
    await leaveTo("#/money/transactions");
    const dialog = await question();
    expect(dialog.getAttribute("aria-labelledby")).toBeTruthy();
    expect(within(dialog).getByRole("heading", { name: "Зберегти зміни?" })).toBeTruthy();
    expect(dialog.textContent).toContain("Зміни профілю не збережено.");
    expect(names(dialog)).toEqual(BOTH);
    expect(hash()).toBe(FORM);
    await press(dialog, "Редагувати далі");
    noQuestion();
    expect((await name()).value).toBe("Олена");
  });

  it("CMP-21@ds AC27: «Не зберігати» goes where the person was heading, and «Назад» then returns to the form's place in history", async () => {
    await open(FORM);
    await type(await name(), "Олена");
    await leaveTo("#/money/transactions");
    await press(await question(), "Не зберігати");
    await at("#/money/transactions");
    await back();
    await at(FORM);
    expect((await name()).value).toBe(PROFILE.name);
    await back();
    await at(START);
  });

  it("CMP-21@ds AC27: the browser's «Назад» is held the same way; «Не зберігати» then goes back", async () => {
    await open(FORM);
    await type(await name(), "Олена");
    await back();
    const dialog = await question();
    await at(FORM);
    await press(dialog, "Редагувати далі");
    await back();
    await press(await question(), "Не зберігати");
    await at(START);
  });

  it("CMP-21@ds AC31: an empty required name gives «Вийти без збереження?» with two actions and no «Зберегти»", async () => {
    await open(FORM);
    await type(await name(), "");
    await leaveTo(START);
    const dialog = await question();
    expect(within(dialog).getByRole("heading", { name: "Вийти без збереження?" })).toBeTruthy();
    expect(names(dialog)).toEqual(TWO);
    expect(dialog.textContent).not.toContain("заповніть");
  });

  it("CMP-21@ds AC11: an untouched form and a value put back leave at once", async () => {
    await open(FORM);
    await name();
    await type(await name(), "Олена");
    await type(await name(), PROFILE.name);
    await leaveTo(START);
    await at(START);
    noQuestion();
  });

  it("CMP-21@ds AC28: closing the tab asks only while something is unsaved", async () => {
    await open(FORM);
    await name();
    expect(tabAsks()).toBe(false);
    await type(await name(), "Олена");
    expect(tabAsks()).toBe(true);
    await type(await name(), PROFILE.name);
    expect(tabAsks()).toBe(false);
  });

  it("CMP-21@ds AC29: «Зберегти» saves and goes on; a refused save keeps the person on the form with the reason", async () => {
    const api = await open(FORM, { "PATCH /v1/profile": problem(503, "MODULE_UNAVAILABLE") });
    await type(await name(), "Олена");
    await leaveTo(START);
    const dialog = await question();
    await press(dialog, "Зберегти");
    await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toContain("Помилка"));
    expect(hash()).toBe(FORM);
    expect(api.calls.some((c) => c.method !== "GET" && c.path === "/v1/profile")).toBe(true);
    await press(dialog, "Редагувати далі");
    expect((await name()).value).toBe("Олена");
  });

  it("CMP-21@ds AC30: the sign-in screens are never held", async () => {
    await open(FORM);
    await type(await name(), "Олена");
    await leaveTo("#/sign-in");
    await at("#/sign-in");
    noQuestion();
  });
});

describe("CMP-21@ds FR 6: «Нова транзакція»", () => {
  const amount = () => textbox(/Сума/);
  const form = () => screen.findByRole("dialog", { name: "Нова транзакція" });
  async function openForm(over: Record<string, Reply> = {}) {
    const api = await open("#/money/transactions/new", over);
    const dialog = await form();
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: /^Рахунок/ }).textContent).toContain("Поточний"),
    );
    return api;
  }

  it.each(["Закрити", "Скасувати"])(
    "CMP-21@ds AC26: «%s» with an amount typed asks and names the transaction; «Редагувати далі» keeps it",
    async (way) => {
      await openForm();
      await type(await amount(), "25");
      await press(await form(), way);
      const dialog = await question();
      expect(dialog.textContent).toContain("Транзакцію не збережено.");
      expect(names(dialog)).toEqual(BOTH);
      await press(dialog, "Редагувати далі");
      noQuestion();
      expect(((await amount()) as HTMLInputElement).value).toContain("25");
    },
  );

  it("CMP-21@ds AC26: Esc asks, Esc again returns to the form", async () => {
    await openForm();
    await type(await amount(), "25");
    fireEvent.keyDown(await form(), { key: "Escape" });
    const dialog = await question();
    fireEvent.keyDown(dialog, { key: "Escape" });
    noQuestion();
    expect(await form()).toBeTruthy();
  });

  it("CMP-21@ds AC31: with only a description there is nothing to save: two actions", async () => {
    await openForm();
    const first = await form();
    await type(await amount(), "1");
    await press(first, "Далі");
    await press(first, "Далі");
    await type(await textbox(/^Опис/), "кава");
    await press(first, "Назад");
    await press(first, "Назад");
    await type(await amount(), "");
    await press(await form(), "Закрити");
    const dialog = await question();
    expect(within(dialog).getByRole("heading", { name: "Вийти без збереження?" })).toBeTruthy();
    expect(names(dialog)).toEqual(TWO);
  });

  it("CMP-21@ds AC11: the untouched form closes at once, and so does one with the type chosen back", async () => {
    await openForm();
    const dialog = await form();
    await act(async () => within(dialog).getByRole("radio", { name: "Дохід" }).click());
    await act(async () => within(dialog).getByRole("radio", { name: "Витрата" }).click());
    expect(tabAsks()).toBe(false);
    await press(dialog, "Закрити");
    noQuestion();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("CMP-21@ds AC27: «Не зберігати» on a held «Назад» leaves the form's address and closes it", async () => {
    await openForm();
    await type(await amount(), "25");
    await back();
    await press(await question(), "Не зберігати");
    await at(START);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("CMP-21@ds AC27: a link held over the form of the header opens the destination after «Не зберігати», the form closed", async () => {
    await open(START);
    act(() => screen.getByRole("button", { name: "Додати" }).click());
    act(() => screen.getByRole("menuitem", { name: "Транзакція" }).click());
    await form();
    await type(await amount(), "25");
    await leaveTo("#/planning/goals");
    await press(await question(), "Не зберігати");
    await at("#/planning/goals");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("CMP-21@ds AC28, AC29: a failed save from the question shows the reason and keeps the input; the tab asks meanwhile", async () => {
    await openForm({ "POST /v1/transactions": problem(503, "MODULE_UNAVAILABLE") });
    await type(await amount(), "25");
    expect(tabAsks()).toBe(true);
    await press(await form(), "Закрити");
    const dialog = await question();
    await press(dialog, "Зберегти");
    await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toContain("Помилка"));
    await press(dialog, "Не зберігати");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(tabAsks()).toBe(false);
  });
});

describe("CMP-21@ds FR 6: the budget wizard", () => {
  const FORM = "#/planning/budget/new";
  const next = () => act(async () => void fireEvent.click(screen.getByRole("button", { name: /Далі/ })));
  const ready = methodStep;

  it("CMP-21@ds AC11: opened and only walked through, it closes by the cross without a question", async () => {
    await open(FORM);
    await ready();
    await next();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Закрити" })));
    await at(START);
    noQuestion();
  });

  it("CMP-21@ds AC27: opened by its address, the cross has no origin and the fallback is asked about too", async () => {
    await go(FORM);
    forgetOrigins();
    resetNavigationSession();
    renderAt(FORM, fakeApi(HANDLERS).client);
    await ready();
    await act(async () => screen.getAllByRole("radio")[1]!.click());
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Скасувати" })));
    const dialog = await question();
    expect(hash()).toBe(FORM);
    await press(dialog, "Не зберігати");
    await waitFor(() => expect(hash()).not.toBe(FORM));
  });

  it("CMP-21@ds AC26, AC31: another method chosen — the cross asks «Вийти без збереження?» and names the budget", async () => {
    await open(FORM);
    await ready();
    await act(async () => screen.getAllByRole("radio")[1]!.click());
    expect(tabAsks()).toBe(true);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Закрити" })));
    const dialog = await question();
    expect(dialog.textContent).toContain("Бюджет не збережено.");
    expect(names(dialog)).toEqual(TWO);
    await press(dialog, "Не зберігати");
    await at(START);
    expect(tabAsks()).toBe(false);
  });

  it("CMP-21@ds AC29: on the last step with limits changed, «Зберегти» creates the budget and leaves", async () => {
    const api = await open(FORM, {
      "POST /v1/budget": { status: 201, body: { id: "b1" } },
      "POST /v1/budget/allocation": ok(ALLOCATION),
    });
    await ready();
    await next();
    await next();
    await type(await textbox(/Продукти/), "500");
    await next();
    await screen.findByRole("heading", { name: "Розподіл профіциту" });
    const create = screen.getByRole("button", { name: "Створити бюджет" });
    await waitFor(() => expect(create.getAttribute("aria-disabled")).not.toBe("true"));
    await leaveTo(START);
    const dialog = await question();
    expect(names(dialog)).toEqual(BOTH);
    await press(dialog, "Зберегти");
    await waitFor(() => expect(hash()).not.toBe(FORM));
    expect(api.calls.filter((c) => c.method === "POST" && c.path === "/v1/budget")).toHaveLength(1);
    noQuestion();
  });
});

describe("CMP-21@ds FR 6: «Новий регулярний платіж»", () => {
  const FORM = "#/planning/recurring/new";

  it("CMP-21@ds AC26, AC27, AC31: a name alone — two actions; «Не зберігати» goes where the link led", async () => {
    await open(FORM);
    await type(await textbox(/^Назва/), "Воля");
    await leaveTo(START);
    const dialog = await question();
    expect(dialog.textContent).toContain("Регулярний платіж не збережено.");
    expect(names(dialog)).toEqual(TWO);
    await press(dialog, "Не зберігати");
    await at(START);
  });

  it("CMP-21@ds AC29: name and amount — «Зберегти» creates the payment and goes on", async () => {
    const api = await open(FORM, { "POST /v1/recurring/payments": { status: 201, body: { id: "p1" } } });
    await type(await textbox(/^Назва/), "Воля");
    await type(await textbox(/^Сума/), "14");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Скасувати" })));
    const dialog = await question();
    expect(names(dialog)).toEqual(BOTH);
    await press(dialog, "Зберегти");
    await waitFor(() => expect(hash()).not.toBe(FORM));
    expect(api.calls.filter((c) => c.method === "POST" && c.path === "/v1/recurring/payments")).toHaveLength(
      1,
    );
    noQuestion();
  });

  it("CMP-21@ds AC11: a name typed and cleared leaves at once", async () => {
    await open(FORM);
    await type(await textbox(/^Назва/), "Воля");
    await type(await textbox(/^Назва/), "");
    await leaveTo(START);
    await at(START);
    noQuestion();
  });
});

describe("CMP-21@ds FR 6: «Налаштування бюджету»", () => {
  const FORM = "#/planning/budget/settings/accounts";
  const toggle = () => screen.findByRole("switch", { name: "У бюджеті: Поточний" });
  const over = { "GET /v1/budget": ok(BUDGET) };

  it("CMP-21@ds AC26, AC27: a switch changed — leaving asks and names the settings; the other tab does not ask", async () => {
    await open(FORM, over);
    await act(async () => void fireEvent.click(await toggle()));
    await act(async () => void fireEvent.click(screen.getByRole("tab", { name: "Загальне" })));
    await at("#/planning/budget/settings/general");
    noQuestion();
    await leaveTo(START);
    const dialog = await question();
    expect(dialog.textContent).toContain("Налаштування бюджету не збережено.");
    expect(names(dialog)).toEqual(BOTH);
    await press(dialog, "Не зберігати");
    await at(START);
  });

  it("CMP-21@ds AC29: a refused save from the question keeps the person on the page with the draft", async () => {
    await open(FORM, { ...over, [`PUT /v1/budget/accounts/${ACC}`]: problem(403, "FORBIDDEN") });
    await act(async () => void fireEvent.click(await toggle()));
    await leaveTo(START);
    const dialog = await question();
    await press(dialog, "Зберегти");
    await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toContain("Помилка"));
    expect(hash()).toBe(FORM);
    await press(dialog, "Редагувати далі");
    expect(((await toggle()) as HTMLInputElement).checked).toBe(false);
  });

  it("CMP-21@ds AC11: a switch put back leaves at once", async () => {
    await open(FORM, over);
    await act(async () => void fireEvent.click(await toggle()));
    await act(async () => void fireEvent.click(await toggle()));
    expect(tabAsks()).toBe(false);
    await leaveTo(START);
    await at(START);
    noQuestion();
  });
});
