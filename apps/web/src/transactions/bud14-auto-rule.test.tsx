import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { colors, HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, plain, resetAuthState, type Reply, problem } from "../auth/testing.tsx";
import { announceAutoRule } from "./autoRule.ts";
import { AutoRuleToast } from "./AutoRuleToast.tsx";
import { resetTracked } from "./bulk.ts";
import { ReviewQueue } from "./ReviewQueue.tsx";
import { resetReviewCount } from "./reviewCount.ts";
import { Card } from "./TransactionDetailPage.tsx";
import type { DetailData } from "./detail.ts";

/**
 * BUD-14@poc FR 20: the message of a rule made by a manual change — «Створено правило», «Відмінити» — in the transaction
 * details and in «До розбору», with the fake API. Synthetic data only.
 */
const TX = "00000000-0000-4000-8000-0000000000aa";
const HOME = "00000000-0000-4000-8000-0000000000c2";
const FOOD = "00000000-0000-4000-8000-0000000000c1";
const RULE = "00000000-0000-4000-8000-0000000000e1";

const cat = (id: string, name: string) => ({
  id,
  groupId: "g1",
  systemKey: null,
  kind: "expense",
  name,
  renamed: false,
  icon: "budget",
  color: colors["chart-cat-1"].light,
  iconTone: "white",
  essential: null,
  hidden: false,
  deletable: true,
});
const CATEGORIES: Reply = {
  status: 200,
  body: {
    groups: [
      {
        id: "g1",
        systemKey: null,
        kind: "expense",
        name: "Витрати",
        renamed: false,
        tone: colors["chart-cat-1"].light,
        categories: [cat(HOME, "Дім"), cat(FOOD, "Продукти")],
      },
    ],
  },
};

const made = (result: "created" | "updated" = "created", merchant = "Сільпо") => ({
  result,
  ruleId: RULE,
  change: {
    version: 3,
    merchant,
    categoryId: FOOD,
    previousCategoryId: result === "updated" ? HOME : null,
    previousEnabled: result === "updated" ? true : null,
  },
});

const item = {
  id: TX,
  accountId: "00000000-0000-4000-8000-000000000001",
  amount: { amount: "-240.00", currency: "EUR" },
  type: "expense",
  date: "2026-10-01",
  counterparty: "Сільпо",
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
};

const put = (autoRule?: unknown): Reply => ({
  status: 200,
  body: { transactionId: TX, categoryId: FOOD, source: "manual", ...(autoRule ? { autoRule } : {}) },
});

const toastText = () => {
  const toast = document.querySelector(".ws-toast");
  if (!toast) return null;
  const copy = toast.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("button").forEach((b) => b.remove());
  return plain(copy.textContent);
};
const undoButton = () =>
  within(document.querySelector<HTMLElement>(".ws-toast")!).getByRole("button", { name: "Відмінити" });
const calls = (api: ReturnType<typeof fakeApi>, method: string, path: string) =>
  api.calls.filter((c) => c.method === method && c.path === path);
const pick = async (name: RegExp) => {
  const dialog = await screen.findByRole("dialog", { name: "Змінити категорію" });
  const trigger = await waitFor(() => {
    const b = dialog.querySelector<HTMLElement>("button[aria-haspopup]");
    expect(b).toBeTruthy();
    return b!;
  });
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("option", { name }));
  return dialog;
};

vi.setConfig({ testTimeout: 20000 });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetTracked();
  resetReviewCount();
  announceAutoRule(null);
});

const wrap = (api: ReturnType<typeof fakeApi>, children: React.ReactNode) =>
  render(
    <I18nProvider initialLocale="uk">
      <HideAmountsProvider initialHidden={false}>
        <AuthApiProvider value={api.client}>
          <h1>Сторінка</h1>
          {children}
        </AuthApiProvider>
      </HideAmountsProvider>
    </I18nProvider>,
  );

