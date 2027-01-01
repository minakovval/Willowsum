import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { colors, HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, resetAuthState, type Reply } from "../auth/testing.tsx";
import { Card } from "./TransactionDetailPage.tsx";
import type { DetailData } from "./detail.ts";

/**
 * BUD-01@main-flows FR 3, AC6 (the box in the details; the server part is #1892): «Змінити й у N уже розібраних» in
 * S-047 applies the new rule to the past. Only the card of the detail is rendered, with the fake API. Synthetic data only.
 */
const TX = "00000000-0000-4000-8000-0000000000aa";
const HOME = "00000000-0000-4000-8000-0000000000c2";
const FOOD = "00000000-0000-4000-8000-0000000000c1";
const RULE = "00000000-0000-4000-8000-0000000000e1";
const RUN = "00000000-0000-4000-8000-0000000000f1";

function detail(over: Partial<DetailData> = {}): DetailData {
  return {
    transaction: {
      id: TX,
      accountId: "00000000-0000-4000-8000-000000000001",
      amount: { amount: "-240.00", currency: "EUR" },
      type: "expense",
      date: "2026-03-01",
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
      review: null,
      version: 1,
      recordedAt: "2026-03-01T09:14:00Z",
    },
    category: { name: "Дім", tone: 1 },
    categoryId: HOME,
    categorySource: "dictionary",
    account: "Поточний ··4417",
    possibleDuplicate: false,
    names: new Map(),
    splitCategories: [
      { id: HOME, name: "Дім", kind: "expense" },
      { id: FOOD, name: "Продукти", kind: "expense" },
      { id: "00000000-0000-4000-8000-0000000000c3", name: "Зарплата", kind: "income" },
    ],
    rulesOn: true,
    ...over,
  } as unknown as DetailData;
}

const run = {
  id: RUN,
  ruleId: RULE,
  status: "completed",
  background: false,
  derivationId: null,
  count: 14,
  processed: 14,
  changed: 14,
  skipped: { manual: 0, unchanged: 0, unavailable: 0 },
  truncated: false,
  undo: { available: true, until: "2026-12-06T10:00:00Z", restored: 0, notRestored: 0 },
  createdAt: "2026-11-29T10:00:00Z",
};

/** What the server says it did with the merchant's rule (BUD-14@poc FR 20). */
const AUTO = {
  result: "created",
  ruleId: RULE,
  change: {
    version: 1,
    merchant: "Сільпо",
    categoryId: FOOD,
    previousCategoryId: null,
    previousEnabled: null,
  },
};

const cat = (id: string, name: string, kind: string) => ({
  id,
  groupId: "g1",
  systemKey: null,
  kind,
  name,
  renamed: false,
  icon: "budget",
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
    name: "Витрати",
    renamed: false,
    tone: colors["chart-cat-1"].light,
    categories: [cat(HOME, "Дім", "expense"), cat(FOOD, "Продукти", "expense")],
  },
];

function show(data: DetailData, over: Parameters<typeof fakeApi>[0] = {}) {
  const fake = fakeApi({
    [`PUT /v1/transactions/${TX}/category`]: {
      status: 200,
      body: { transactionId: TX, categoryId: FOOD, source: "manual", autoRule: AUTO },
    },
    "GET /v1/category-rules": { status: 200, body: { items: [], hasFileCategories: false } },
    [`GET /v1/transactions/${TX}/merchant`]: {
      status: 200,
      body: {
        transactionId: TX,
        channel: null,
        joinedFrom: null,
        originalDescription: "Сільпо",
        merchant: {
          id: "00000000-0000-4000-8000-0000000000b1",
          initials: "С",
          intermediary: false,
          mergedInto: null,
          name: "Сільпо",
        },
      },
    },
    "GET /v1/categories": { status: 200, body: { groups: GROUPS } },
    "POST /v1/category-rules/matches": {
      status: 200,
      body: { count: 15, applicable: 15, totals: [], items: [], truncated: false },
    },
    "POST /v1/category-rules": { status: 201, body: { id: RULE, duplicateOf: null } },
    [`POST /v1/category-rules/${RULE}/apply`]: { status: 201, body: run },
    ...over,
  });
  const reload = vi.fn();
  render(
    <I18nProvider initialLocale="uk">
      <HideAmountsProvider>
        <AuthApiProvider value={fake.client}>
          <Card data={data} reload={reload} replace={() => undefined} />
        </AuthApiProvider>
      </HideAmountsProvider>
    </I18nProvider>,
  );
  return { fake, reload };
}

