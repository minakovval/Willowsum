import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { layout } from "@willowsum/ui/tokens";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, plain, resetAuthState } from "../auth/testing.tsx";
import { GoalsPage } from "./GoalsPage.tsx";

/**
 * DS-01@PoC b) (wave 3, row 18): the form-dialog rules on the real S-138 «Нова ціль» — two steps
 * «1 Основне · 2 Де лежать гроші» (boards PocPlanGoalNewForm, PocPlanGoalNewFormStep2, PocPlanGoalNewWhere).
 * The rules of form dialogs, п. 1–8, are checked below without claiming the item: by the owner's decision of 2026-12-04
 * (option а) the type description sits inside the select, as on the board, while the text of п. 3 (а) still says
 * «під ним» until the requirement text follows (change-requirement). The height and scroll part (AC26) is measured in
 * a real browser in e2e/ds01-form-dialog.spec.ts. Synthetic accounts only.
 */
const eur = (amount: string) => ({ amount, currency: "EUR" });
const ACC_SAVE = "b0000000-0000-4000-8000-000000000001";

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

const GOAL = "a0000000-0000-4000-8000-000000000001";
// A saved goal with every field valid, for «Змінити ціль» (AC33).
const SOFA = {
  achieved: false,
  canContribute: true,
  collected: eur("500.00"),
  contributedThisMonth: eur("0"),
  contributions: [],
  createdOn: "2026-07-14",
  emergencyMonths: null,
  forecastDate: null,
  id: GOAL,
  name: "Новий диван",
  overdue: false,
  overTarget: null,
  pace: null,
  part: { accountId: ACC_SAVE, freeBalance: eur("4500.00"), kind: "envelope", startAmount: eur("500.00") },
  progressPercent: "33",
  requiredMonthly: eur("125"),
  spends: [],
  target: eur("1500.00"),
  targetDate: "2027-07-01",
  template: "purchase",
  version: 1,
};