describe("BUD-14@poc FR 20: the transaction details", () => {
  const detail = {
    transaction: { ...item, review: null },
    category: { name: "Дім", tone: 1 },
    categoryId: HOME,
    categorySource: "dictionary",
    account: "Поточний ··4417",
    possibleDuplicate: false,
    names: new Map(),
    splitCategories: [],
    rulesOn: true,
  } as unknown as DetailData;

  async function save(autoRule: unknown, over: Record<string, Reply> = {}) {
    const api = fakeApi({
      "GET /v1/categories": CATEGORIES,
      "GET /v1/category-rules": { status: 200, body: { items: [], hasFileCategories: false } },
      [`PUT /v1/transactions/${TX}/category`]: put(autoRule),
      ...over,
    });
    wrap(
      api,
      <>
        <Card data={detail} reload={() => undefined} replace={() => undefined} />
        <AutoRuleToast />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Змінити категорію" }));
    const dialog = await pick(/Продукти/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    return api;
  }

  it("BUD-14@poc AC27, AC31: «Створено правило: Сільпо → Продукти» is announced; «Відмінити» deletes that version of the rule and says the category stayed", async () => {
    const api = await save(made(), {
      [`DELETE /v1/category-rules/${RULE}`]: { status: 200, body: { deleted: true } },
    });
    expect(toastText()).toBe("Створено правило: Сільпо → Продукти");
    expect(document.querySelector(".ws-toast")!.closest("[role=status], [aria-live]")).toBeTruthy();
    fireEvent.click(undoButton());
    await waitFor(() => expect(toastText()).toBe("Правило відмінено, категорію транзакції не змінено"));
    expect(calls(api, "DELETE", `/v1/category-rules/${RULE}`)).toHaveLength(1);
    expect(calls(api, "PUT", `/v1/transactions/${TX}/category`)).toHaveLength(1);
  });

  it("BUD-14@poc AC28, AC31: a changed rule says «Правило змінено»; «Відмінити» puts the category of the rule back", async () => {
    const api = await save(made("updated"), {
      [`PATCH /v1/category-rules/${RULE}`]: { status: 200, body: {} },
    });
    expect(toastText()).toBe("Правило змінено: Сільпо → Продукти");
    fireEvent.click(undoButton());
    await waitFor(() => expect(toastText()).toBe("Зміну правила відмінено, категорію транзакції не змінено"));
    expect(calls(api, "PATCH", `/v1/category-rules/${RULE}`)[0]!.body).toEqual({
      ifVersion: 3,
      categoryId: HOME,
      enabled: true,
    });
  });

  it("BUD-14@poc AC31: a rule edited since is not touched — the message says where to check it", async () => {
    await save(made(), {
      [`DELETE /v1/category-rules/${RULE}`]: { status: 409, body: { code: "VERSION_CONFLICT" } },
    });
    fireEvent.click(undoButton());
    await waitFor(() => expect(toastText()).toContain("Правило не відмінено"));
  });

  it("BUD-14@poc AC33: at the largest number of rules the category is saved and the message says no rule was made", async () => {
    await save({ result: "limit", ruleId: null, change: null });
    expect(toastText()).toContain("Категорію збережено, але правило не створено");
    expect(
      within(document.querySelector<HTMLElement>(".ws-toast")!).queryByRole("button", { name: "Відмінити" }),
    ).toBeNull();
  });

  it("BUD-14@poc AC29: nothing to say when the server made no rule", async () => {
    await save({ result: "none", ruleId: null, change: null });
    expect(toastText()).toBeNull();
  });

  async function open(rules: readonly unknown[] = [], over: Record<string, Reply> = {}) {
    const api = fakeApi({
      "GET /v1/categories": CATEGORIES,
      "GET /v1/category-rules": { status: 200, body: { items: rules, hasFileCategories: false } },
      "POST /v1/category-rules/matches": {
        status: 200,
        body: { count: 2, applicable: 2, totals: [], items: [], truncated: false },
      },
      ...over,
    });
    wrap(api, <Card data={detail} reload={() => undefined} replace={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Змінити категорію" }));
    return api;
  }
  const HINT = /Нові транзакції «Сільпо» отримуватимуть цю категорію: правило створиться чи зміниться саме/;

  it("BUD-14@poc FR 20: the dialog says a rule will be made only once another category is chosen", async () => {
    await open();
    await screen.findByRole("checkbox", { name: /уже розібран/ });
    expect(screen.queryByText(HINT)).toBeNull();
    await pick(/Продукти/);
    expect(await screen.findByText(HINT)).toBeTruthy();
  });

  it("BUD-14@poc FR 20, AC30: with the merchant's rule switched off the dialog promises no rule", async () => {
    await open([
      {
        id: RULE,
        conditions: [{ field: "merchant", operator: "equals", value: "Сільпо" }],
        accountIds: [],
        enabled: false,
      },
    ]);
    await pick(/Продукти/);
    await waitFor(() =>
      expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /уже розібран/ }).disabled).toBe(false),
    );
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it("BUD-14@poc FR 20: after a failed save «Зберегти» can be pressed again", async () => {
    await open([], { [`PUT /v1/transactions/${TX}/category`]: { status: 500, body: {} } });
    const dialog = await pick(/Продукти/);
    const button = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Зберегти" });
    fireEvent.click(button);
    await within(dialog).findByRole("alert");
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("BUD-14@poc FR 20: a rule «Переказ» of the merchant is not its category rule, even when switched off", async () => {
    const TRANSFER = "00000000-0000-4000-8000-0000000000c5";
    const categories = JSON.parse(JSON.stringify(CATEGORIES)) as {
      status: 200;
      body: { groups: unknown[] };
    };
    categories.body.groups.push({
      id: "g2",
      systemKey: null,
      kind: "service",
      name: "Службові",
      renamed: false,
      tone: colors["chart-cat-1"].light,
      categories: [{ ...cat(TRANSFER, "Переказ"), groupId: "g2", kind: "service", systemKey: "transfer" }],
    });
    const conditions = [{ field: "merchant", operator: "contains", value: "Сільпо" }];
    const api = await open([{ id: RULE, conditions, categoryId: TRANSFER, accountIds: [], enabled: false }], {
      "GET /v1/categories": categories,
    });
    await pick(/Продукти/);
    expect(await screen.findByText(HINT)).toBeTruthy();
    expect(calls(api, "POST", "/v1/category-rules/matches")[0]!.body).toEqual({
      conditions: [{ field: "merchant", operator: "equals", value: "Сільпо" }],
    });
  });

  it("BUD-14@poc FR 20: with no name of the merchant known here the server is still asked for its rule", async () => {
    const api = fakeApi({
      "GET /v1/categories": CATEGORIES,
      [`PUT /v1/transactions/${TX}/category`]: put(),
    });
    const nameless = { ...detail, transaction: { ...detail.transaction, counterparty: null } };
    wrap(api, <Card data={nameless} reload={() => undefined} replace={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Змінити категорію" }));
    fireEvent.click(within(await pick(/Продукти/)).getByRole("button", { name: "Зберегти" }));
    await waitFor(() =>
      expect(calls(api, "PUT", `/v1/transactions/${TX}/category`).map((c) => c.body)).toEqual([
        { categoryId: FOOD, merchantRule: "auto" },
      ]),
    );
  });

  it("BUD-14@poc FR 20: a long merchant is cut to 40 characters with «…» in the message", async () => {
    const long = "Крамниця господарчих та садових товарів біля вокзалу номер сім";
    await save(made("created", long));
    expect(toastText()).toBe(`Створено правило: ${long.slice(0, 40).trimEnd()}… → Продукти`);
  });
});

describe("BUD-14@poc AC32: the category of «До розбору»: a card's pencil, a group's button", () => {
  const TX2 = "00000000-0000-4000-8000-0000000000ab";
  const group = {
    id: "g-silpo",
    count: 2,
    counterparty: "СІЛЬПО",
    merchant: {
      id: "00000000-0000-4000-8000-0000000d0001",
      initials: "С",
      intermediary: false,
      name: "Сільпо",
    },
    mixedCategories: false,
    oldest: "2026-10-01",
    suggestedCategoryId: HOME,
    totals: [{ amount: "-100.00", currency: "EUR" }],
  };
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
  const REMEMBER = "/v1/transaction-review/merchant-groups/g-silpo/remember";
  const UNDO_RUN = "/v1/transaction-review/rule-runs/run1/undo";
  /** The server's answer to a press on a category: one action that makes the rule and confirms the group. */
  const run = (categoryId: string, over: Record<string, unknown> = {}) => ({
    id: "run1",
    status: "completed",
    rule: { id: RULE, created: true, removed: null },
    categoryId,
    confirmed: 2,
    categorized: 2,
    restored: null,
    notRestored: null,
    createdAt: "2026-12-11T10:00:00Z",
    undo: { available: true, until: "2099-01-01T00:00:00Z" },
    ...over,
  });
  const undone = (removed: boolean) => ({
    status: 200,
    body: run(FOOD, {
      status: "undone",
      restored: 2,
      notRestored: 0,
      rule: { id: RULE, created: true, removed },
    }),
  });
  /** No rule at the limit of rules: the server changes nothing. */
  const atLimit = { [`POST ${REMEMBER}`]: problem(409, "LIMIT_REACHED") };

  function groups(over: Parameters<typeof fakeApi>[0] = {}) {
    return fakeApi({
      "GET /v1/categories": CATEGORIES,
      "GET /v1/accounts": { status: 200, body: { items: [] } },
      "GET /v1/transaction-review": { status: 200, body: { count: 2 } },
      "GET /v1/transaction-review/merchant-groups": {
        status: 200,
        body: {
          count: 1,
          items: [group],
          page: 1,
          pageSize: 100,
          transactionCount: 2,
          truncated: false,
          ungrouped: { count: 0, totals: [] },
        },
      },
      "GET /v1/transaction-review/merchant-groups/g-silpo/transactions": {
        status: 200,
        body: { items: [TX, TX2], nextCursor: null },
      },
      "POST /v1/bulk-actions": (call) => ({
        status: 201,
        body: report((call.body as { action: string }).action),
      }),
      "POST /v1/bulk-actions/b1/undo": {
        status: 200,
        body: {
          ...report("transactions.set-category"),
          status: "undone",
          undo: { available: false, until: null, notRestored: 0 },
        },
      },
      "POST /v1/bulk-actions/b2/undo": {
        status: 200,
        body: {
          ...report("transactions.confirm-category"),
          status: "undone",
          undo: { available: false, until: null, notRestored: 0 },
        },
      },
      [`GET /v1/transactions/${TX}`]: { status: 200, body: item },
      [`GET /v1/transactions/${TX2}`]: { status: 200, body: { ...item, id: TX2 } },
      // The second button of the row: the most used category of the description.
      "GET /v1/category-suggestions": {
        status: 200,
        body: {
          merchant: null,
          suggestion: null,
          top: { categoryIds: [FOOD] },
          merchants: [],
          truncated: false,
        },
      },
      [`POST ${REMEMBER}`]: (call) => ({
        status: 201,
        body: run((call.body as { categoryId: string }).categoryId),
      }),
      [`POST ${UNDO_RUN}`]: undone(true),
      ...over,
    });
  }

  const choice = (category: string) => screen.findByRole("button", { name: `${category} для «Сільпо»` });
  const press = async (category = "Продукти") => fireEvent.click(await choice(category));
  /** Opens the group and switches off the flag of its first transaction. */
  const switchOneOff = async () => {
    fireEvent.click(await screen.findByRole("button", { name: /Сільпо/, expanded: false }));
    const [first] = await screen.findAllByRole("checkbox", { name: /^Підтвердити разом з групою/ });
    fireEvent.click(first!);
  };

  const undo = async (expected: string) => {
    await waitFor(() => expect(toastText()).toContain(expected));
    fireEvent.click(undoButton());
  };

  it("BUD-14@poc AC32: a failed «Відмінити» of a group leaves the rule and says so", async () => {
    const api = groups({ [`POST ${UNDO_RUN}`]: { status: 500, body: {} } });
    wrap(api, <ReviewQueue />);
    await press();
    await waitFor(() => expect(toastText()).toContain("Запам’ятано"));
    fireEvent.click(undoButton());
    await waitFor(() => expect(toastText()).toContain("Дію не виконано"));
    expect(calls(api, "POST", UNDO_RUN)).toHaveLength(1);
    expect(calls(api, "DELETE", `/v1/category-rules/${RULE}`)).toHaveLength(0);
  });

  it("BUD-14@poc AC33: a group whose confirmation failed still says the rule was not made at the limit", async () => {
    const api = groups({
      ...atLimit,
      "POST /v1/bulk-actions": (call) => {
        const { action } = call.body as { action: string };
        return action === "transactions.set-category"
          ? { status: 201, body: report(action) }
          : { status: 500, body: {} };
      },
    });
    wrap(api, <ReviewQueue />);
    await press();
    await waitFor(() => expect(toastText()).toContain("але правило не створено"));
    // The half that worked is told as it is (FR 14).
    expect(toastText()).toContain("Категорію «Продукти» записано, але підтверджено не все");
  });

  it("BUD-14@poc AC33: a card whose confirmation failed still says the rule was not made at the limit", async () => {
    const api = fakeApi({
      "GET /v1/categories": CATEGORIES,
      "GET /v1/accounts": { status: 200, body: { items: [] } },
      "GET /v1/transaction-review": { status: 200, body: { count: 1 } },
      "GET /v1/transaction-review/merchant-groups": { status: 404, body: { code: "FEATURE_DISABLED" } },
      "GET /v1/transactions": {
        status: 200,
        body: { items: [{ ...item, category: null }], nextCursor: null },
      },
      [`GET /v1/transactions/${TX}/category`]: {
        status: 200,
        body: { transactionId: TX, categoryId: HOME, source: "dictionary" },
      },
      [`PUT /v1/transactions/${TX}/category`]: put({
        result: "limit",
        ruleId: null,
        change: null,
      }) as Exclude<Reply, "network">,
      [`POST /v1/transactions/${TX}/review/confirm`]: { status: 500, body: {} },
    });
    wrap(api, <ReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "Змінити категорію" }));
    await pick(/Продукти/);
    await waitFor(() => expect(toastText()).toContain("але правило не створено"));
  });

  it("BUD-14@poc AC32: a group — one rule for its merchant, one message and one «Відмінити» that takes back both", async () => {
    const api = groups();
    wrap(api, <ReviewQueue />);
    await press();
    await waitFor(() => expect(toastText()).toContain("Запам’ятано: Сільпо → Продукти"));
    expect(toastText()).toContain("Підтверджено 2 транзакц");
    expect(document.querySelectorAll(".ws-toast")).toHaveLength(1);
    expect(calls(api, "POST", REMEMBER)).toHaveLength(1);
    fireEvent.click(undoButton());
    await waitFor(() => expect(toastText()).toContain("правило прибрано"));
    expect(calls(api, "POST", UNDO_RUN)).toHaveLength(1);
  });

  it("BUD-14@poc AC32: a press on the suggested category of a group makes the rule with it", async () => {
    const api = groups();
    wrap(api, <ReviewQueue />);
    await press("Дім");
    await waitFor(() => expect(toastText()).toContain("Запам’ятано: Сільпо → Дім"));
    expect(calls(api, "POST", REMEMBER).map((c) => c.body)).toEqual([{ categoryId: HOME }]);
  });

  it("BUD-14@poc AC32: a press on a group with a flag off asks for no rule", async () => {
    const api = groups();
    wrap(api, <ReviewQueue />);
    await switchOneOff();
    await press("Дім");
    await waitFor(() => expect(toastText()).toContain("Категорію підтверджено"));
    expect(toastText()).not.toContain("правило");
    expect(calls(api, "POST", "/v1/bulk-actions")).toHaveLength(1);
    expect(calls(api, "POST", REMEMBER)).toHaveLength(0);
  });

  it("BUD-14@poc AC32: a press on a group with different categories and a flag off asks for no rule", async () => {
    const api = groups({
      "GET /v1/transaction-review/merchant-groups": {
        status: 200,
        body: {
          count: 1,
          items: [{ ...group, mixedCategories: true }],
          page: 1,
          pageSize: 100,
          transactionCount: 2,
          truncated: false,
          ungrouped: { count: 0, totals: [] },
        },
      },
    });
    wrap(api, <ReviewQueue />);
    await switchOneOff();
    await press("Дім");
    await waitFor(() => expect(toastText()).toContain("Категорію підтверджено"));
    expect(calls(api, "POST", "/v1/bulk-actions")).toHaveLength(2);
    expect(calls(api, "POST", REMEMBER)).toHaveLength(0);
  });

  it("BUD-14@poc AC32: a group whose press failed makes neither the rule nor a confirmation", async () => {
    const api = groups({ [`POST ${REMEMBER}`]: { status: 500, body: {} } });
    wrap(api, <ReviewQueue />);
    await press();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(document.querySelector(".ws-toast")).toBeNull();
    expect(calls(api, "POST", "/v1/bulk-actions")).toHaveLength(0);
  });

  it("BUD-14@poc AC33: a group confirmed at the limit of rules says no rule was made", async () => {
    const api = groups(atLimit);
    wrap(api, <ReviewQueue />);
    await press();
    await waitFor(() => expect(toastText()).toContain("але правило не створено"));
    expect(toastText()).toContain("Категорію підтверджено");
  });

  it("BUD-14@poc AC31: a group whose rule could not be undone says so", async () => {
    const api = groups({ [`POST ${UNDO_RUN}`]: undone(false) });
    wrap(api, <ReviewQueue />);
    await press();
    await undo("Запам’ятано");
    await waitFor(() => expect(toastText()).toContain("Правило не відмінено"));
  });

  it("BUD-14@poc FR 20: a category created in the pencil is named in the message", async () => {
    const NEW = "00000000-0000-4000-8000-0000000000c9";
    let created = false;
    const card = { ...item, category: null };
    const rule = { ...made(), change: { ...made().change, categoryId: NEW } };
    const api = fakeApi({
      "GET /v1/categories": () => {
        const c = JSON.parse(JSON.stringify(CATEGORIES)) as {
          status: 200;
          body: { groups: { categories: unknown[] }[] };
        };
        if (created) c.body.groups[0]!.categories.push(cat(NEW, "Нова"));
        return c;
      },
      "POST /v1/categories": () => {
        created = true;
        return { status: 201, body: cat(NEW, "Нова") };
      },
      "GET /v1/accounts": { status: 200, body: { items: [] } },
      "GET /v1/transaction-review": { status: 200, body: { count: 1 } },
      "GET /v1/transaction-review/merchant-groups": { status: 404, body: { code: "FEATURE_DISABLED" } },
      "GET /v1/transactions": { status: 200, body: { items: [card], nextCursor: null } },
      [`GET /v1/transactions/${TX}/category`]: {
        status: 200,
        body: { transactionId: TX, categoryId: HOME, source: "dictionary" },
      },
      [`PUT /v1/transactions/${TX}/category`]: {
        status: 200,
        body: { transactionId: TX, categoryId: NEW, source: "manual", autoRule: rule },
      },
      [`POST /v1/transactions/${TX}/review/confirm`]: { status: 200, body: { ...item, version: 2 } },
    });
    wrap(api, <ReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "Змінити категорію" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await waitFor(() => dialog.querySelector<HTMLElement>("button[aria-haspopup]")!));
    fireEvent.click(await screen.findByText(/Нова категорія/));
    const form = await screen.findByRole("dialog");
    fireEvent.change(within(form).getAllByRole("textbox")[0]!, { target: { value: "Нова" } });
    fireEvent.click(within(form).getByRole("button", { name: /Створити|Зберегти|Додати/ }));
    await waitFor(() => expect(toastText()).toContain("Створено правило"));
    expect(toastText()).toContain("Сільпо → Нова");
  });
});
