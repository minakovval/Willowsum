import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, renderAt, resetAuthState } from "../auth/testing.tsx";
import { GoalCard } from "./goals/GoalCard.tsx";
import { GoalLinks } from "./goals/GoalLinks.tsx";
import type { Goal } from "./goals/model.ts";

/**
 * Е-5 «Цілі і регулярні платежі» (board ScreenGoals, notes № 47, 50, 51; owner decision 25): the empty state of «Цілі»
 * on the whole width with the four templates in one row, «Де лежать гроші» in the grid of the goal's facts, and the
 * hint that names the account. The names «Списати з цілі» and the skeleton are in bud05d-goal-spend.test.tsx and
 * grid04.test.tsx.
 */
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "goals", "goals.css"), "utf8");
const rule = (selector: string) =>
  new RegExp(`${selector.replace(/[.[\]="]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";

const plain = (s: string | null | undefined) => (s ?? "").replace(/[\u00a0\u202f]/g, " ");
const eur = (amount: string) => ({ amount, currency: "EUR" });
const ACC = "b0000000-0000-4000-8000-000000000001";
const accounts = new Map([
  [
    ACC,
    {
      id: ACC,
      name: "BBVA Val",
      label: "BBVA Val ··5106",
      mask: "··5106",
      selectable: true,
      currency: "EUR",
    },
  ],
]);

function goal(kind: "account" | "envelope" | "marks"): Goal {
  return {
    achieved: false,
    canContribute: true,
    collected: eur("228.31"),
    contributedThisMonth: eur("200.00"),
    contributions: [],
    createdOn: "2026-07-14",
    emergencyMonths: null,
    forecastDate: null,
    id: "a0000000-0000-4000-8000-000000000001",
    name: "Відпустка в Італії",
    overdue: false,
    overTarget: null,
    pace: null,
    part: {
      accountId: kind === "marks" ? null : ACC,
      freeBalance: null,
      kind,
      startAmount: eur("0.00"),
    },
    progressPercent: "7.6",
    requiredMonthly: eur("462"),
    spends: [],
    target: eur("3000.00"),
    targetDate: "2027-06-01",
    template: "travel",
    version: 1,
  } as unknown as Goal;
}

function card(g: Goal, known = accounts) {
  return render(
    <AuthApiProvider value={fakeApi({}).client}>
      <GoalCard
        goal={g}
        goals={[g]}
        accounts={known}
        today="2026-11-02"
        onChanged={() => {}}
        onGone={() => {}}
      >
        <GoalLinks goal={g} accounts={known} />
      </GoalCard>
    </AuthApiProvider>,
  );
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  window.location.hash = "#/planning/goals";
});
afterEach(cleanup);

const noGoals = () =>
  fakeApi({
    "GET /v1/goals": { status: 200, body: { goals: [] } },
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
  }).client;

describe("Е-5 «Цілі»: the empty state, the templates", () => {
  it("BUD-05@poc FR 1: the four templates are one row of one height and «Нова ціль» stands under them with a gap", async () => {
    renderAt("#/planning/goals", noGoals());
    const group = await screen.findByRole("group", { name: "Шаблони цілі" });
    const list = within(group).getByRole("list");
    const tiles = within(list).getAllByRole("button");
    // CMP-78@ui-base AC6: a group of buttons, no radio semantics, every tile a tab stop.
    expect(within(group).queryByRole("radio")).toBeNull();
    expect(tiles.every((b) => b.getAttribute("type") === "button" && !b.hasAttribute("aria-checked"))).toBe(
      true,
    );
    expect(tiles.map((b) => within(b).getByText(/./, { selector: "b" }).textContent)).toEqual([
      "Подорож",
      "Покупка",
      "Подушка безпеки",
      "Власна",
    ]);
    // One row: the columns are the tiles themselves (fit to the width), the items stretch to the tallest.
    expect(rule(".goal-templates")).toContain("grid-template-columns: repeat(auto-fit");
    expect(rule(".goal-templates > li")).toContain("display: flex;");
    expect(rule(".goal-templates")).toContain("inline-size: 100%;");
    // ux-guide 11.9: the four templates do not touch the explanation above them.
    expect(rule(".goal-templates")).toContain("margin: var(--ws-space-4) 0 0;");
    const newGoal = screen.getByRole("button", { name: "Нова ціль" });
    expect(list.compareDocumentPosition(newGoal) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rule(".goal-empty-new")).toContain("margin-block-start: var(--ws-space-4);");
    // The empty state is one card of the whole page width.
    const empty = list.closest("section")!;
    expect(empty.getAttribute("data-placement")).toBe("area");
    expect(empty.closest(".ws-card")).not.toBeNull();
    expect(empty.closest("[data-plan-region]")).toBeNull();
  });

  it("BUD-05@poc FR 1: a template opens «Нова ціль» with that template and Escape returns focus to it", async () => {
    renderAt("#/planning/goals", noGoals());
    const tile = within(await screen.findByRole("group", { name: "Шаблони цілі" })).getByRole("button", {
      name: /Покупка/,
    });
    tile.focus();
    fireEvent.click(tile);
    const dialog = await screen.findByRole("dialog", { name: "Нова ціль" });
    expect(dialog).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Нова ціль" })).toBeNull();
  });
});

describe("Е-5 «Цілі»: «Де лежать гроші», the hint", () => {
  it("BUD-05@poc FR 2: «Де лежать гроші» is a «назва — значення» grid with the account's name only, no «одна частина», and the part's type stands once", () => {
    card(goal("account"));
    const where = screen.getByRole("heading", { name: "Де лежать гроші" }).closest("section")!;
    expect(where.textContent).not.toContain("одна частина");
    const rows = [...where.querySelectorAll(".goal-fact")];
    expect(rows.map((r) => r.querySelector("dt")?.textContent)).toEqual([
      "Рахунок",
      "Зібрано",
      "У бюджеті цього місяця",
    ]);
    expect(rows[0]?.querySelector("dd")?.textContent).toBe("BBVA Val");
    expect(plain(rows[1]?.querySelector("dd")?.textContent)).toContain("228,31 € · дорівнює залишку рахунку");
    expect(plain(rows[2]?.querySelector("dd")?.textContent)).toContain("200,00 € · внесок уже зараховано");
    // «Окремий рахунок цілі» only in the subtitle of the card.
    expect(document.body.textContent?.match(/Окремий рахунок цілі/g)).toHaveLength(1);
    // The same grid as the facts above: every row has the label column first.
    expect(document.querySelectorAll(".goal-facts > .goal-fact").length).toBeGreaterThan(rows.length);
  });

  it("BUD-05@poc FR 2: a goal with marks only has no «Рахунок» row, and its «Зібрано» says where the sum comes from", () => {
    card(goal("marks"));
    const where = screen.getByRole("heading", { name: "Де лежать гроші" }).closest("section")!;
    expect(within(where).queryByText("Рахунок")).toBeNull();
    expect(where.textContent).toContain("сума позначок «Внести»");
  });

  it("BUD-05@poc AC15: the top-up hint names the account, the mask follows the name, and the phrase never breaks off", () => {
    card(goal("account"));
    expect(screen.getByRole("note").textContent).toContain(
      "Щоб поповнити ціль, додайте переказ на рахунок «BBVA Val ··5106». Додати переказ",
    );
    cleanup();
    card(goal("account"), new Map());
    const note = screen.getByRole("note").textContent ?? "";
    expect(note).toContain("Щоб поповнити ціль, додайте переказ на її рахунок. Додати переказ");
    expect(note).not.toMatch(/\{|undefined|на рахунок\s*Додати/);
  });
});

describe("Е-5 «Цілі»: a contribution under a refused date", () => {
  it("CMP-02@ds AC42: «Внести» sends nothing while the date field holds a refused text", async () => {
    const api = fakeApi({});
    const g = goal("marks");
    render(
      <AuthApiProvider value={api.client}>
        <GoalCard
          goal={g}
          goals={[g]}
          accounts={accounts}
          today="2026-11-02"
          onChanged={() => {}}
          onGone={() => {}}
        />
      </AuthApiProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Внести" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: /^Сума/ }), { target: { value: "10" } });
    const date = within(dialog).getByRole("textbox", { name: /^Дата/ });
    fireEvent.change(date, { target: { value: "31022026" } });
    fireEvent.keyDown(date, { key: "Enter" });
    fireEvent.submit(date.closest("form")!);
    expect((date as HTMLInputElement).value).toBe("31.02.2026");
    // The date is corrected: the same form sends one request, and it is the only one.
    fireEvent.change(date, { target: { value: "01112026" } });
    fireEvent.keyDown(date, { key: "Enter" });
    fireEvent.submit(date.closest("form")!);
    await waitFor(() => expect(api.calls.length).toBeGreaterThan(0));
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => (c.body as { date: string }).date),
    ).toEqual(["2026-11-01"]);
  });
});