function api(goals: unknown[] = []) {
  return fakeApi({
    "GET /v1/goals": { status: 200, body: { goals } },
    "GET /v1/space": { status: 200, body: { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR" } },
    "GET /v1/accounts": {
      status: 200,
      body: { items: [account(ACC_SAVE, "Ощадний", "5106", "5000.00")], nextCursor: null },
    },
  });
}

const dialog = () => screen.getByRole("dialog", { name: /^(Нова ціль|Змінити ціль)$/ });
const shown = () => dialog().querySelector<HTMLElement>(".ws-form-step:not([inert])")!;
const button = (name: string | RegExp) => within(dialog()).getByRole("button", { name });
const bar = () => [...dialog().querySelectorAll<HTMLElement>(".ws-dialog-action")];
const reason = () => plain(dialog().querySelector(".ws-dialog-note")?.textContent);
const field = (name: RegExp) => within(shown()).getByRole("textbox", { name });
const select = (name: RegExp) => within(shown()).getByRole("combobox", { name }) as HTMLSelectElement;
const steps = () =>
  within(within(dialog()).getByRole("list", { name: "Кроки форми" }))
    .getAllByRole("listitem")
    .map((li) => li.querySelector<HTMLElement>(".ws-stepper-step")!);
const spoken = (step: HTMLElement) => plain(step.querySelector(".ws-visually-hidden")?.textContent);

async function openNew() {
  const fake = api();
  window.location.hash = "#/planning/goals";
  render(
    <AuthApiProvider value={fake.client}>
      <GoalsPage today="2026-11-02" />
    </AuthApiProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Нова ціль" }));
  await screen.findByRole("dialog", { name: "Нова ціль" });
  return fake;
}
async function openEdit() {
  const fake = api([SOFA]);
  window.location.hash = "#/planning/goals";
  render(
    <AuthApiProvider value={fake.client}>
      <GoalsPage today="2026-11-02" />
    </AuthApiProvider>,
  );
  const card = (await screen.findByRole("heading", { level: 2, name: "Новий диван" })).closest("section")!;
  fireEvent.click(within(card).getByRole("button", { name: "Ще дії" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Змінити ціль" }));
  await screen.findByRole("dialog", { name: "Змінити ціль" });
  return fake;
}
const noLine = () =>
  dialog().querySelector(".ws-dialog-note:not([data-empty])") === null &&
  dialog().querySelector(".ws-dialog-note")?.getAttribute("aria-hidden") === "true" &&
  reason() === "";
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "../../../../packages/ui/src/styles/components.css"), "utf8");
const rule = (selector: string) =>
  css.match(
    new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`),
  )?.[1] ?? "";
const inactive = (b: HTMLElement) => b.getAttribute("aria-disabled") === "true";
async function onStep(n: number) {
  await waitFor(() => expect(shown().dataset["step"]).toBe(String(n)));
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(cleanup);

describe("DS-01@PoC b) form dialogs on «Нова ціль»", () => {
  it("«Нова ціль» is built as every form dialog (form-dialog rules п. 1–8; п. 3 (а) description inside the select by the owner decision of 2026-12-04) — 560 px, one column, one hint on top, the indicator «1 Основне · 2 Де лежать гроші» above the fields, required fields first with «*», the bar «Скасувати» (quiet) · «Далі» · «Створити ціль» and «Скасувати» · «Назад» · «Створити ціль» on the last step; a step opens only when the one before is valid, values are kept", async () => {
    await openNew();
    const d = dialog();
    // п. 1: the default dialog width, 560 px (no 640 / 900 variant), the form in one column.
    expect(d.closest("dialog")!.dataset["size"] ?? "default").toBe("default");
    expect(layout["dialog-width"]).toBe(560);
    // п. 7: the indicator on top, before the fields; two thematic steps.
    const indicator = within(d).getByRole("list", { name: "Кроки форми" });
    const first = d.querySelector(".ws-form-step")!;
    expect(indicator.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(steps().map((s) => plain(s.querySelector(".ws-stepper-label")?.textContent))).toEqual([
      "Основне",
      "Де лежать гроші",
    ]);
    // п. 5: one hint on top of the step.
    const hints = [...shown().querySelectorAll(".ws-form-hint")];
    expect(hints.map((h) => plain(h.textContent))).toEqual(["Поля з * обов’язкові."]);
    expect(shown().firstElementChild).toBe(hints[0]);
    // п. 3: the type first, then the required fields with «*», then the optional date.
    const controls = [...shown().querySelectorAll<HTMLElement>("input, select, button.ws-select-trigger")];
    const names = controls.map((c) =>
      plain(c.id ? shown().querySelector(`label[for="${c.id}"]`)?.textContent : "").replace(/\s*\*.*$/, " *"),
    );
    expect(names.slice(0, 3)).toEqual(["Шаблон *", "Назва *", "Цільова сума *"]);
    expect(names.at(-1)).toBe("Дата");
    expect(names.at(-1)).not.toContain("*");
    // п. 6–7: the bar; «Скасувати» is the quiet text button, the main action is a verb with a noun.
    expect(bar().map((b) => plain(b.textContent))).toEqual(["Скасувати", "Далі", "Створити ціль"]);
    expect(bar()[0]!.dataset["variant"]).toBe("quiet");
    expect(bar()[2]!.dataset["variant"]).toBe("primary");
    // п. 8: forward is closed while a required field of the step is empty; the later step is not pressable.
    expect(button("Далі").getAttribute("aria-disabled")).toBe("true");
    expect(steps()[1]!.getAttribute("aria-disabled")).toBe("true");
    fireEvent.change(field(/^Назва/), { target: { value: "Новий диван" } });
    fireEvent.change(field(/^Цільова сума/), { target: { value: "1500" } });
    expect(button("Далі").getAttribute("aria-disabled")).toBeNull();
    expect(reason()).toBe("");
    fireEvent.click(button("Далі"));
    await onStep(1);
    expect(bar().map((b) => plain(b.textContent))).toEqual(["Скасувати", "Назад", "Створити ціль"]);
    fireEvent.click(button("Назад"));
    await onStep(0);
    expect(field(/^Назва/)).toHaveProperty("value", "Новий диван");
    // п. 7: every step stays mounted in one grid cell, so the dialog keeps the tallest step's height.
    expect(d.querySelectorAll(".ws-form-steps > .ws-form-step")).toHaveLength(2);
  });

  it("DS-01@PoC AC26: «Нова ціль» keeps all its required fields on step 1, and the description of the goal type is inside the select, not a line under it (owner decision 2026-12-04, option а), so the dialog fits 624 px", async () => {
    await openNew();
    // Required fields of «Нова ціль» are all on step 1 («Основне»); step 2 holds the place of the money.
    expect(shown().dataset["step"]).toBe("0");
    const required = [
      ...dialog().querySelectorAll<HTMLElement>("input[required], select[required], [aria-required='true']"),
    ];
    const onStep1 = required.filter((c) => c.closest(".ws-form-step")?.getAttribute("data-step") === "0");
    const labels = onStep1.map((c) =>
      plain(c.id ? dialog().querySelector(`label[for="${c.id}"]`)?.textContent : "").replace(/\s*\*.*$/, ""),
    );
    expect(labels).toEqual(expect.arrayContaining(["Шаблон", "Назва", "Цільова сума"]));
    // The type and its one-line description are one option of the select, as on the board PocPlanGoalNewForm.
    const type = select(/^Шаблон/);
    expect(plain(type.selectedOptions[0]?.textContent)).toBe("Подорож · відпустка чи поїздка до певної дати");
    expect([...type.options].filter((o) => o.value).map((o) => plain(o.textContent))).toEqual([
      "Подорож · відпустка чи поїздка до певної дати",
      "Покупка · техніка, авто, меблі — річ, яку хочете купити",
      "Подушка безпеки · кілька місяців витрат на непередбачене",
      "Власна · будь-яка сума — з датою або без",
    ]);
    // No description line under the select any more: the field of «Шаблон» has no hint below it.
    expect(type.getAttribute("aria-describedby") ?? "").toBe("");
    const outside = [...shown().querySelectorAll<HTMLElement>("p, span, div")].filter(
      (el) => !el.contains(type) && !type.contains(el),
    );
    expect(outside.some((el) => plain(el.textContent).includes("відпустка чи поїздка"))).toBe(false);
    // Choosing another type changes the text shown inside the select.
    fireEvent.change(type, { target: { value: "purchase" } });
    expect(plain(select(/^Шаблон/).selectedOptions[0]?.textContent)).toBe(
      "Покупка · техніка, авто, меблі — річ, яку хочете купити",
    );
  });

  it('DS-01@PoC AC29: Tab reaches the inactive «Далі»; it has aria-disabled="true" and aria-describedby on the line «Щоб продовжити, заповніть: Цільова сума»; Enter does not change the step', async () => {
    const user = userEvent.setup();
    await openNew();
    await user.type(field(/^Назва/), "Новий диван");
    const next = button("Далі");
    // jsdom has no `inert`, so the walk through the fields is in e2e/ds01-form-dialog.spec.ts; here Tab goes from
    // «Скасувати» to the inactive «Далі», which keeps its place in the focus order.
    button("Скасувати").focus();
    await user.tab();
    expect(document.activeElement).toBe(next);
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect(next.hasAttribute("disabled")).toBe(false);
    const described = next.getAttribute("aria-describedby");
    expect(described).toBeTruthy();
    expect(plain(document.getElementById(described!)?.textContent)).toBe(
      "Щоб продовжити, заповніть: Цільова сума",
    );
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(shown().dataset["step"]).toBe("0");
    expect(document.activeElement).toBe(next);
    expect(spoken(steps()[0]!)).toBe("Крок 1: Основне — поточний");
  });

  it("DS-01@PoC AC31: on step 2 with step 1 passed, «Назад» opens step 1 and step 2 on the indicator opens step 2 with every value kept; step 1 shows «✓»", async () => {
    await openNew();
    fireEvent.change(field(/^Назва/), { target: { value: "Відпустка в Італії" } });
    fireEvent.change(field(/^Цільова сума/), { target: { value: "4000" } });
    fireEvent.click(button("Далі"));
    await onStep(1);
    fireEvent.change(select(/^Де лежать гроші/), { target: { value: "envelope" } });
    fireEvent.change(select(/^Рахунок/), { target: { value: ACC_SAVE } });
    fireEvent.change(field(/^Стартова сума/), { target: { value: "1000" } });
    fireEvent.click(button("Назад"));
    await onStep(0);
    expect(field(/^Назва/)).toHaveProperty("value", "Відпустка в Італії");
    expect((field(/^Цільова сума/) as HTMLInputElement).value).toMatch(/^4\s?000/);
    // Step 2 was visited and is valid: a passed step, pressable.
    expect(steps()[1]!.dataset["state"]).toBe("done");
    fireEvent.click(steps()[1]!);
    await onStep(1);
    expect(select(/^Де лежать гроші/).value).toBe("envelope");
    expect(select(/^Рахунок/).value).toBe(ACC_SAVE);
    expect((field(/^Стартова сума/) as HTMLInputElement).value).toMatch(/^1\s?000/);
    // Step 1 is passed: the «✓» marker and the spoken state, and it stays pressable.
    const passed = steps()[0]!;
    expect(passed.dataset["state"]).toBe("done");
    expect(passed.querySelector(".ws-stepper-mark svg, .ws-stepper-mark [data-icon='check']")).not.toBeNull();
    expect(spoken(passed)).toBe("Крок 1: Основне — заповнено");
    expect(passed.getAttribute("aria-disabled")).toBeNull();
  });

  it("DS-01@PoC AC32: on step 2 «Окремий рахунок цілі» without an account, then «Назад»: step 1 opens, step 2 shows «!», «Створити ціль» is inactive with «Щоб продовжити, заповніть: Рахунок (крок 2)»", async () => {
    const fake = await openNew();
    fireEvent.change(field(/^Назва/), { target: { value: "Новий диван" } });
    fireEvent.change(field(/^Цільова сума/), { target: { value: "1500" } });
    fireEvent.click(button("Далі"));
    await onStep(1);
    fireEvent.change(select(/^Де лежать гроші/), { target: { value: "account" } });
    expect(select(/^Рахунок/).value).toBe("");
    fireEvent.click(button("Назад"));
    await onStep(0);
    const back = steps()[1]!;
    expect(back.dataset["state"]).toBe("error");
    expect(plain(back.querySelector(".ws-stepper-mark")?.textContent)).toBe("!");
    expect(spoken(back)).toBe("Крок 2: Де лежать гроші — є помилка");
    const create = button("Створити ціль");
    expect(create.getAttribute("aria-disabled")).toBe("true");
    expect(reason()).toBe("Щоб продовжити, заповніть: Рахунок (крок 2)");
    expect(plain(document.getElementById(create.getAttribute("aria-describedby")!)?.textContent)).toBe(
      "Щоб продовжити, заповніть: Рахунок (крок 2)",
    );
    fireEvent.click(create);
    expect(fake.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("DS-01@PoC AC30: on step 1 with «Новий диван» and 1 500,00 €, step 2 not opened yet: «Далі» and «Створити ціль» are active, there is no line of explanation, step 2 is «доступний» and opens from the indicator", async () => {
    await openNew();
    fireEvent.change(field(/^Назва/), { target: { value: "Новий диван" } });
    const target = field(/^Цільова сума/) as HTMLInputElement;
    fireEvent.change(target, { target: { value: "1500" } });
    fireEvent.blur(target);
    expect(target.value).toMatch(/^1\s?500,00$/);
    expect(shown().dataset["step"]).toBe("0");
    for (const name of ["Далі", "Створити ціль"]) {
      const b = button(name);
      expect(inactive(b)).toBe(false);
      expect(b.hasAttribute("disabled")).toBe(false);
      expect(b.getAttribute("aria-describedby")).toBeNull();
    }
    // No line: only the empty, hidden slot that keeps the bar in place (DS-01 AC21).
    expect(noLine()).toBe(true);
    expect(dialog().textContent).not.toContain("Щоб продовжити");
    // Step 2 was never opened: «доступний», not «пройдений» — number on surface-300, pressable, not aria-disabled.
    const next = steps()[1]!;
    expect(next.dataset["state"]).toBe("available");
    expect(next.getAttribute("aria-disabled")).toBeNull();
    expect(next.tagName).toBe("BUTTON");
    expect(plain(next.querySelector(".ws-stepper-mark")?.textContent)).toBe("2");
    expect(spoken(next)).not.toMatch(/недоступний|заповнено|помилка|поточний/);
    // The «доступний» look: the number in `ink-muted` on surface-300 (computed colours: e2e/ds01-form-dialog.spec.ts).
    expect(rule('.ws-stepper-step[data-state="available"] .ws-stepper-mark')).toContain(
      "color: var(--ws-ink-muted);",
    );
    expect(rule(".ws-stepper-mark")).toContain("background: var(--ws-surface-300);");
    fireEvent.click(next);
    await onStep(1);
    expect(spoken(steps()[1]!)).toBe("Крок 2: Де лежать гроші — поточний");
    expect(steps()[0]!.dataset["state"]).toBe("done");
  });

  it("DS-01@PoC AC33: «Змінити ціль» with every field valid — clearing «Назва» on step 1 and leaving it makes «Зберегти» and «Далі» inactive with «Щоб продовжити, заповніть: Назва» and step 2 unavailable; typing a name brings «Зберегти» back and step 2 is pressable again", async () => {
    const fake = await openEdit();
    expect(shown().dataset["step"]).toBe("0");
    // Editing: every step is passed and pressable, the main action is «Зберегти», no line of explanation.
    expect(steps()[1]!.dataset["state"]).toBe("done");
    expect(inactive(button("Зберегти"))).toBe(false);
    expect(noLine()).toBe(true);

    const name = field(/^Назва/) as HTMLInputElement;
    expect(name.value).toBe("Новий диван");
    fireEvent.change(name, { target: { value: "" } });
    fireEvent.blur(name);
    for (const label of ["Зберегти", "Далі"]) {
      const b = button(label);
      expect(inactive(b)).toBe(true);
      expect(b.hasAttribute("disabled")).toBe(false);
      expect(plain(document.getElementById(b.getAttribute("aria-describedby")!)?.textContent)).toBe(
        "Щоб продовжити, заповніть: Назва",
      );
    }
    expect(reason()).toBe("Щоб продовжити, заповніть: Назва");
    const locked = steps()[1]!;
    expect(locked.dataset["state"]).toBe("unavailable");
    expect(locked.getAttribute("aria-disabled")).toBe("true");
    expect(spoken(locked)).toContain("ще недоступний");
    fireEvent.click(locked);
    fireEvent.click(button("Далі"));
    fireEvent.click(button("Зберегти"));
    expect(shown().dataset["step"]).toBe("0");
    expect(fake.calls.filter((c) => c.method === "PATCH")).toHaveLength(0);

    fireEvent.change(field(/^Назва/), { target: { value: "Новий диван у вітальню" } });
    expect(inactive(button("Зберегти"))).toBe(false);
    expect(inactive(button("Далі"))).toBe(false);
    expect(noLine()).toBe(true);
    const back = steps()[1]!;
    expect(back.dataset["state"]).toBe("done");
    expect(back.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(back);
    await onStep(1);
  });
});