const sent = (fake: ReturnType<typeof fakeApi>, method: string, path: string) =>
  fake.calls.filter((c) => c.method === method && c.path === path);

vi.setConfig({ testTimeout: 20000 });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

const openDialog = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Змінити категорію" }));
  return screen.findByRole("dialog", { name: "Змінити категорію" });
};
const trigger = async (dialog: HTMLElement) =>
  waitFor(() => {
    const b = dialog.querySelector<HTMLElement>("button[aria-haspopup]");
    expect(b).toBeTruthy();
    return b!;
  });
const pickFood = async (dialog: HTMLElement) => {
  fireEvent.click(await trigger(dialog));
  fireEvent.click(await screen.findByRole("option", { name: /Продукти/ }));
};

const box = (dialog: HTMLElement) =>
  within(dialog).getByRole("checkbox", { name: /Змінити й у .*\sуже розібран/ }) as HTMLInputElement;
const ready = (dialog: HTMLElement) => waitFor(() => expect(box(dialog).disabled).toBe(false));

describe("BUD-01@main-flows FR 3: «Змінити й у N уже розібраних»", () => {
  it("BUD-01@main-flows FR 3: the box says how many other transactions of the merchant there are (15 match, one is this), counted with the condition of the rule, and is off until ticked", async () => {
    const { fake } = show(detail());
    const dialog = await openDialog();
    await pickFood(dialog);
    await waitFor(() =>
      expect(box(dialog).labels![0]!.textContent).toMatch(/Змінити й у 14\sуже розібраних/),
    );
    expect(sent(fake, "POST", "/v1/category-rules/matches")[0]!.body).toEqual({
      conditions: [{ field: "merchant", operator: "equals", value: "Сільпо" }],
    });
    expect(box(dialog).checked).toBe(false);
    fireEvent.click(box(dialog));
    expect(box(dialog).checked).toBe(true);
  });

  it("BUD-01@main-flows FR 3: a merchant whose own rule says «містить» — N is counted with that rule's condition", async () => {
    const conditions = [{ field: "merchant", operator: "contains", value: "Сільпо" }];
    const { fake } = show(detail(), {
      "GET /v1/category-rules": {
        status: 200,
        body: { items: [{ id: RULE, conditions, accountIds: [], enabled: true }], hasFileCategories: false },
      },
    });
    const dialog = await openDialog();
    await ready(dialog);
    expect(sent(fake, "POST", "/v1/category-rules/matches")[0]!.body).toEqual({ conditions });
  });

  it("BUD-01@main-flows AC6 (box in the details): with the box on, the category is set on this transaction with the merchant's rule, and the rule is applied to the past — in that order", async () => {
    const { fake, reload } = show(detail());
    const dialog = await openDialog();
    await pickFood(dialog);
    await ready(dialog);
    fireEvent.click(box(dialog));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(sent(fake, "PUT", `/v1/transactions/${TX}/category`)[0]!.body).toEqual({
      categoryId: FOOD,
      merchantRule: "always",
    });
    const order = fake.calls
      .map((c) => `${c.method} ${c.path}`)
      .filter((c) => !c.includes("matches") && !c.startsWith("GET"));
    expect(order).toEqual([`PUT /v1/transactions/${TX}/category`, `POST /v1/category-rules/${RULE}/apply`]);
  });

  it("BUD-01@main-flows FR 3: a save without the box does not touch the past — the rule is made, not applied", async () => {
    const { fake, reload } = show(detail());
    const dialog = await openDialog();
    await pickFood(dialog);
    await ready(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(sent(fake, "PUT", `/v1/transactions/${TX}/category`)[0]!.body).toEqual({
      categoryId: FOOD,
      merchantRule: "auto",
    });
    expect(sent(fake, "POST", `/v1/category-rules/${RULE}/apply`)).toHaveLength(0);
  });

  it("BUD-01@main-flows FR 3: when the rule cannot be applied to the past the category and the rule stay saved, the dialog says so and closing it reloads", async () => {
    const { fake, reload } = show(detail(), { [`POST /v1/category-rules/${RULE}/apply`]: { status: 500 } });
    const dialog = await openDialog();
    await pickFood(dialog);
    await ready(dialog);
    fireEvent.click(box(dialog));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    expect(
      await within(dialog).findByText(
        "Категорію й правило збережено, але правило не застосовано до минулих транзакцій. Застосуйте його в «Правила категорій».",
      ),
    ).toBeTruthy();
    expect(sent(fake, "PUT", `/v1/transactions/${TX}/category`)).toHaveLength(1);
    expect(reload).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("button", { name: "Зберегти" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });

  it("BUD-01@main-flows AC6 (box in the details): N counts only what the run changes — of the 14 others of the merchant, 9 «з файлу» stay, so the box says 5", async () => {
    show(detail(), {
      "POST /v1/category-rules/matches": {
        status: 200,
        body: { count: 15, applicable: 6, totals: [], items: [], truncated: false },
      },
    });
    const dialog = await openDialog();
    await pickFood(dialog);
    await waitFor(() => expect(box(dialog).labels![0]!.textContent).toMatch(/Змінити й у 5\sуже розібраних/));
  });

  it("BUD-01@main-flows FR 3: a transaction whose own category is «вручну» is not in `applicable`, so nothing is taken off it", async () => {
    show(detail({ categorySource: "manual" } as Partial<DetailData>), {
      "POST /v1/category-rules/matches": {
        status: 200,
        body: { count: 15, applicable: 5, totals: [], items: [], truncated: false },
      },
    });
    const dialog = await openDialog();
    await pickFood(dialog);
    await waitFor(() => expect(box(dialog).labels![0]!.textContent).toMatch(/Змінити й у 5\sуже розібраних/));
  });

  it("BUD-01@main-flows FR 3: while the count is not known (the request failed) the box stays off", async () => {
    show(detail(), { "POST /v1/category-rules/matches": { status: 500 } });
    const dialog = await openDialog();
    await pickFood(dialog);
    expect(box(dialog).disabled).toBe(true);
    expect(box(dialog).labels![0]!.textContent).toMatch(/…/);
  });
});

const REPEAT = "00000000-0000-4000-8000-0000000000c9";
type Row = { id: string; date: string; categoryId: string | null; text?: string };
const item = (r: Row) => ({
  transactionId: r.id,
  accountId: "00000000-0000-4000-8000-000000000001",
  date: r.date,
  amount: { amount: "-18.50", currency: "PLN" },
  counterparty: "Сільпо",
  bankDescription: r.text ?? null,
  categoryId: r.categoryId,
});
const found = (categories: [string | null, number][], rows: Row[] = []): Reply => {
  const n = categories.reduce((sum, [, count]) => sum + count, 0);
  return {
    status: 200,
    body: {
      count: n + 1,
      applicable: n + 1,
      applicableCategories: categories.map(([categoryId, count]) => ({ categoryId, count })),
      totals: [],
      items: rows.map(item),
      truncated: false,
    },
  };
};
const ROWS: Row[] = [
  { id: "00000000-0000-4000-8000-000000000101", date: "2026-02-20", categoryId: HOME, text: "Покупка 0042" },
  { id: "00000000-0000-4000-8000-000000000102", date: "2026-02-11", categoryId: null },
  { id: "00000000-0000-4000-8000-000000000103", date: "2026-02-02", categoryId: FOOD },
];
const MATCHES = "POST /v1/category-rules/matches";
const summary = async (dialog: HTMLElement) =>
  within(await within(dialog).findByRole("list", { name: "Зараз у них такі категорії:" }))
    .getAllByRole("listitem")
    .map((li) => li.textContent);
const rowsOf = (dialog: HTMLElement) =>
  within(within(dialog).getByRole("region", { name: "Вже розібрані транзакції" })).getAllByRole("listitem");
const showList = async (dialog: HTMLElement) =>
  fireEvent.click(await within(dialog).findByRole("button", { name: "Показати ці транзакції" }));

describe("BUD-01@main-flows FR 3: what the N already sorted transactions are", () => {
  it("BUD-01@main-flows FR 3: the dialog asks for the others than this transaction; the summary counts their categories, largest first, «Без категорії» included, without the box ticked, and adds up to N", async () => {
    let query = "";
    show(detail(), {
      [MATCHES]: (_call, url) => {
        query = url.search;
        return found([
          [HOME, 2],
          [null, 1],
          [FOOD, 4],
        ]) as Exclude<Reply, "network">;
      },
    });
    const dialog = await openDialog();
    expect(await summary(dialog)).toEqual(["Продукти · 4", "Дім · 2", "Без категорії · 1"]);
    expect(query).toBe(`?otherThan=${TX}`);
    expect(box(dialog).labels![0]!.textContent).toMatch(/Змінити й у 7\sуже розібраних транзакціях «Сільпо»/);
    expect(box(dialog).checked).toBe(false);
    expect(
      within(dialog).getByText(
        "Без цієї позначки правило діятиме лише на нові транзакції. Категорії, поставлені вручну або з файлу, не зміняться.",
      ),
    ).toBeTruthy();
  });

  it("BUD-01@main-flows FR 3: more than five categories — the four largest and «ще K категорій», which shows the rest", async () => {
    show(detail(), {
      [MATCHES]: found([
        [HOME, 6],
        [FOOD, 5],
        [null, 4],
        ["x1", 3],
        ["x2", 2],
        ["x3", 1],
      ]),
    });
    const dialog = await openDialog();
    expect(await summary(dialog)).toHaveLength(5);
    fireEvent.click(within(dialog).getByRole("button", { name: /ще 2\s+категорії/ }));
    expect(await summary(dialog)).toHaveLength(7);
    expect(within(dialog).getByRole("button", { name: "Менше" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("BUD-01@main-flows FR 3: the list has date, text, amount and category; «було → стане» only with the box on, none on a row already in the chosen category", async () => {
    show(detail(), {
      [MATCHES]: found(
        [
          [HOME, 1],
          [null, 1],
          [FOOD, 1],
        ],
        ROWS,
      ),
    });
    const dialog = await openDialog();
    await showList(dialog);
    const before = rowsOf(dialog);
    expect(before).toHaveLength(3);
    expect(before[0]!.textContent).toMatch(/Сільпо.*18,50.*Покупка 0042.*20.*Дім/);
    expect(before[1]!.textContent).toMatch(/Без категорії/);
    expect(before.flatMap((li) => [...li.querySelectorAll("ins")])).toHaveLength(0);
    await pickFood(dialog);
    expect(rowsOf(dialog).flatMap((li) => [...li.querySelectorAll("ins")])).toHaveLength(0);
    await ready(dialog);
    fireEvent.click(box(dialog));
    const after = rowsOf(dialog);
    expect(after[0]!.querySelector("del")!.textContent).toBe("було Дім");
    expect(after[0]!.querySelector("ins")!.textContent).toBe("стало Продукти");
    expect(after[1]!.querySelector("del")!.textContent).toBe("було Без категорії");
    expect(after[2]!.querySelector("ins")).toBeNull();
    expect(after[2]!.textContent).toMatch(/Продукти/);
    expect(within(dialog).queryByText(/Показано/)).toBeNull();
  });

  it("BUD-01@main-flows FR 3: the category left as it is — the box ticked shows what the past would get", async () => {
    show(detail(), { [MATCHES]: found([[FOOD, 1]], [ROWS[2]!]) });
    const dialog = await openDialog();
    await showList(dialog);
    expect(rowsOf(dialog)[0]!.querySelector("ins")).toBeNull();
    await ready(dialog);
    fireEvent.click(box(dialog));
    expect(rowsOf(dialog)[0]!.querySelector("ins")!.textContent).toBe("стало Дім");
  });

  it("BUD-01@main-flows FR 3: over 100 — the list says it has the newest 100 of N", async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({
      id: `r${i}`,
      date: "2026-02-01",
      categoryId: HOME,
    }));
    show(detail(), { [MATCHES]: found([[HOME, 137]], rows) });
    const dialog = await openDialog();
    await showList(dialog);
    expect(rowsOf(dialog)).toHaveLength(100);
    expect(within(dialog).getByText(/Показано 100\sнайновіших із 137/)).toBeTruthy();
  });

  it.each([
    [1, /Змінити й у 1\sуже розібраній транзакції «Сільпо»/, "Зараз у неї така категорія:"],
    [2, /Змінити й у 2\sуже розібраних транзакціях «Сільпо»/, "Зараз у них такі категорії:"],
    [5, /Змінити й у 5\sуже розібраних транзакціях «Сільпо»/, "Зараз у них такі категорії:"],
    [21, /Змінити й у 21\sуже розібраній транзакції «Сільпо»/, "Зараз у них такі категорії:"],
  ])("BUD-01@main-flows FR 3: the words agree with N = %i", async (n, label, now) => {
    show(detail(), { [MATCHES]: found([[HOME, n]]) });
    const dialog = await openDialog();
    expect(await within(dialog).findByRole("checkbox", { name: label })).toBeTruthy();
    expect(within(dialog).getByRole("list", { name: now })).toBeTruthy();
  });

  it("BUD-01@main-flows FR 3: no others — no summary and no list", async () => {
    show(detail(), { [MATCHES]: found([]) });
    const dialog = await openDialog();
    await waitFor(() => expect(box(dialog).labels![0]!.textContent).toMatch(/ 0\s/));
    expect(within(dialog).queryByRole("button", { name: "Показати ці транзакції" })).toBeNull();
    expect(within(dialog).queryByRole("list", { name: "Зараз у них такі категорії:" })).toBeNull();
  });

  it("BUD-01@main-flows FR 3: while the matches load nothing is said about them; a failure says so and «Спробувати ще раз» reads them again", async () => {
    let release: (reply: Exclude<Reply, "network">) => void = () => undefined;
    let tries = 0;
    show(detail({ categoryId: REPEAT } as Partial<DetailData>), {
      [MATCHES]: () => {
        tries += 1;
        if (tries === 1) return new Promise<Exclude<Reply, "network">>((done) => (release = done));
        return found([[HOME, 2]]) as Exclude<Reply, "network">;
      },
    });
    const dialog = await openDialog();
    await trigger(dialog);
    expect(box(dialog).labels![0]!.textContent).toMatch(/…/);
    expect(dialog.querySelector('.txd-oneoff [aria-busy="true"]')).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Показати ці транзакції" })).toBeNull();
    await waitFor(() => expect(tries).toBe(1));
    release({ status: 500 });
    expect(await within(dialog).findByText("Не вдалося отримати вже розібрані транзакції.")).toBeTruthy();
    expect(within(dialog).queryByRole("list", { name: "Зараз у них такі категорії:" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: /Спробувати/ }));
    expect(await summary(dialog)).toEqual(["Дім · 2"]);
  });
});
