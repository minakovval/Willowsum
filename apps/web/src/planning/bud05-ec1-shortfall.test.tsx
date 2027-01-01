import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, plain, resetAuthState, type Reply } from "../auth/testing.tsx";
import { GoalsPage } from "./GoalsPage.tsx";
import type { Goal } from "./goals/model.ts";
import { shortfallOf } from "./goals/shortfall.ts";

/**
 * BUD-05@poc EC1 «Залишок рахунку впав нижче суми конвертів — попередження і вибір, з якої цілі зняти різницю» with the
 * owner decision of 2026-11-30 (variant (а)): the warning on the goal card with the shortfall, «Зменшити конверт» that
 * opens «Змінити ціль» with the start amount reduced by the shortfall, and — when several goals on the account can
 * give — the choice of the goal to take the difference from. The shortfall is the API's `part.freeBalance` (negative)
 * of the envelope goal; no new server field. Board PocPlanGoalCardShortfall. Synthetic goals and accounts; today is
 * 2026-11-02.
 */
const eur = (amount: string) => ({ amount, currency: "EUR" });
const GOAL_A = "a0000000-0000-4000-8000-000000000001";
const GOAL_B = "a0000000-0000-4000-8000-000000000002";
const GOAL_C = "a0000000-0000-4000-8000-000000000003";
const GOAL_D = "a0000000-0000-4000-8000-000000000004";
const ACC_SAVE = "b0000000-0000-4000-8000-000000000001";
const ACC_RESERVE = "b0000000-0000-4000-8000-000000000002";

function goal(over: Record<string, unknown>) {
  return {
    achieved: false,
    canContribute: true,
    collected: eur("1000.00"),
    contributedThisMonth: eur("0"),
    contributions: [],
    createdOn: "2026-07-14",
    emergencyMonths: null,
    forecastDate: null,
    id: GOAL_A,
    name: "Відпустка в Італії",
    overdue: false,
    overTarget: null,
    pace: null,
    part: { accountId: ACC_SAVE, freeBalance: eur("-300.00"), kind: "envelope", startAmount: eur("1000.00") },
    progressPercent: "25",
    requiredMonthly: eur("334"),
    spends: [],
    target: eur("4000.00"),
    targetDate: "2027-07-01",
    template: "travel",
    version: 3,
    ...over,
  };
}

// Ощадний ··5106: balance 3 200 €, envelopes 1 000 € + 2 500 € = 3 500 € → 300 € short.
const VACATION = goal({});
const SOFA = goal({
  id: GOAL_B,
  name: "Новий диван",
  template: "purchase",
  collected: eur("2500.00"),
  part: { accountId: ACC_SAVE, freeBalance: eur("-300.00"), kind: "envelope", startAmount: eur("2500.00") },
});
const covered = (g: ReturnType<typeof goal>, free: string) => ({
  ...g,
  part: { ...g.part, freeBalance: eur(free) },
});

const account = (id: string, name: string, last4: string, balance: string) => ({
  id,
  name,
  kind: "savings",
  group: "cash",
  status: "active",
  number: { last4, masked: `··${last4}` },
  currencies: [
    {
      currency: "EUR",
      amount: eur(balance),
      approximate: false,
      equivalent: null,
      rateDate: null,
      restricted: false,
    },
  ],
});

