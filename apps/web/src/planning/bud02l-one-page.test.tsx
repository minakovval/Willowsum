import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import { vi } from "vitest";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, plain, problem, resetAuthState, type Reply } from "../auth/testing.tsx";
import { BudgetWizardPage } from "./budget/WizardPage.tsx";

/**
 * BUD-02@PoC FR 2 (owner, 2027-01-01): with three full months of spending «Створити бюджет» opens the ready budget on
 * one page. The figures are synthetic and the server's: the screen computes none of them.
 */
const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const eur = (amount: string) => ({ amount, currency: "EUR" });
const category = (n: number, groupId: string, name: string, essential: boolean | null = null) => ({
  id: id(n),
  groupId,
  systemKey: null,
  kind: "expense",
  name,
  renamed: false,
  icon: "tag",
  color: colors["chart-cat-1"].light,
  iconTone: "white",
  essential,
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
const tree = (essential: boolean | null = true) => ({
  groups: [
    group(100, "expense", "Щоденне", [
      category(1, id(100), "Продукти", essential),
      category(2, id(100), "Транспорт"),
      category(4, id(100), "Подарунки"),
    ]),
    group(101, "income", "Дохід", [{ ...category(3, id(101), "Зарплата"), kind: "income" }]),
  ],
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
const wizard = (over: { available?: boolean; outdated?: boolean } = {}) => {
  const available = over.available !== false;
  return {
    today: "2026-11-18",
    midPeriod: true,
    starts: [
      START,
      { ...START, start: "next-period", firstPeriod: "2026-12", from: "2026-12-01", to: "2026-12-31" },
      { ...START, start: "proportional", from: "2026-11-18", days: 13, daysInPeriod: 30 },
    ],
    fromSpending: {
      available,
      historyMonths: available ? 7 : 2,
      base: available ? RECENT : null,
      outdated: over.outdated === true,
      dataTo: over.outdated ? "2026-12" : "2026-10",
      periods: available ? [RECENT] : [],
      unavailable: available ? null : { reason: "too-few-months", count: 2 },
      incomePlan: available ? eur("3000.00") : null,
      incomeIrregular: false,
      incomes: available
        ? [{ categoryId: id(3), average: eur("2990.00"), plan: eur("3000.00"), irregular: false }]
        : [],
      categories: available
        ? [
            { categoryId: id(1), average: eur("405.00"), limit: eur("410.00") },
            { categoryId: id(2), average: eur("158.20"), limit: eur("160.00") },
          ]
        : [],
    },
  };
};
type Kind = "surplus" | "deficit" | "balanced";
const answer = (
  over: { kind?: Kind; amount?: string; recurring?: string; debts?: string; goals?: string } = {},
) => ({
  period: "2026-11",
  incomePlan: eur("3000.00"),
  limits: eur("570.00"),
  balance: {
    recurringOutsideLimits: eur(over.recurring ?? "0.00"),
    unallocated: eur("2430.00"),
    debtMinimums: eur(over.debts ?? "0.00"),
    goalContributions: eur(over.goals ?? "0.00"),
    difference: eur(over.amount ?? "2430.00"),
    kind: over.kind ?? "surplus",
    amount: eur(over.amount ?? "2430.00"),
  },
  choice: null,
  spendable: { period: "2026-11", amount: eur("1902.00"), missing: [] },
});

function mount(over: Parameters<typeof fakeApi>[0] = {}, locale?: "en") {
  const api = fakeApi({
    "GET /v1/budget": { status: 200, body: { budget: null } },
    "GET /v1/budget/wizard": { status: 200, body: wizard() },
    "GET /v1/categories": { status: 200, body: tree() },
    "GET /v1/space": { status: 200, body: { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR" } },
    "POST /v1/budget": { status: 201, body: { id: "b1" } },
    "POST /v1/budget/allocation": { status: 200, body: answer() },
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
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const PAGE = "Ось ваш бюджет на листопад";
const METHOD = "Як створити бюджет?";
const page = () => screen.findByRole("heading", { level: 2, name: PAGE });
const text = () => plain(document.body.textContent);
const summary = () => screen.getByRole("region", { name: "Підсумок бюджету" });
const sum = () => plain(summary().textContent);
const terms = () => [...summary().querySelectorAll("dt")].map((d) => plain(d.textContent));
const startButton = () => screen.getByRole("button", { name: "Почати з цим бюджетом" });
const ready = async () => {
  await page();
  await waitFor(() => expect(startButton().getAttribute("aria-disabled")).not.toBe("true"));
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const field = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;
const type = (name: string, value: string) => {
  fireEvent.focus(field(name));
  fireEvent.change(field(name), { target: { value } });
  fireEvent.blur(field(name));
};
const card = (title: string) =>
  screen.queryByRole("heading", { name: title })?.closest<HTMLElement>(".ws-card");
const names = (title: string) =>
  [...(card(title)?.querySelectorAll("tr[data-category] .bud-name") ?? [])].map((n) => n.textContent);
type Body = {
  firstPeriod: string;
  proportional: boolean;
  incomePlans: { categoryId: string; amount: { amount: string } }[];
  limits: { categoryId: string; amount: { amount: string } }[];
};
const posts = (api: ReturnType<typeof mount>) =>
  api.calls.filter((c) => c.method === "POST" && c.path === "/v1/budget").map((c) => c.body as Body);
const lastAllocation = (api: ReturnType<typeof mount>) =>
  api.calls.filter((c) => c.path === "/v1/budget/allocation").at(-1)?.body as Body;
const tabAsks = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
const dash = (a: string) => ({ categoryId: a });

describe("BUD-02@PoC FR 2: the ready budget on one page", () => {
  it("BUD-02@PoC AC36: with three full months «Створити бюджет» opens the ready budget: limits, income and «Не розподілено», no step «Спосіб»", async () => {
    mount();
    await ready();
    expect(screen.queryByRole("heading", { name: METHOD })).toBeNull();
    expect(text()).toContain("за серпень–жовтень");
    expect(text()).toContain("Суми можна змінити тут же.");
    expect(field("План доходу: Зарплата").value).toContain("3");
    expect(field("Ліміт: Продукти").value).toBe("410,00");
    expect(terms()).toEqual(["Дохід на місяць", "Ліміти категорій", "Не розподілено"]);
    expect(sum()).toContain("2 430 €");
    expect(sum()).toContain("Можна витратити в листопаді");
    expect(startButton()).toBeTruthy();
    expect(screen.getByRole("button", { name: "Скласти бюджет інакше" })).toBeTruthy();
  });

  it("BUD-02@PoC FR 2: «Без чого не обійтись» holds the essential categories, «Решта» the others with a limit; each row names its average", async () => {
    mount();
    await ready();
    expect(names("Без чого не обійтись")).toEqual(["Продукти"]);
    expect(names("Решта")).toEqual(["Транспорт"]);
    expect(plain(card("Без чого не обійтись")!.textContent)).toContain("у середньому 405 € на місяць");
    expect(plain(card("Дохід")!.textContent)).toContain("у середньому 2 990 € на місяць");
    expect(screen.queryByRole("textbox", { name: "Ліміт: Подарунки" })).toBeNull();
    expect(screen.getByRole("button", { name: "Ще дії: Продукти" })).toBeTruthy();
  });

  it("BUD-02@PoC FR 2: an empty card is not shown", async () => {
    mount({ "GET /v1/categories": { status: 200, body: tree(null) } });
    await ready();
    expect(card("Без чого не обійтись")).toBeUndefined();
    expect(names("Решта")).toEqual(["Продукти", "Транспорт"]);
  });

  it("BUD-02@PoC AC37: a changed amount stays on the page and goes to the calculation; an erased row stays until «Прибрати з бюджету»", async () => {
    const api = mount();
    await ready();
    type("Ліміт: Транспорт", "200");
    await waitFor(() =>
      expect(lastAllocation(api).limits).toContainEqual({ ...dash(id(2)), amount: eur("200.00") }),
    );
    type("Ліміт: Транспорт", "");
    expect(names("Решта")).toEqual(["Транспорт"]);
    click("Ще дії: Транспорт");
    fireEvent.click(screen.getByRole("menuitem", { name: "Прибрати з бюджету" }));
    expect(names("Решта")).toEqual([]);
    await waitFor(() => expect(lastAllocation(api).limits.map((l) => l.categoryId)).toEqual([id(1)]));
  });

  it("BUD-02@PoC AC37: «Не розподілено» follows a changed limit and a changed income", async () => {
    // A fake server: the answer depends on the amounts sent.
    const api: ReturnType<typeof mount> = mount({
      "POST /v1/budget/allocation": () => {
        const body = lastAllocation(api);
        const of = (rows: Body["limits"] | undefined) =>
          rows?.find((r) => r.categoryId === id(3) || r.categoryId === id(2))?.amount.amount;
        const amount =
          of(body.incomePlans) === "3500.00"
            ? "2900.00"
            : of(body.limits) === "200.00"
              ? "2390.00"
              : "2430.00";
        return { status: 200, body: answer({ amount }) } satisfies Reply;
      },
    });
    await ready();
    const result = () => plain(summary().querySelector(".bud-ready-result dd")?.textContent);
    expect(result()).toBe("2 430 €");
    type("Ліміт: Транспорт", "200");
    await waitFor(() => expect(result()).toBe("2 390 €"));
    type("План доходу: Зарплата", "3500");
    await waitFor(() => expect(result()).toBe("2 900 €"));
  });

  it("BUD-02@PoC FR 2: «Додати категорію» offers the categories without a limit and «Нова категорія…»; the chosen one gets a row with the focus", async () => {
    mount();
    await ready();
    click("Додати категорію");
    const select = screen.getByRole("combobox", { name: "Категорія" }) as HTMLSelectElement;
    await waitFor(() => expect(document.activeElement).toBe(select));
    expect(
      [...select.options]
        .map((o) => o.textContent)
        .filter(Boolean)
        .slice(-2),
    ).toEqual(["Подарунки", "Нова категорія…"]);
    fireEvent.change(select, { target: { value: id(4) } });
    expect(names("Решта")).toEqual(["Транспорт", "Подарунки"]);
    await waitFor(() => expect(document.activeElement).toBe(field("Ліміт: Подарунки")));
  });

  it("BUD-02@PoC FR 2: «Нова категорія…» opens the dialog of a new category", async () => {
    mount();
    await ready();
    click("Додати категорію");
    fireEvent.change(screen.getByRole("combobox", { name: "Категорія" }), { target: { value: "__new" } });
    expect(await screen.findByRole("dialog", { name: "Нова категорія" })).toBeTruthy();
  });

  it("BUD-02@PoC FR 2: the summary shows the server's terms that are not zero and «Бракує»; a deficit does not block (FR 15)", async () => {
    const api = mount({
      "POST /v1/budget/allocation": {
        status: 200,
        body: answer({
          kind: "deficit",
          amount: "120.50",
          recurring: "40.00",
          debts: "30.00",
          goals: "0.00",
        }),
      },
    });
    await ready();
    expect(terms()).toEqual([
      "Дохід на місяць",
      "Ліміти категорій",
      "Регулярні платежі поза лімітами",
      "Мінімальні платежі за боргами",
      "Бракує",
    ]);
    expect(sum()).toContain("120,50 €");
    click("Почати з цим бюджетом");
    await waitFor(() => expect(posts(api)).toHaveLength(1));
  });

  it("BUD-02@PoC FR 2: «Внески в цілі» is a term of the summary when the server takes them", async () => {
    mount({ "POST /v1/budget/allocation": { status: 200, body: answer({ goals: "100.00" }) } });
    await ready();
    expect(terms()).toContain("Внески в цілі");
  });

  it("BUD-02@PoC FR 2: while the summary is calculated or has failed no old figure stays, and «Спробувати ще» asks again", async () => {
    let fail = false;
    mount({
      "POST /v1/budget/allocation": () =>
        fail ? problem(500, "INTERNAL") : ({ status: 200, body: answer() } satisfies Reply),
    });
    await ready();
    fail = true;
    type("Ліміт: Продукти", "500");
    expect(sum()).not.toContain("2 430");
    await screen.findByText("Не вдалося порахувати підсумок.");
    expect(sum()).not.toContain("2 430");
    expect(startButton().getAttribute("aria-disabled")).toBe("true");
    fail = false;
    click("Спробувати ще");
    await waitFor(() => expect(sum()).toContain("2 430"));
  });

  it("BUD-02@PoC FR 2: the ready budget starts with the current month whole and the page says so", async () => {
    const api = mount();
    await ready();
    expect(text()).toContain("Діє з 1 листопада");
    expect(lastAllocation(api)).toMatchObject({ firstPeriod: "2026-11", proportional: false });
  });

  it("BUD-02@PoC AC38: the budget is created only by «Почати з цим бюджетом», with the amounts of the page", async () => {
    const api = mount();
    await ready();
    type("Ліміт: Транспорт", "170");
    expect(posts(api)).toHaveLength(0);
    await ready();
    click("Почати з цим бюджетом");
    await waitFor(() => expect(posts(api)).toHaveLength(1));
    expect(posts(api)[0]).toMatchObject({
      firstPeriod: "2026-11",
      proportional: false,
      incomePlans: [{ categoryId: id(3), amount: eur("3000.00") }],
    });
    expect(posts(api)[0]!.limits).toContainEqual({ categoryId: id(2), amount: eur("170.00") });
  });

  it("BUD-02@PoC FR 2: a refused creation keeps the input, and a retry sends the same request with the same key", async () => {
    const keys = vi.spyOn(crypto, "randomUUID");
    const api = mount({ "POST /v1/budget": problem(500, "INTERNAL") });
    await ready();
    type("Ліміт: Транспорт", "170");
    await ready();
    keys.mockClear();
    click("Почати з цим бюджетом");
    await screen.findByText("Не вдалося створити бюджет. Спробуйте ще раз");
    click("Почати з цим бюджетом");
    await waitFor(() => expect(posts(api)).toHaveLength(2));
    expect(posts(api)[1]).toEqual(posts(api)[0]);
    expect(keys).toHaveBeenCalledTimes(1);
    expect(field("Ліміт: Транспорт").value).toBe("170,00");
  });

  it("BUD-02@PoC FR 2: an amount that does not parse blocks «Почати з цим бюджетом» and names the field", async () => {
    const api = mount();
    await ready();
    type("Ліміт: Продукти", "abc");
    expect(startButton().getAttribute("aria-disabled")).toBe("true");
    expect(text()).toContain("виправте: Продукти");
    click("Почати з цим бюджетом");
    expect(posts(api)).toHaveLength(0);
  });

  it("BUD-02@PoC AC39: «Скласти бюджет інакше» opens «Спосіб»; «Назад» returns to the page with the changes", async () => {
    mount();
    await ready();
    type("Ліміт: Транспорт", "170");
    click("Скласти бюджет інакше");
    const heading = await screen.findByRole("heading", { name: METHOD });
    expect(document.activeElement).toBe(heading);
    click("Назад");
    expect(document.activeElement).toBe(await page());
    expect(field("Ліміт: Транспорт").value).toBe("170,00");
  });

  it("BUD-02@PoC FR 2: the steps start from the changed amounts, and no start of the period is chosen in advance", async () => {
    mount();
    await ready();
    type("Ліміт: Транспорт", "170");
    click("Скласти бюджет інакше");
    click(/Далі/);
    const radios = (await screen.findAllByRole("radio")) as HTMLInputElement[];
    expect(radios.some((r) => r.checked)).toBe(false);
    fireEvent.click(radios[0]!);
    click(/Далі/);
    await screen.findByRole("heading", { name: "Ліміти категорій" });
    expect(field("Ліміт: Транспорт").value).toBe("170,00");
  });

  it("BUD-02@PoC FR 2: «Почати з нуля» on the steps does not lose the amounts of the page", async () => {
    mount();
    await ready();
    type("Ліміт: Транспорт", "170");
    click("Скласти бюджет інакше");
    fireEvent.click(screen.getByRole("radio", { name: /Почати з нуля/ }));
    click(/Далі/);
    fireEvent.click((await screen.findAllByRole("radio"))[0]!);
    click(/Далі/);
    await screen.findByRole("heading", { name: "Ліміти категорій" });
    expect(field("Ліміт: Транспорт").value).toBe("");
    click("Назад");
    click("Назад");
    click("Назад");
    await page();
    expect(field("Ліміт: Транспорт").value).toBe("170,00");
  });

  it("BUD-02@PoC FR 2: leaving asks only after a change (CMP-21)", async () => {
    mount();
    await ready();
    expect(tabAsks()).toBe(false);
    click("Скласти бюджет інакше");
    click("Назад");
    expect(tabAsks()).toBe(false);
    type("Ліміт: Транспорт", "170");
    await waitFor(() => expect(tabAsks()).toBe(true));
  });

  it("BUD-02@PoC FR 2: an outdated base says so on the page", async () => {
    mount({ "GET /v1/budget/wizard": { status: 200, body: wizard({ outdated: true }) } });
    await ready();
    expect(text()).toContain("Це не останні місяці: серпень–жовтень");
  });

  it("BUD-02@PoC FR 2: with too little history the steps open, and the reason says how many full months there are and are needed", async () => {
    mount({ "GET /v1/budget/wizard": { status: 200, body: wizard({ available: false }) } });
    await screen.findByRole("heading", { name: METHOD });
    expect(screen.queryByRole("button", { name: "Почати з цим бюджетом" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Назад" })).toBeNull();
    expect(text()).toContain("щонайменше 3 місяці");
    expect(text()).toContain("зараз є 2 повні місяці");
  });

  it("BUD-02@PoC FR 2: «Почати з нуля» of the empty «Бюджет» (`?method=zero`) opens the steps", async () => {
    window.location.hash = "#/planning/budget/new?method=zero";
    mount();
    await screen.findByRole("heading", { name: METHOD });
    expect((screen.getByRole("radio", { name: /Почати з нуля/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByRole("button", { name: "Назад" })).toBeNull();
  });

  it("BUD-02@PoC FR 2: the page in English", async () => {
    mount({}, "en");
    await screen.findByRole("heading", { level: 2, name: "Here is your budget for November" });
    expect(screen.getByRole("button", { name: "Set up the budget another way" })).toBeTruthy();
    await waitFor(() => expect(text()).toContain("Unallocated"));
    expect(text()).toContain("on average");
  });

  const HINT = "Ліміти з картки «Решта» тут не віднято.";
  const SHORT = "Заплановане більше за дохід. Суми можна зменшити або почати як є.";
  const FIX = "Виправте суму, щоб побачити підсумок.";

  it("BUD-02@PoC FR 2: under «Можна витратити» one sentence says what is not subtracted; without a figure there is none", async () => {
    mount();
    await ready();
    expect(sum()).toContain(HINT);
    cleanup();
    mount({
      "POST /v1/budget/allocation": {
        status: 200,
        body: { ...answer(), spendable: { period: "2026-11", amount: null, missing: ["rates"] } },
      },
    });
    await ready();
    expect(sum()).toContain("сума поки невідома");
    expect(sum()).not.toContain(HINT);
  });

  it("BUD-02@PoC FR 2: beside «Бракує» one sentence says why and that the budget can be started as it is", async () => {
    mount({
      "POST /v1/budget/allocation": { status: 200, body: answer({ kind: "deficit", amount: "280.00" }) },
    });
    await ready();
    expect(sum()).toContain(SHORT);
    cleanup();
    mount();
    await ready();
    expect(sum()).not.toContain(SHORT);
  });

  it.each(["Ліміт: Продукти", "План доходу: Зарплата"])(
    "BUD-02@PoC FR 2: while «%s» does not parse the summary shows no figure and asks to fix the amount",
    async (name) => {
      mount();
      await ready();
      type(name, "abc");
      expect(sum()).toContain(FIX);
      expect(terms()).toEqual([]);
      expect(sum()).not.toContain("€");
      type(name, "500");
      await waitFor(() => expect(sum()).toContain("2 430 €"));
      expect(sum()).not.toContain(FIX);
    },
  );

  it("BUD-02@PoC FR 2: an income category is added by a quiet button under the list, as an expense one is; the focus stays with it", async () => {
    mount({
      "GET /v1/categories": {
        status: 200,
        body: {
          groups: [
            ...tree().groups,
            group(102, "income", "Інше", [{ ...category(5, id(102), "Премія"), kind: "income" }]),
          ],
        },
      },
    });
    await ready();
    const income = card("Дохід")!;
    const add = () => screen.getByRole("button", { name: "Додати категорію доходу" });
    const after = () => income.querySelector("table")!.compareDocumentPosition(add());
    expect(after() & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(add().className).toBe(screen.getByRole("button", { name: "Додати категорію" }).className);
    expect(add().className).toContain("ws-button-quiet");
    expect(income.textContent).not.toContain("Оберіть категорію");
    fireEvent.click(add());
    const select = screen.getByRole("combobox", { name: "Категорія доходу" });
    expect(
      income.querySelector("table")!.compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(select));
    click("Скасувати");
    await waitFor(() => expect(document.activeElement).toBe(add()));
    fireEvent.click(add());
    fireEvent.change(screen.getByRole("combobox", { name: "Категорія доходу" }), {
      target: { value: id(5) },
    });
    click("Додати");
    await waitFor(() => expect(field("План доходу: Премія")).toBeTruthy());
    await waitFor(() => expect(document.activeElement).toBe(add()));
  });

  it("BUD-02@PoC FR 2: the step of limits keeps its income button above the list, with its hint", async () => {
    mount();
    await ready();
    click("Скласти бюджет інакше");
    click(/Далі/);
    fireEvent.click((await screen.findAllByRole("radio"))[0]!);
    click(/Далі/);
    await screen.findByRole("heading", { name: "Ліміти категорій" });
    const add = screen.getByRole("button", { name: "Додати категорію доходу" });
    const table = add.closest(".bud-wiz-income")!.querySelector("table")!;
    expect(table.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(text()).toContain("Оберіть категорію, якої ще немає в бюджеті, або створіть нову.");
  });
});

const withNext = () => {
  const w = wizard();
  return {
    ...w,
    fromSpending: {
      ...w.fromSpending,
      categories: w.fromSpending.categories.map((c) =>
        c.categoryId === id(2) ? { ...c, nextPeriodLimit: eur("990.00") } : c,
      ),
    },
  };
};
const toLimits = async (method: RegExp | null, start: number) => {
  if (method) fireEvent.click(screen.getByRole("radio", { name: method }));
  click(/Далі/);
  fireEvent.click((await screen.findAllByRole("radio"))[start]!);
  click(/Далі/);
  await screen.findByRole("heading", { name: "Ліміти категорій" });
};
describe("BUD-02@PoC AC38: the amounts sent are the amounts on the page", () => {
  it("BUD-02@PoC AC38: «Обов'язкова» saved over an unparsed amount brings the stored amount back into the field", async () => {
    const api = mount({
      [`PATCH /v1/categories/${id(2)}`]: { status: 200, body: category(2, id(100), "Транспорт") },
    });
    await ready();
    type("Ліміт: Транспорт", "abc");
    expect(startButton().getAttribute("aria-disabled")).toBe("true");
    click("Ще дії: Транспорт");
    fireEvent.click(screen.getByRole("menuitem", { name: /Обов.язкова/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(field("Ліміт: Транспорт").value).toBe("160,00"));
    await ready();
    click("Почати з цим бюджетом");
    await waitFor(() => expect(posts(api)).toHaveLength(1));
    expect(posts(api)[0]!.limits.map((l) => l.amount.amount)).toEqual(["410.00", "160.00"]);
  });
  it("BUD-02@PoC AC38: back from «Почати з нуля» after «З наступного місяця» the page has this month's suggestion", async () => {
    mount({ "GET /v1/budget/wizard": { status: 200, body: withNext() } });
    await ready();
    click("Скласти бюджет інакше");
    await toLimits(null, 1);
    expect(field("Ліміт: Транспорт").value).toBe("990,00");
    click("Назад");
    click("Назад");
    await toLimits(/Почати з нуля/, 1);
    click("Назад");
    click("Назад");
    click("Назад");
    await page();
    expect(field("Ліміт: Транспорт").value).toBe("160,00");
  });
  it("BUD-02@PoC AC38: an income row filled but not confirmed is not dropped silently", async () => {
    const t2 = tree();
    t2.groups.push(
      group(102, "income", "Інше", [{ ...category(5, id(102), "Премія"), kind: "income" }]) as never,
    );
    const api = mount({ "GET /v1/categories": { status: 200, body: t2 } });
    await ready();
    click("Додати категорію доходу");
    fireEvent.change(screen.getByRole("combobox", { name: "Категорія доходу" }), {
      target: { value: id(5) },
    });
    const f = [...card("Дохід")!.querySelectorAll("[data-income-add] input")].at(-1) as HTMLInputElement;
    fireEvent.focus(f);
    fireEvent.change(f, { target: { value: "500" } });
    fireEvent.blur(f);
    expect(startButton().getAttribute("aria-disabled")).toBe("true");
    expect(text()).toContain("натисніть «Додати» або «Скасувати» в новому рядку доходу");
    click("Додати");
    await ready();
    click("Почати з цим бюджетом");
    await waitFor(() => expect(posts(api)).toHaveLength(1));
    expect(posts(api)[0]!.incomePlans.map((i) => i.amount.amount)).toEqual(["3000.00", "500.00"]);
  });
  it("BUD-02@PoC AC38: a base answered after «Назад» does not relabel the page's old amounts", async () => {
    const OLD = { from: "2026-03", to: "2026-05" };
    const w = wizard();
    const other = {
      ...w,
      fromSpending: {
        ...w.fromSpending,
        base: OLD,
        periods: [RECENT, OLD],
        categories: [{ categoryId: id(2), average: eur("70.00"), limit: eur("70.00") }],
      },
    };
    let first = true;
    mount({
      "GET /v1/budget/wizard": () => {
        if (first) {
          first = false;
          return { status: 200, body: { ...w, fromSpending: { ...w.fromSpending, periods: [RECENT, OLD] } } };
        }
        return { status: 200, body: other };
      },
    });
    await ready();
    click("Скласти бюджет інакше");
    const sel = screen.getAllByRole("combobox")[0] as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: "2026-05" } });
    click("Назад");
    await page();
    // The late answer is on its way: one turn of the event loop brings it.
    await act(() => new Promise<void>((r) => setTimeout(r)));
    expect(text().includes("березень–травень") && field("Ліміт: Транспорт").value === "160,00").toBe(false);
  });
  it("BUD-02@PoC AC38: a limit taken out with «Прибрати з бюджету» without erasing it first is not sent", async () => {
    const api = mount();
    await ready();
    click("Ще дії: Транспорт");
    fireEvent.click(screen.getByRole("menuitem", { name: "Прибрати з бюджету" }));
    await ready();
    click("Почати з цим бюджетом");
    await waitFor(() => expect(posts(api)).toHaveLength(1));
    expect(posts(api)[0]!.limits.map((l) => l.categoryId)).toEqual([id(1)]);
  });
  it("BUD-02@PoC AC38: «з нуля» and back to «за моїми витратами» keeps the amounts changed on the page", async () => {
    mount({ "GET /v1/budget/wizard": { status: 200, body: withNext() } });
    await ready();
    type("Ліміт: Транспорт", "170");
    type("План доходу: Зарплата", "3500");
    click("Скласти бюджет інакше");
    await toLimits(/Почати з нуля/, 0);
    click("Назад");
    click("Назад");
    await toLimits(/за моїми витратами/i, 1);
    expect(field("Ліміт: Транспорт").value).toBe("170,00");
    expect(field("План доходу: Зарплата").value).toContain("500");
    // The untouched limit follows the chosen start.
    expect(field("Ліміт: Продукти").value).toBe("410,00");
  });
  it("BUD-02@PoC AC38: an amount typed, or a category taken out, while «Обов'язкова» is being saved stays so", async () => {
    for (const change of ["type", "remove"] as const) {
      let save!: () => void;
      const saved = new Promise<void>((r) => (save = r));
      const api = mount({
        [`PATCH /v1/categories/${id(2)}`]: async () => {
          await saved;
          return { status: 200, body: category(2, id(100), "Транспорт") } satisfies Reply;
        },
      });
      const reads = () => api.calls.filter((c) => c.method === "GET" && c.path === "/v1/categories").length;
      await ready();
      click("Ще дії: Транспорт");
      fireEvent.click(screen.getByRole("menuitem", { name: /Обов.язкова/ }));
      fireEvent.click(await screen.findByRole("button", { name: "Зберегти" }));
      if (change === "type") type("Ліміт: Транспорт", "200");
      else {
        click("Ще дії: Транспорт");
        fireEvent.click(screen.getByRole("menuitem", { name: "Прибрати з бюджету" }));
      }
      const before = reads();
      save();
      await waitFor(() => expect(reads()).toBe(before + 1));
      await ready();
      click("Почати з цим бюджетом");
      await waitFor(() => expect(posts(api)).toHaveLength(1));
      expect(posts(api)[0]!.limits.map((l) => l.amount.amount)).toEqual(
        change === "type" ? ["410.00", "200.00"] : ["410.00"],
      );
      cleanup();
      window.location.hash = "#/planning/budget/new";
    }
  });
  it("BUD-02@PoC FR 3: «з нуля» and back to «за моїми витратами» from the next month takes that month's suggestion", async () => {
    mount({ "GET /v1/budget/wizard": { status: 200, body: withNext() } });
    await ready();
    click("Скласти бюджет інакше");
    await toLimits(/Почати з нуля/, 0);
    click("Назад");
    click("Назад");
    await toLimits(/за моїми витратами/i, 1);
    expect(field("Ліміт: Транспорт").value).toBe("990,00");
  });
});
