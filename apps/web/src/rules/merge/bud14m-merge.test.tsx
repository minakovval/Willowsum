import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import {
  fakeApi,
  plain,
  problem,
  renderAt,
  resetAuthState,
  type Call,
  type Reply,
} from "../../auth/testing.tsx";
import { resetNavigationSession } from "../../routing/session.ts";
import { resetReviewCount } from "../../transactions/reviewCount.ts";
import type { Condition, Rule } from "../api.ts";
import type { MergeGroup } from "./api.ts";
import { markDiffering } from "./differences.ts";

/**
 * BUD-14@main-flows FR 4–FR 6 (AC2, AC4–AC8): «Можна об'єднати: N груп правил», «Переглянути», «Об'єднати», «×» and
 * «Відмінити» on «Правила категорій». The fake API answers as the server does; which rules can be merged, the merged
 * rule and the counts are the server's own integration tests. Synthetic data only.
 */
const PATH = "#/money/transactions/rules";
const FOOD = "00000000-0000-4000-8000-0000000000c1";
const CAFE = "00000000-0000-4000-8000-0000000000c2";
const ruleId = (n: number) => `00000000-0000-4000-8000-0000000000e${n}`;
const MERGE_ID = "00000000-0000-4000-8000-0000000000b1";

const category = (id: string, name: string) => ({
  id,
  groupId: "g1",
  systemKey: null,
  kind: "expense",
  name,
  renamed: false,
  icon: "shapes",
  color: colors["chart-cat-1"].light,
  iconTone: "white",
  essential: null,
  hidden: false,
  deletable: true,
});
const GROUPS = [
  {
    id: "g1",
    systemKey: null,
    kind: "expense",
    name: "Щоденне",
    renamed: false,
    tone: colors["chart-cat-1"].light,
    categories: [category(FOOD, "Продукти"), category(CAFE, "Кафе")],
  },
];

const merchant = (value: string): Condition => ({ field: "merchant", operator: "equals", value });
const oneOf = (values: string[]): Condition => ({
  field: "merchant",
  operator: "oneOf",
  value: values[0]!,
  values,
});

function rule(position: number, conditions: Condition[], categoryId: string): Rule {
  return {
    id: ruleId(position),
    position,
    conditions,
    accountIds: [],
    categoryId,
    enabled: true,
    needsAttention: null,
    appliedCount: 0,
    tags: [],
    origin: null,
  };
}

const group = (over: Partial<MergeGroup> & Pick<MergeGroup, "ruleIds">): MergeGroup => ({
  id: over.ruleIds.join("+"),
  kind: "mergeable",
  keepRuleId: over.ruleIds[0]!,
  resultConditions: [oneOf(["Сільпо", "АТБ", "Novus"])],
  categoryId: FOOD,
  transactionCount: 41,
  ...over,
});

type Handler = Reply | ((call: Call) => Reply | Promise<Reply>);

function api(rules: Rule[], groups: MergeGroup[], over: Record<string, Handler> = {}) {
  const state = { rules: [...rules], groups: [...groups] };
  const fake = fakeApi({
    "GET /v1/category-rules": () => ({ status: 200, body: { items: state.rules } }),
    "GET /v1/categories": { status: 200, body: { groups: GROUPS } },
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    "GET /v1/category-rules/merge-groups": () => ({
      status: 200,
      body: { count: state.groups.length, items: state.groups, truncated: false },
    }),
    ...over,
  });
  return { ...fake, state };
}

const THREE = () => [
  rule(1, [merchant("Сільпо")], FOOD),
  rule(2, [merchant("АТБ")], FOOD),
  rule(3, [merchant("Novus")], FOOD),
];
const THREE_GROUP = () => group({ ruleIds: [ruleId(1), ruleId(2), ruleId(3)] });
const sent = (a: ReturnType<typeof api>, method: string, path: string) =>
  a.calls.filter((c) => c.method === method && c.path === path);

