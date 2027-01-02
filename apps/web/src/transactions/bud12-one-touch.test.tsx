import { act, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { colors, HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, plain, problem, resetAuthState, type Reply } from "../auth/testing.tsx";
import { resetTracked } from "./bulk.ts";
import { ReviewQueue } from "./ReviewQueue.tsx";
import { resetReviewCount } from "./reviewCount.ts";

/**
 * BUD-12@poc FR 14, FR 6: the category buttons of a row of «Отримувачі / платники» — which ones, what a press does
 * when something is slow or fails, and where the focus goes. Only `ReviewQueue` is rendered, with a fake API.
 * Synthetic data only.
 */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FOOD = id(1);
const HOME = id(2);
const FUEL = id(3);
const HIDDEN = id(4);
const UNKNOWN = id(5);
const NAMES: Record<string, string> = {
  [FOOD]: "Продукти",
  [HOME]: "Дім",
  [FUEL]: "Пальне",
  [HIDDEN]: "Старе",
};

const group = (key: string, name: string, over: Record<string, unknown> = {}) => ({
  id: key,
  count: 2,
  counterparty: name.toUpperCase(),
  merchant: { id: id(90), initials: name[0]!, intermediary: false, name },
  mixedCategories: false,
  oldest: "2026-10-01",
  suggestedCategoryId: FOOD,
  totals: [{ amount: "-10.00", currency: "EUR" }],
  ...over,
});

const ruleRun = (over: Record<string, unknown> = {}) => ({
  id: "run1",
  status: "completed",
  rule: { id: "r1", created: true, removed: null },
  categoryId: FOOD,
  confirmed: 2,
  categorized: 2,
  restored: null,
  notRestored: null,
  createdAt: "2026-12-11T10:00:00Z",
  undo: { available: true, until: "2099-01-01T00:00:00Z" },
  ...over,
});

const report = (action: string) => ({
  id: action === "transactions.set-category" ? "b1" : "b2",
  action,
  status: "completed",
  total: 2,
  processed: 2,
  changed: 2,
  skipped: [],
  undo: { available: true, until: "2099-01-01T00:00:00Z" },
});

const suggestions = (categoryIds: string[]): Reply => ({
  status: 200,
  body: { merchant: null, suggestion: null, top: { categoryIds }, merchants: [], truncated: false },
});

/** Two merchants, «Сільпо» and «Uber»; a group leaves the queue once it is remembered or confirmed. */
function space(over: Parameters<typeof fakeApi>[0] = {}, first: Record<string, unknown> = {}) {
  const state = { groups: [group("g-a", "Сільпо", first), group("g-b", "Uber")] };
  const leave = () => {
    state.groups = state.groups.slice(1);
  };
  const api = fakeApi({
    "GET /v1/categories": {
      status: 200,
      body: {
        groups: [
          {
            id: "grp",
            systemKey: null,
            kind: "expense",
            name: "Витрати",
            renamed: false,
            tone: colors["chart-cat-1"].light,
            categories: Object.entries(NAMES).map(([key, name]) => ({
              id: key,
              groupId: "grp",
              systemKey: null,
              kind: "expense",
              name,
              renamed: false,
              icon: "budget",
              color: colors["chart-cat-1"].light,
              iconTone: "white",
              essential: null,
              hidden: key === HIDDEN,
              deletable: true,
            })),
          },
        ],
      },
    },
    "GET /v1/accounts": { status: 200, body: { items: [] } },
    "GET /v1/transaction-review": () => ({ status: 200, body: { count: state.groups.length * 2 } }),
    "GET /v1/transaction-review/merchant-groups": () => ({
      status: 200,
      body: {
        count: state.groups.length,
        items: state.groups,
        page: 1,
        pageSize: 100,
        transactionCount: state.groups.length * 2,
        truncated: false,
        ungrouped: { count: 0, totals: [] },
      },
    }),
    "GET /v1/transaction-review/merchant-groups/g-a/transactions": {
      status: 200,
      body: { items: [id(11), id(12)], nextCursor: null },
    },
    ...Object.fromEntries(
      [id(11), id(12)].map((tx) => [
        `GET /v1/transactions/${tx}`,
        {
          status: 200 as const,
          body: {
            id: tx,
            accountId: id(70),
            amount: { amount: "-5.00", currency: "EUR" },
            type: "expense",
            date: "2026-10-01",
            counterparty: "Кава",
            description: null,
            status: "posted",
            source: "import",
            hidden: false,
            split: null,
            transfer: null,
            mergedInto: null,
            mergedDuplicates: [],
            note: null,
            tags: [],
            review: "queued",
            version: 1,
            recordedAt: "2026-10-30T09:14:00Z",
          },
        },
      ]),
    ),
    "GET /v1/category-suggestions": suggestions([]),
    "POST /v1/transaction-review/merchant-groups/g-a/remember": () => {
      leave();
      return { status: 201, body: ruleRun() };
    },
    ...over,
  });
  return { api, state, leave };
}

const open = (api: ReturnType<typeof fakeApi>) =>
  render(
    <I18nProvider initialLocale="uk">
      <HideAmountsProvider initialHidden={false}>
        <AuthApiProvider value={api.client}>
          <h1 tabIndex={-1}>Розбір</h1>
          <ReviewQueue />
        </AuthApiProvider>
      </HideAmountsProvider>
    </I18nProvider>,
  );

const button = (name: string) => screen.findByRole("button", { name });
const press = async (name: string) => {
  const b = await button(name);
  await act(async () => b.click());
};
/** The names of the category buttons of the row of «Сільпо», in the order shown. */
const choices = () =>
  screen
    .queryAllByRole("button", { name: / для «Сільпо»$/ })
    .map((b) => b.getAttribute("aria-label")!.replace(" для «Сільпо»", ""))
    .filter((n) => n !== "Інша категорія");
const toast = () => {
  const copy = document.querySelector(".ws-toast")?.cloneNode(true) as HTMLElement | undefined;
  copy?.querySelectorAll("button").forEach((b) => b.remove());
  return copy ? plain(copy.textContent) : null;
};
const posts = (api: ReturnType<typeof fakeApi>, path: string) =>
  api.calls.filter((c) => c.method === "POST" && c.path === path);
const REMEMBER = "/v1/transaction-review/merchant-groups/g-a/remember";
const undoButton = () => screen.getByRole("button", { name: "Відмінити" });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetTracked();
  resetReviewCount();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("BUD-12@poc FR 14: the category buttons of a row", () => {
  it("BUD-12@poc FR 14: the suggestion first, then the most used; no more than two, no duplicate, no hidden or unknown category", async () => {
    const { api } = space({
      "GET /v1/category-suggestions": suggestions([HIDDEN, UNKNOWN, FOOD, FUEL, HOME]),
    });
    open(api);
    await button("Пальне для «Сільпо»");
    expect(choices()).toEqual(["Продукти", "Пальне"]);
  });

  it("BUD-12@poc FR 14: when the read of the most used categories fails, the row keeps the suggestion and «Інша категорія», and a press works", async () => {
    const { api } = space({ "GET /v1/category-suggestions": { status: 500, body: {} } });
    open(api);
    await button("Продукти для «Сільпо»");
    await button("Інша категорія для «Сільпо»");
    await act(async () => {});
    expect(choices()).toEqual(["Продукти"]);
    await press("Продукти для «Сільпо»");
    expect(posts(api, REMEMBER)).toHaveLength(1);
  });

  it("BUD-12@poc FR 14: while the most used categories are read the row works, and what comes goes after the suggestion", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { api } = space({
      "GET /v1/category-suggestions": async () => {
        await gate;
        return suggestions([FUEL]);
      },
    });
    open(api);
    const first = await button("Продукти для «Сільпо»");
    expect(first.getAttribute("aria-disabled")).not.toBe("true");
    expect(choices()).toEqual(["Продукти"]);
    await act(async () => release());
    await button("Пальне для «Сільпо»");
    // The button under the pointer is the same one, with the same category.
    expect(screen.getByRole("button", { name: "Продукти для «Сільпо»" })).toBe(first);
    expect(choices()).toEqual(["Продукти", "Пальне"]);
  });

  it("BUD-12@poc FR 14: a group without a suggestion and without used categories has «Інша категорія» alone", async () => {
    const { api } = space({}, { suggestedCategoryId: null });
    open(api);
    await button("Інша категорія для «Сільпо»");
    await act(async () => {});
    expect(choices()).toEqual([]);
  });
});