function api(goals: unknown[], over: Record<string, Reply> = {}) {
  return fakeApi({
    "GET /v1/goals": { status: 200, body: { goals } },
    "GET /v1/space": { status: 200, body: { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR" } },
    "GET /v1/accounts": {
      status: 200,
      body: {
        items: [
          account(ACC_SAVE, "Ощадний", "5106", "3200.00"),
          account(ACC_RESERVE, "Резерв ПриватБанк", "5562", "9000.00"),
        ],
        nextCursor: null,
      },
    },
    [`PATCH /v1/goals/${GOAL_A}`]: { status: 200, body: VACATION },
    [`PATCH /v1/goals/${GOAL_B}`]: { status: 200, body: SOFA },
    ...over,
  });
}

function open(fake: ReturnType<typeof api>, id = GOAL_A) {
  window.location.hash = `#/planning/goals?goal=${id}`;
  return render(
    <AuthApiProvider value={fake.client}>
      <GoalsPage today="2026-11-02" />
    </AuthApiProvider>,
  );
}

const card = async (name: string) =>
  (await screen.findByRole("heading", { level: 2, name })).closest("section")! as HTMLElement;
const warningOf = (section: HTMLElement) => section.querySelector<HTMLElement>(".envelope-shortfall");
const editDialog = () => screen.getByRole("dialog", { name: "Змінити ціль" });
const shownStep = () => editDialog().querySelector<HTMLElement>(".ws-form-step:not([inert])")!;
const startField = () =>
  within(shownStep()).getByRole("textbox", { name: /^Стартова сума/ }) as HTMLInputElement;
const patches = (fake: ReturnType<typeof api>) => fake.calls.filter((c) => c.method === "PATCH");

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(cleanup);

describe("BUD-05@poc EC1: the account balance fell below the envelopes on it", () => {
  it("BUD-05@poc EC1: the card of an envelope goal shows the warning with the shortfall and the account, its icon and «Зменшити конверт»; a covered account, a separate account and marks show none", async () => {
    const fake = api([VACATION]);
    open(fake);
    const section = await card("Відпустка в Італії");
    const note = warningOf(section)!;
    expect(note).not.toBeNull();
    expect(note.getAttribute("role")).toBe("note");
    expect(plain(note.textContent)).toContain(
      "Сума конвертів перевищує залишок рахунку на 300,00 € Залишок рахунку «Ощадний ··5106» упав нижче суми, відкладеної в конверти цілей.",
    );
    // Not by colour alone (NFR-08): the warning icon and the bold title name it; the note is named by the title.
    expect(note.querySelector("svg")).not.toBeNull();
    expect(note.getAttribute("aria-labelledby")).toBe(note.querySelector("b")!.id);
    expect(within(note).getByRole("button", { name: "Зменшити конверт" })).toBeTruthy();
    cleanup();

    open(
      api([
        covered(VACATION, "0.00"),
        goal({
          id: GOAL_C,
          name: "Подушка безпеки",
          template: "emergency",
          part: { accountId: ACC_RESERVE, freeBalance: null, kind: "account", startAmount: eur("0") },
        }),
        goal({
          id: GOAL_D,
          name: "Ноутбук",
          part: { accountId: null, freeBalance: null, kind: "marks", startAmount: eur("400.00") },
        }),
      ]),
    );
    expect(warningOf(await card("Відпустка в Італії"))).toBeNull();
    expect(screen.queryByRole("button", { name: "Зменшити конверт" })).toBeNull();
    for (const id of [GOAL_C, GOAL_D]) {
      window.location.hash = `#/planning/goals?goal=${id}`;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
      await waitFor(() =>
        expect(
          screen.getByRole("heading", { level: 2, name: id === GOAL_C ? "Подушка безпеки" : "Ноутбук" }),
        ).toBeTruthy(),
      );
      expect(document.querySelector(".envelope-shortfall")).toBeNull();
    }
  });

  it("BUD-05@poc EC1: with one goal on the account «Зменшити конверт» opens «Змінити ціль» on step 2 with the start amount reduced by the shortfall; «Зберегти» sends the reduced start", async () => {
    const fake = api([VACATION]);
    open(fake);
    fireEvent.click(
      within(warningOf(await card("Відпустка в Італії"))!).getByRole("button", { name: "Зменшити конверт" }),
    );
    await screen.findByRole("dialog", { name: "Змінити ціль" });
    expect(screen.queryByRole("radio")).toBeNull();
    expect(shownStep().dataset["step"]).toBe("1");
    expect(startField().value).toBe("700,00");
    expect(plain(shownStep().textContent)).toContain(
      "Стартову суму зменшено на 300,00 €, щоб конверти не перевищували залишок.",
    );
    // The field shows the new start amount: the hint does not repeat it.
    expect(plain(shownStep().textContent)).not.toContain("стартова сума 700");
    expect(patches(fake)).toHaveLength(0);
    fireEvent.click(within(editDialog()).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(patches(fake)).toHaveLength(1));
    expect(patches(fake)[0]!.path).toBe(`/v1/goals/${GOAL_A}`);
    expect(patches(fake)[0]!.body).toEqual({
      part: { kind: "envelope", accountId: ACC_SAVE, startAmount: "700.00" },
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("BUD-05@poc EC1: closing the pre-filled form asks «Зберегти зміни?» first — nothing is saved without «Зберегти»", async () => {
    const fake = api([VACATION]);
    open(fake);
    fireEvent.click(
      within(warningOf(await card("Відпустка в Італії"))!).getByRole("button", { name: "Зменшити конверт" }),
    );
    await screen.findByRole("dialog", { name: "Змінити ціль" });
    fireEvent.click(within(editDialog()).getByRole("button", { name: "Скасувати" }));
    expect(screen.getByRole("alertdialog", { name: "Зберегти зміни?" })).toBeTruthy();
    expect(patches(fake)).toHaveLength(0);
  });

  it("BUD-05@poc EC1: with several goals on the account the user picks the goal to take the difference from; the chosen goal's «Змінити ціль» opens with its start reduced", async () => {
    const fake = api([VACATION, SOFA]);
    open(fake);
    const note = warningOf(await card("Відпустка в Італії"))!;
    expect(plain(note.textContent)).toContain("на 300,00 €");
    fireEvent.click(within(note).getByRole("button", { name: "Зменшити конверт" }));
    const chooser = await screen.findByRole("dialog", { name: "Зменшити конверт" });
    expect(plain(chooser.textContent)).toContain("З якої цілі зняти різницю 300,00 €?");
    const radios = within(chooser).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => plain(r.closest("label")!.textContent))).toEqual([
      "Відпустка в Італії стартова сума було 1 000,00 € → стало 700,00 €",
      "Новий диван стартова сума було 2 500,00 € → стало 2 200,00 €",
    ]);
    // CMP-79@ds: the current start is <del>, the one the choice gives <ins>; both are in the option's name.
    const first = radios[0]!.closest("label")!;
    expect(plain(first.querySelector("del")!.textContent)).toBe("було 1 000,00 €");
    expect(plain(first.querySelector("ins")!.textContent)).toBe("стало 700,00 €");
    expect(within(chooser).getByRole("radio", { name: /було\s*1\s000,00\s€.*стало\s*700,00\s€/ })).toBe(
      radios[0],
    );
    // This goal is checked first.
    expect(radios.map((r) => r.checked)).toEqual([true, false]);
    fireEvent.click(radios[1]!);
    expect(patches(fake)).toHaveLength(0);
    fireEvent.click(within(chooser).getByRole("button", { name: "Далі" }));
    await screen.findByRole("dialog", { name: "Змінити ціль" });
    expect(screen.queryByRole("dialog", { name: "Зменшити конверт" })).toBeNull();
    expect(plain(startField().value)).toBe("2 200,00");
    fireEvent.click(within(editDialog()).getAllByRole("listitem")[0]!.querySelector("button")!);
    await waitFor(() => expect(shownStep().dataset["step"]).toBe("0"));
    expect((within(shownStep()).getByRole("textbox", { name: /^Назва/ }) as HTMLInputElement).value).toBe(
      "Новий диван",
    );
    fireEvent.click(within(editDialog()).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(patches(fake)).toHaveLength(1));
    expect(patches(fake)[0]!.path).toBe(`/v1/goals/${GOAL_B}`);
    expect(patches(fake)[0]!.body).toEqual({
      part: { kind: "envelope", accountId: ACC_SAVE, startAmount: "2200.00" },
    });
  });

  it("BUD-05@poc EC1: a goal that gives less than the shortfall says what will still be missing; one that covers it says nothing", async () => {
    // Envelopes exceed the balance by 1 300 €: the trip has 1 000 € to give, the sofa 2 500 €.
    open(api([covered(VACATION, "-1300.00"), covered(SOFA, "-1300.00")]));
    fireEvent.click(
      within(warningOf(await card("Відпустка в Італії"))!).getByRole("button", { name: "Зменшити конверт" }),
    );
    const chooser = await screen.findByRole("dialog", { name: "Зменшити конверт" });
    const labels = within(chooser)
      .getAllByRole("radio")
      .map((r) => plain(r.closest("label")!.textContent));
    expect(labels[0]).toContain("Ще бракуватиме 300,00 €: зніміть їх з іншої цілі");
    expect(labels[1]).not.toContain("бракуватиме");
    // The sofa is preselected (it covers all); the user takes from the trip instead.
    fireEvent.click(within(chooser).getAllByRole("radio")[0]!);
    fireEvent.click(within(chooser).getByRole("button", { name: "Далі" }));
    await screen.findByRole("dialog", { name: "Змінити ціль" });
    expect(plain(editDialog().textContent)).toContain(
      "Стартову суму зменшено на 1 000,00 €, щоб конверти не перевищували залишок. Ще бракуватиме 300,00 €: поповніть рахунок або зменшіть інший конверт на ньому. Прогрес 0 %.",
    );
    expect(plain(editDialog().textContent)).not.toContain("стартова сума 0,00");
    expect(plain(startField().value)).toBe("0,00");
  });

  it("BUD-05@poc EC1: the first goal that covers the whole difference is preselected, the first one when none does; the user's own pick is kept", async () => {
    const checkedIn = (chooser: HTMLElement) =>
      (within(chooser).getAllByRole("radio") as HTMLInputElement[]).map((r) => r.checked);
    const openChooser = async () => {
      fireEvent.click(
        within(warningOf(await card("Відпустка в Італії"))!).getByRole("button", {
          name: "Зменшити конверт",
        }),
      );
      return screen.findByRole("dialog", { name: "Зменшити конверт" });
    };
    open(api([covered(VACATION, "-1300.00"), covered(SOFA, "-1300.00")]));
    let chooser = await openChooser();
    expect(checkedIn(chooser)).toEqual([false, true]);
    fireEvent.click(within(chooser).getAllByRole("radio")[0]!);
    fireEvent.click(within(chooser).getByRole("button", { name: "Скасувати" }));
    chooser = await openChooser();
    expect(checkedIn(chooser)).toEqual([true, false]);
    cleanup();

    // Neither covers 5 000 €: the first stays checked.
    open(api([covered(VACATION, "-5000.00"), covered(SOFA, "-5000.00")]));
    expect(checkedIn(await openChooser())).toEqual([true, false]);
  });

  it("BUD-05@poc EC1: «Змінити ціль» from «Зменшити конверт» focuses «Стартова сума» and shows the old and new start «було → стало» while the amount and account stay as proposed", async () => {
    open(api([VACATION]));
    fireEvent.click(
      within(warningOf(await card("Відпустка в Італії"))!).getByRole("button", { name: "Зменшити конверт" }),
    );
    await screen.findByRole("dialog", { name: "Змінити ціль" });
    await waitFor(() => expect(document.activeElement).toBe(startField()));
    const change = () => [
      plain(shownStep().querySelector("del")?.textContent ?? ""),
      plain(shownStep().querySelector("ins")?.textContent ?? ""),
    ];
    expect(change()).toEqual(["було 1 000,00 €", "стало 700,00 €"]);
    fireEvent.change(startField(), { target: { value: "500" } });
    expect(change()).toEqual(["", ""]);
    expect(plain(shownStep().textContent)).not.toContain("Стартову суму зменшено");
    fireEvent.change(startField(), { target: { value: "700" } });
    expect(change()).toEqual(["було 1 000,00 €", "стало 700,00 €"]);
    fireEvent.change(within(shownStep()).getByRole("combobox", { name: /^Рахунок/ }), {
      target: { value: ACC_RESERVE },
    });
    expect(change()).toEqual(["", ""]);
  });

  it("BUD-05@poc EC1: «Змінити ціль» from the card keeps its own focus: the first field, not «Стартова сума»", async () => {
    open(api([VACATION]));
    const section = await card("Відпустка в Італії");
    fireEvent.click(within(section).getByRole("button", { name: /^Змінити/ }));
    await screen.findByRole("dialog", { name: "Змінити ціль" });
    await waitFor(() => expect(shownStep().contains(document.activeElement)).toBe(true));
    expect(shownStep().dataset["step"]).toBe("0");
  });

  it("BUD-05@poc EC1: with one goal on the account, «Змінити ціль» says what will still be missing, without advising another goal", async () => {
    open(api([covered(VACATION, "-1300.00")]));
    fireEvent.click(
      within(warningOf(await card("Відпустка в Італії"))!).getByRole("button", { name: "Зменшити конверт" }),
    );
    await screen.findByRole("dialog", { name: "Змінити ціль" });
    await waitFor(() =>
      expect(plain(editDialog().textContent)).toContain(
        "Ще бракуватиме 300,00 €: поповніть рахунок. Прогрес",
      ),
    );
    expect(editDialog().textContent).not.toContain("інший конверт");
  });

  it("BUD-05@poc EC1: «Скасувати» in the choice saves nothing; goals without a start amount are not offered, and with none to reduce only the warning shows", async () => {
    const fake = api([VACATION, SOFA]);
    open(fake, GOAL_B);
    fireEvent.click(
      within(warningOf(await card("Новий диван"))!).getByRole("button", { name: "Зменшити конверт" }),
    );
    const chooser = await screen.findByRole("dialog", { name: "Зменшити конверт" });
    // On the card of «Новий диван» that goal is checked first.
    expect(
      (within(chooser).getAllByRole("radio") as HTMLInputElement[]).map((r) => [
        plain(r.closest("label")!.textContent).split(" стартова")[0],
        r.checked,
      ]),
    ).toEqual([
      ["Новий диван", true],
      ["Відпустка в Італії", false],
    ]);
    fireEvent.click(within(chooser).getByRole("button", { name: "Скасувати" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(patches(fake)).toHaveLength(0);
    cleanup();

    const empty = goal({
      collected: eur("3500.00"),
      contributions: [
        { id: "c0000000-0000-4000-8000-000000000001", date: "2026-10-01", amount: eur("3500.00") },
      ],
      part: { accountId: ACC_SAVE, freeBalance: eur("-300.00"), kind: "envelope", startAmount: eur("0") },
    });
    open(api([empty]));
    const note = warningOf(await card("Відпустка в Італії"))!;
    expect(plain(note.textContent)).toContain("Сума конвертів перевищує залишок рахунку на 300,00 €");
    expect(within(note).queryByRole("button", { name: "Зменшити конверт" })).toBeNull();
  });
});

describe("BUD-05@poc EC1: the shortfall model (exact decimals, one account and currency)", () => {
  const as = (g: unknown) => g as Goal;

  it("BUD-05@poc EC1: the shortfall is −freeBalance; the reduction is min(shortfall, start) and never goes below 0, in exact decimals", () => {
    const small = goal({
      id: GOAL_B,
      name: "Малий",
      part: {
        accountId: ACC_SAVE,
        freeBalance: eur("-9007199254740993.10"),
        kind: "envelope",
        startAmount: eur("100.05"),
      },
    });
    const big = goal({
      part: {
        accountId: ACC_SAVE,
        freeBalance: eur("-9007199254740993.10"),
        kind: "envelope",
        startAmount: eur("9007199254740999.99"),
      },
    });
    const s = shortfallOf(as(big), [as(big), as(small)])!;
    expect(s.amount).toEqual(eur("9007199254740993.10"));
    expect(s.options.map((o) => [o.goal.id, o.by.amount, o.after.amount])).toEqual([
      [GOAL_A, "9007199254740993.10", "6.89"],
      [GOAL_B, "100.05", "0.00"],
    ]);
  });

  it("BUD-05@poc EC1: only envelopes of the same account and currency are offered; a covered account, a separate account and marks have no shortfall", () => {
    const other = goal({
      id: GOAL_C,
      part: {
        accountId: ACC_RESERVE,
        freeBalance: eur("-50.00"),
        kind: "envelope",
        startAmount: eur("500.00"),
      },
    });
    const usd = goal({
      id: GOAL_D,
      target: { amount: "100.00", currency: "USD" },
      part: {
        accountId: ACC_SAVE,
        freeBalance: { amount: "10.00", currency: "USD" },
        kind: "envelope",
        startAmount: { amount: "50.00", currency: "USD" },
      },
    });
    expect(
      shortfallOf(as(VACATION), [as(VACATION), as(other), as(usd)])!.options.map((o) => o.goal.id),
    ).toEqual([GOAL_A]);
    expect(shortfallOf(as(covered(VACATION, "0.00")), [])).toBeNull();
    expect(shortfallOf(as(covered(VACATION, "12.00")), [])).toBeNull();
    expect(
      shortfallOf(
        as(
          goal({ part: { accountId: ACC_SAVE, freeBalance: null, kind: "account", startAmount: eur("0") } }),
        ),
        [],
      ),
    ).toBeNull();
    expect(
      shortfallOf(
        as(goal({ part: { accountId: null, freeBalance: null, kind: "marks", startAmount: eur("10.00") } })),
        [],
      ),
    ).toBeNull();
  });
});