const rowsOf = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll(".rules-merge-rules li > span")].map((row) => plain(row.textContent));
/** The text a person sees: the tooltips (the name of «×») are left out. */
const seen = (dialog: HTMLElement) => {
  const copy = dialog.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[role="tooltip"]').forEach((tip) => tip.remove());
  return plain(copy.textContent);
};
const marked = (dialog: HTMLElement) => [...dialog.querySelectorAll("mark")].map((m) => m.textContent);

vi.setConfig({ testTimeout: 20000 });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  resetReviewCount();
});

describe("BUD-14@main-flows «Можна об'єднати»", () => {
  it("BUD-14@main-flows FR 4, AC2: above the table «Можна об'єднати: 1 група правил» with «Переглянути»; «Об'єднати» sends the group and says «Об'єднано 3 правила»", async () => {
    const a = api(THREE(), [THREE_GROUP()], {
      "POST /v1/category-rules/merge": () => {
        a.state.rules = [rule(1, [oneOf(["Сільпо", "АТБ", "Novus"])], FOOD)];
        a.state.groups = [];
        return {
          status: 200,
          body: { mergeId: MERGE_ID, mergedCount: 3, rule: a.state.rules[0], items: a.state.rules },
        };
      },
    });
    renderAt(PATH, a.client);
    expect(await screen.findByText("Можна об'єднати: 1 група правил")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Переглянути" }));
    const dialog = await screen.findByRole("dialog", { name: "Правила, які можна об'єднати" });
    // The shared part of the condition is written once, as the heading; under it only what differs per rule.
    expect(within(dialog).getByRole("heading", { level: 3 }).textContent).toBe(
      "Стане: Якщо Отримувач / платник — одне з 3 → Продукти",
    );
    expect(rowsOf(dialog)).toEqual(["№ 1 Сільпо", "№ 2 АТБ", "№ 3 Novus"]);
    expect(seen(dialog).split("Отримувач / платник")).toHaveLength(2);
    expect(
      within(dialog).getByRole("button", {
        name: "Об'єднати: Якщо Отримувач / платник — одне з 3: Сільпо, АТБ, Novus",
      }),
    ).toBeTruthy();
    expect(plain(dialog.textContent)).toContain("Зачіпає 41 транзакцію");
    fireEvent.click(within(dialog).getByRole("button", { name: /^Об'єднати:/ }));
    expect(await screen.findByText("Об'єднано 3 правила")).toBeTruthy();
    expect(sent(a, "POST", "/v1/category-rules/merge")[0]!.body).toEqual({
      ruleIds: [ruleId(1), ruleId(2), ruleId(3)],
    });
    // The rules are read again: one rule «одне з 3»; the line and the dialog are gone, no transaction is touched.
    await waitFor(() => expect(screen.queryByText(/Можна об'єднати:/)).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Якщо Отримувач / платник — одне з 3: Сільпо, АТБ, Novus")).toBeTruthy();
  });

  it("BUD-14@main-flows FR 4, AC4: two rules «Отримувач / платник дорівнює Сільпо → Продукти» are shown as a duplicate with «Об'єднати», which keeps one", async () => {
    const a = api(
      [rule(1, [merchant("Сільпо")], FOOD), rule(2, [merchant("Сільпо")], FOOD)],
      [
        group({
          ruleIds: [ruleId(1), ruleId(2)],
          kind: "duplicate",
          resultConditions: [merchant("Сільпо")],
          transactionCount: 12,
        }),
      ],
    );
    renderAt(PATH, a.client);
    fireEvent.click(await screen.findByRole("button", { name: "Переглянути" }));
    const dialog = await screen.findByRole("dialog");
    expect(plain(dialog.textContent)).toContain("Дублікат: та сама умова і та сама категорія");
    expect(plain(dialog.textContent)).toContain("Лишиться: Якщо Отримувач / платник = Сільпо → Продукти");
    // Identical rules are said once, by their number: no repeated condition or result.
    expect(plain(dialog.textContent)).toContain("2 однакові правила: № 1, № 2");
    expect(seen(dialog).split("Сільпо")).toHaveLength(2);
    expect(seen(dialog).split("Продукти")).toHaveLength(2);
    expect(within(dialog).getByRole("button", { name: /^Об'єднати:/ })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: /Лишити/ })).toBeNull();
  });

  it("BUD-14@main-flows FR 4, AC2: only the words that differ between the rules are marked; the words they share are not", async () => {
    const values = ["Крамниця Тест Вокзал — склад", "Крамниця Тест Центр"];
    const a = api(
      [
        rule(
          1,
          [merchant(values[0]!), { field: "description", operator: "contains", value: "оплата" }],
          FOOD,
        ),
        rule(
          2,
          [merchant(values[1]!), { field: "description", operator: "contains", value: "Оплата" }],
          FOOD,
        ),
      ],
      [
        group({
          ruleIds: [ruleId(1), ruleId(2)],
          resultConditions: [oneOf(values), { field: "description", operator: "contains", value: "оплата" }],
        }),
      ],
    );
    renderAt(PATH, a.client);
    fireEvent.click(await screen.findByRole("button", { name: "Переглянути" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { level: 3 }).textContent).toBe(
      "Стане: Якщо Отримувач / платник — одне з 2 · опис містить «оплата» → Продукти",
    );
    expect(rowsOf(dialog)).toEqual(["№ 1 Крамниця Тест Вокзал — склад", "№ 2 Крамниця Тест Центр"]);
    expect(marked(dialog)).toEqual(["Вокзал — склад", "Центр"]);
  });

  it("BUD-14@main-flows FR 4: the groups are one list, not cards, and no group has a primary button", async () => {
    const a = api(THREE(), [THREE_GROUP()]);
    renderAt(PATH, a.client);
    fireEvent.click(await screen.findByRole("button", { name: "Переглянути" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.querySelector(".ws-card")).toBeNull();
    expect(dialog.querySelector(".ws-button-primary")).toBeNull();
  });

  it("BUD-14@main-flows FR 4, AC5: a conflict shows both rules with their categories; choosing one sends it as the one that stays", async () => {
    const a = api(
      [rule(1, [merchant("Сільпо")], FOOD), rule(2, [merchant("Сільпо")], CAFE)],
      [
        group({
          ruleIds: [ruleId(1), ruleId(2)],
          kind: "conflict",
          keepRuleId: null,
          categoryId: null,
          resultConditions: [merchant("Сільпо")],
        }),
      ],
      {
        "POST /v1/category-rules/merge": () => {
          a.state.rules = [rule(2, [merchant("Сільпо")], CAFE)];
          a.state.groups = [];
          return {
            status: 200,
            body: { mergeId: MERGE_ID, mergedCount: 2, rule: a.state.rules[0], items: a.state.rules },
          };
        },
      },
    );
    renderAt(PATH, a.client);
    fireEvent.click(await screen.findByRole("button", { name: "Переглянути" }));
    const dialog = await screen.findByRole("dialog");
    expect(plain(dialog.textContent)).toContain("Конфлікт: та сама умова, різні категорії");
    expect(within(dialog).getByRole("heading", { level: 3 }).textContent).toBe(
      "Якщо Отримувач / платник = Сільпо",
    );
    expect(rowsOf(dialog)).toEqual(["№ 1 → Продукти", "№ 2 → Кафе"]);
    expect(marked(dialog)).toEqual(["Продукти", "Кафе"]);
    expect(within(dialog).queryByRole("button", { name: /^Об'єднати/ })).toBeNull();
    // What happens to the other rule is said once; the name of each button starts with its visible label (WCAG 2.5.3).
    expect(within(dialog).getByText("Друге правило видалимо.")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Лишити це правило: № 1, Продукти" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Лишити це правило: № 2, Кафе" }));
    expect(await screen.findByText("Об'єднано 2 правила")).toBeTruthy();
    expect(sent(a, "POST", "/v1/category-rules/merge")[0]!.body).toEqual({
      ruleIds: [ruleId(1), ruleId(2)],
      keepRuleId: ruleId(2),
    });
  });

  it("BUD-14@main-flows FR 5, AC6: «×» closes the group: it goes from the dialog and the line, and the server is told which rules", async () => {
    const a = api(THREE(), [THREE_GROUP()], {
      "POST /v1/category-rules/merge-groups/dismiss": () => {
        a.state.groups = [];
        return { status: 200, body: { dismissed: true } };
      },
    });
    renderAt(PATH, a.client);
    fireEvent.click(await screen.findByRole("button", { name: "Переглянути" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /^Не пропонувати цю групу/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText(/Можна об'єднати:/)).toBeNull();
    expect(sent(a, "POST", "/v1/category-rules/merge-groups/dismiss")[0]!.body).toEqual({
      ruleIds: [ruleId(1), ruleId(2), ruleId(3)],
    });
  });

  it("BUD-14@main-flows FR 6, AC7: «Відмінити» in «Об'єднано 3 правила» brings the separate rules back", async () => {
    const a = api(THREE(), [THREE_GROUP()], {
      "POST /v1/category-rules/merge": () => {
        a.state.rules = [rule(1, [oneOf(["Сільпо", "АТБ", "Novus"])], FOOD)];
        a.state.groups = [];
        return {
          status: 200,
          body: { mergeId: MERGE_ID, mergedCount: 3, rule: a.state.rules[0], items: a.state.rules },
        };
      },
      [`POST /v1/category-rules/merges/${MERGE_ID}/undo`]: () => {
        a.state.rules = THREE();
        a.state.groups = [THREE_GROUP()];
        return { status: 200, body: { items: a.state.rules } };
      },
    });
    renderAt(PATH, a.client);
    fireEvent.click(await screen.findByRole("button", { name: "Переглянути" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /^Об'єднати:/ }));
    await screen.findByText("Об'єднано 3 правила");
    fireEvent.click(await screen.findByRole("button", { name: "Відмінити" }));
    expect(await screen.findByText("Об'єднання відмінено: правила повернуто")).toBeTruthy();
    expect(sent(a, "POST", `/v1/category-rules/merges/${MERGE_ID}/undo`)).toHaveLength(1);
    await waitFor(() => {
      const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
      expect(rows.map((r) => plain(r.textContent))).toEqual([
        expect.stringContaining("Якщо Отримувач / платник = Сільпо"),
        expect.stringContaining("Якщо Отримувач / платник = АТБ"),
        expect.stringContaining("Якщо Отримувач / платник = Novus"),
      ]);
    });
    expect(await screen.findByText("Можна об'єднати: 1 група правил")).toBeTruthy();
  });

  it("BUD-14@main-flows FR 6: a refused «Відмінити» (the rules changed since) says so and changes nothing", async () => {
    const a = api(THREE(), [THREE_GROUP()], {
      "POST /v1/category-rules/merge": () => {
        a.state.groups = [];
        return {
          status: 200,
          body: { mergeId: MERGE_ID, mergedCount: 3, rule: a.state.rules[0], items: a.state.rules },
        };
      },
      [`POST /v1/category-rules/merges/${MERGE_ID}/undo`]: problem(409, "RULE_MERGE_CHANGED"),
    });
    renderAt(PATH, a.client);
    fireEvent.click(await screen.findByRole("button", { name: "Переглянути" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /^Об'єднати:/ }));
    await screen.findByText("Об'єднано 3 правила");
    fireEvent.click(await screen.findByRole("button", { name: "Відмінити" }));
    expect(await screen.findByText("Правила вже змінилися, об'єднання не відмінено")).toBeTruthy();
  });

  it("BUD-14@main-flows FR 4: a conflict of three rules says that the other rules are deleted", async () => {
    const a = api(
      [
        rule(1, [merchant("Сільпо")], FOOD),
        rule(2, [merchant("Сільпо")], CAFE),
        rule(3, [merchant("Сільпо")], CAFE),
      ],
      [
        group({
          ruleIds: [ruleId(1), ruleId(2), ruleId(3)],
          kind: "conflict",
          keepRuleId: null,
          categoryId: null,
          resultConditions: [merchant("Сільпо")],
        }),
      ],
    );
    renderAt(PATH, a.client);
    fireEvent.click(await screen.findByRole("button", { name: "Переглянути" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Решту правил видалимо.")).toBeTruthy();
    expect(within(dialog).queryByText("Друге правило видалимо.")).toBeNull();
  });

  it("BUD-14@main-flows FR 4: a refused merge says so inside the group whose button was pressed, announced, with the error icon; stale (RULE_MERGE_CHANGED) and other refusals differ", async () => {
    let code = "RULE_MERGE_CHANGED";
    const rules = [...THREE(), rule(4, [merchant("Кіоск")], CAFE), rule(5, [merchant("Ятка")], CAFE)];
    const second = group({ ruleIds: [ruleId(4), ruleId(5)], categoryId: CAFE });
    const a = api(rules, [THREE_GROUP(), second], {
      "POST /v1/category-rules/merge": () => problem(code === "RULE_MERGE_CHANGED" ? 409 : 500, code),
    });
    renderAt(PATH, a.client);
    fireEvent.click(await screen.findByRole("button", { name: "Переглянути" }));
    const dialog = await screen.findByRole("dialog");
    const groups = () => [...dialog.querySelectorAll<HTMLElement>(".rules-merge-group")];
    const press = () => fireEvent.click(within(groups()[1]!).getByRole("button", { name: /^Об'єднати:/ }));
    press();
    const stale = await within(groups()[1]!).findByRole("alert");
    expect(plain(stale.textContent)).toBe(
      "Помилка. Не вдалося об'єднати: правила змінилися. Перегляньте список ще раз.",
    );
    expect(stale.querySelector("svg")).toBeTruthy();
    expect(within(dialog).getAllByRole("alert")).toHaveLength(1);
    code = "INTERNAL";
    press();
    await waitFor(() =>
      expect(plain(within(groups()[1]!).getByRole("alert").textContent)).toBe(
        "Помилка. Не вдалося об'єднати правила. Спробуйте ще раз.",
      ),
    );
    expect(within(dialog).getAllByRole("alert")).toHaveLength(1);
    expect(screen.queryByText("Об'єднано 2 правила")).toBeNull();
  });

  it("BUD-14@main-flows FR 4: when the group of a stale merge is gone on re-reading, the error stays in the dialog", async () => {
    const a = api(THREE(), [THREE_GROUP()], {
      "POST /v1/category-rules/merge": () => {
        a.state.rules = [...THREE()];
        a.state.groups = [];
        return problem(409, "RULE_MERGE_CHANGED");
      },
    });
    renderAt(PATH, a.client);
    fireEvent.click(await screen.findByRole("button", { name: "Переглянути" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /^Об'єднати:/ }));
    await waitFor(() => expect(dialog.querySelector(".rules-merge-group")).toBeNull());
    expect(plain(within(dialog).getByRole("alert").textContent)).toBe(
      "Помилка. Не вдалося об'єднати: правила змінилися. Перегляньте список ще раз.",
    );
  });

  it("BUD-14@main-flows FR 5: a refused «×» says so in its group", async () => {
    const a = api(THREE(), [THREE_GROUP()], {
      "POST /v1/category-rules/merge-groups/dismiss": problem(500, "INTERNAL"),
    });
    renderAt(PATH, a.client);
    fireEvent.click(await screen.findByRole("button", { name: "Переглянути" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /^Не пропонувати цю групу/ }));
    const alert = await within(dialog.querySelector<HTMLElement>(".rules-merge-group")!).findByRole("alert");
    expect(plain(alert.textContent)).toBe("Помилка. Не вдалося прибрати групу. Спробуйте ще раз.");
  });

  it("BUD-14@main-flows AC8: no group from the server (UBER and BOLT with «містить») — no line above the table", async () => {
    const a = api(
      [
        rule(1, [{ field: "description", operator: "contains", value: "UBER" }], FOOD),
        rule(2, [{ field: "description", operator: "contains", value: "BOLT" }], FOOD),
      ],
      [],
    );
    renderAt(PATH, a.client);
    await screen.findByRole("table");
    await waitFor(() => expect(sent(a, "GET", "/v1/category-rules/merge-groups")).toHaveLength(1));
    expect(screen.queryByText(/Можна об'єднати:/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Переглянути" })).toBeNull();
  });

  it("BUD-14@main-flows FR 4: a failed read of the groups leaves the table as it is, with no line", async () => {
    const a = api(THREE(), [], { "GET /v1/category-rules/merge-groups": problem(500, "INTERNAL") });
    renderAt(PATH, a.client);
    await screen.findByRole("table");
    await waitFor(() => expect(sent(a, "GET", "/v1/category-rules/merge-groups")).toHaveLength(1));
    expect(screen.queryByText(/Можна об'єднати:/)).toBeNull();
  });

  it("BUD-14@main-flows FR 4: 5 groups read «Можна об'єднати: 5 груп правил»", async () => {
    const rules = Array.from({ length: 10 }, (_, i) => rule(i + 1, [merchant(`Мерчант ${i}`)], FOOD));
    const groups = [0, 1, 2, 3, 4].map((i) => group({ ruleIds: [ruleId(i * 2 + 1), ruleId(i * 2 + 2)] }));
    // Rule ids ending in «10» are not valid in the helper's pattern, the fixtures stay within the first nine.
    renderAt(PATH, api(rules.slice(0, 9), groups).client);
    expect(await screen.findByText("Можна об'єднати: 5 груп правил")).toBeTruthy();
  });
});

describe("BUD-14@main-flows FR 4 (ux-guide 1.11): the words that differ", () => {
  const differing = (texts: string[]) =>
    markDiffering(texts).map((parts) => parts.filter((p) => p.differs).map((p) => p.text));

  it("a beginning or an end that only some values share is not marked; a value with nothing in common is marked whole", () => {
    expect(
      differing([
        "Крамниця Тест, вул. Садова, Київ",
        "Крамниця Тест, вул. Вокзальна, Київ",
        "Ятка біля мосту",
      ]),
    ).toEqual([["Садова,"], ["Вокзальна,"], ["Ятка біля мосту"]]);
    expect(differing(["Садова крамниця Тест", "Вокзальна крамниця Тест", "Ятка"])).toEqual([
      ["Садова"],
      ["Вокзальна"],
      ["Ятка"],
    ]);
  });

  it("a lone dash stays in a mark only between two words that differ", () => {
    expect(differing(["Крамниця Садова — склад", "Крамниця Вокзальна — склад"])).toEqual([
      ["Садова"],
      ["Вокзальна"],
    ]);
    expect(differing(["Крамниця Вокзал — склад", "Крамниця Центр"])).toEqual([["Вокзал — склад"], ["Центр"]]);
  });

  it("whole words only; equal values do not hide what differs from the third", () => {
    expect(differing(["Крамниця Садова", "Крамниця Садовий"])).toEqual([["Садова"], ["Садовий"]]);
    expect(differing(["Крамниця Садова", "крамниця садова", "Крамниця Вокзальна", "Ятка"])).toEqual([
      ["Садова"],
      ["садова"],
      ["Вокзальна"],
      ["Ятка"],
    ]);
  });
});