describe("BUD-12@poc FR 14, FR 6: a press", () => {
  it("BUD-12@poc FR 14: while one press is in flight the buttons of every row are off and nothing else is sent", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { api, leave } = space({
      [`POST ${REMEMBER}`]: async () => {
        await gate;
        leave();
        return { status: 201, body: ruleRun() };
      },
    });
    open(api);
    await press("Продукти для «Сільпо»");
    const other = await button("Продукти для «Uber»");
    expect(other.getAttribute("aria-disabled")).toBe("true");
    const dialog = screen.getByRole("button", { name: "Інша категорія для «Uber»" });
    expect(dialog.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      other.click();
      dialog.click();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => release());
    await waitFor(() => expect(other.getAttribute("aria-disabled")).not.toBe("true"));
    expect(api.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("BUD-12@poc FR 14: after the row leaves, the focus goes to the next row", async () => {
    const { api } = space();
    open(api);
    const b = await button("Продукти для «Сільпо»");
    b.focus();
    await act(async () => b.click());
    await waitFor(() =>
      // The next row's name, not a button of it: a second Enter decides nothing.
      expect(document.activeElement).toBe(screen.getByText("Uber").closest(".review-group-name")),
    );
  });

  it("BUD-12@poc FR 14: at the limit of rules the category is saved and confirmed without a rule, the toast says so, and «Відмінити» takes back both", async () => {
    const s = space({
      [`POST ${REMEMBER}`]: problem(409, "LIMIT_REACHED"),
      "POST /v1/bulk-actions": (call) => {
        const { action } = call.body as { action: string };
        if (action === "transactions.confirm-category") s.leave();
        return { status: 201, body: report(action) };
      },
      "POST /v1/bulk-actions/b1/undo": {
        status: 200,
        body: { ...report("transactions.set-category"), status: "undone" },
      },
      "POST /v1/bulk-actions/b2/undo": {
        status: 200,
        body: { ...report("transactions.confirm-category"), status: "undone" },
      },
    });
    open(s.api);
    // Another category than the suggested one: it is set and then confirmed.
    await press("Інша категорія для «Сільпо»");
    const dialog = await screen.findByRole("dialog", { name: "Змінити категорію" });
    act(() => {
      screen.getByRole("button", { name: /^Категорія/ }).click();
    });
    await act(async () => screen.getAllByRole("option", { name: "Дім" })[0]!.click());
    expect(dialog.isConnected).toBe(false);
    await waitFor(() => expect(toast()).toContain("але правило не створено"));
    await act(async () => undoButton().click());
    await waitFor(() => {
      expect(posts(s.api, "/v1/bulk-actions/b2/undo")).toHaveLength(1);
      expect(posts(s.api, "/v1/bulk-actions/b1/undo")).toHaveLength(1);
    });
  });

  it("BUD-12@poc FR 14: when the category is saved but the confirmation fails, the message says exactly that and the queue is read again", async () => {
    const { api } = space(
      {
        "POST /v1/bulk-actions": (call) => {
          const { action } = call.body as { action: string };
          return action === "transactions.set-category"
            ? { status: 201, body: report(action) }
            : { status: 500, body: {} };
        },
      },
      { mixedCategories: true },
    );
    open(api);
    // One flag off: the press goes by the bulk actions.
    await press("Розгорнути групу «Сільпо»");
    const [flag] = await screen.findAllByRole("checkbox", { name: /^Підтвердити разом з групою/ });
    act(() => flag!.click());
    const reads = () => api.calls.filter((c) => c.path === "/v1/transaction-review/merchant-groups").length;
    const before = reads();
    await press("Продукти для «Сільпо»");
    await waitFor(() =>
      expect(toast()).toContain("Категорію «Продукти» записано, але підтверджено не все. Перевірте чергу"),
    );
    expect(reads()).toBeGreaterThan(before);
    expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull();
  });

  it("BUD-12@poc FR 14: closing a row forgets the flags switched off, so the next press takes the whole group", async () => {
    const { api } = space();
    open(api);
    await press("Розгорнути групу «Сільпо»");
    const [flag] = await screen.findAllByRole("checkbox", { name: /^Підтвердити разом з групою/ });
    act(() => flag!.click());
    await press("Згорнути групу «Сільпо»");
    await press("Продукти для «Сільпо»");
    expect(posts(api, REMEMBER)).toHaveLength(1);
    expect(posts(api, "/v1/bulk-actions")).toHaveLength(0);
  });

  it("BUD-12@poc FR 6: «Відмінити» after a press that used a rule that existed does not say the rule is removed", async () => {
    const existing = { id: "r1", created: false, removed: null };
    const s = space({
      [`POST ${REMEMBER}`]: { status: 201, body: ruleRun({ rule: existing }) },
      "POST /v1/transaction-review/rule-runs/run1/undo": {
        status: 200,
        body: ruleRun({
          status: "undone",
          restored: 2,
          notRestored: 0,
          rule: { ...existing, removed: false },
        }),
      },
    });
    open(s.api);
    await press("Продукти для «Сільпо»");
    await waitFor(() => expect(toast()).toContain("Запам’ятано"));
    await act(async () => undoButton().click());
    await waitFor(() => expect(toast()).toBe("Відмінено: 2 транзакцій знову в черзі"));
  });
});
