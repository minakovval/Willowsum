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

function show(data: DetailData, over: Record<string, Reply> = {}) {
  const fake = fakeApi({
    [`PUT /v1/transactions/${TX}/category`]: {
      status: 200,
      body: { transactionId: TX, categoryId: FOOD, source: "manual" },
    },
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
  within(dialog).getByRole("checkbox", { name: /Змінити й у .*\sуже розібраних/ }) as HTMLInputElement;
const remember = (dialog: HTMLElement) => within(dialog).getByRole("checkbox", { name: /Запам’ятати/ });

describe("BUD-01@main-flows FR 3: «Змінити й у N уже розібраних»", () => {
  it("BUD-01@main-flows FR 3: the box says how many other transactions of the merchant there are (15 match, one is this) and is off until «Запам’ятати» is on", async () => {
    const { fake } = show(detail());
    const dialog = await openDialog();
    await pickFood(dialog);
    await waitFor(() =>
      expect(box(dialog).labels![0]!.textContent).toMatch(/Змінити й у 14\sуже розібраних/),
    );
    expect(sent(fake, "POST", "/v1/category-rules/matches")[0]!.body).toEqual({
      conditions: [{ field: "merchant", operator: "contains", value: "Сільпо" }],
    });
    expect(box(dialog).disabled).toBe(true);
    fireEvent.click(remember(dialog));
    expect(box(dialog).disabled).toBe(false);
    fireEvent.click(box(dialog));
    expect(box(dialog).checked).toBe(true);
    fireEvent.click(remember(dialog));
    expect(box(dialog).checked).toBe(false);
  });

  it("BUD-01@main-flows AC6 (box in the details): with «Запам’ятати» and the box on, the category is set on this transaction, the rule is created and applied to the past — in that order", async () => {
    const { fake, reload } = show(detail());
    const dialog = await openDialog();
    await pickFood(dialog);
    await waitFor(() => expect(box(dialog).labels![0]!.textContent).toMatch(/14/));
    fireEvent.click(remember(dialog));
    fireEvent.click(box(dialog));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(sent(fake, "POST", `/v1/category-rules/${RULE}/apply`)).toHaveLength(1);
    const order = fake.calls
      .map((c) => `${c.method} ${c.path}`)
      .filter((c) => !c.includes("matches") && !c.startsWith("GET"));
    expect(order).toEqual([
      `PUT /v1/transactions/${TX}/category`,
      "POST /v1/category-rules",
      `POST /v1/category-rules/${RULE}/apply`,
    ]);
  });

  it("BUD-01@main-flows FR 3: «Запам’ятати» without the box does not touch the past — the rule is created, not applied", async () => {
    const { fake, reload } = show(detail());
    const dialog = await openDialog();
    await pickFood(dialog);
    await waitFor(() => expect(box(dialog).labels![0]!.textContent).toMatch(/14/));
    fireEvent.click(remember(dialog));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(sent(fake, "POST", "/v1/category-rules")).toHaveLength(1);
    expect(sent(fake, "POST", `/v1/category-rules/${RULE}/apply`)).toHaveLength(0);
  });

  it("BUD-01@main-flows FR 3: when the rule cannot be applied to the past the category and the rule stay saved, the dialog says so and closing it reloads", async () => {
    const { fake, reload } = show(detail(), { [`POST /v1/category-rules/${RULE}/apply`]: { status: 500 } });
    const dialog = await openDialog();
    await pickFood(dialog);
    await waitFor(() => expect(box(dialog).labels![0]!.textContent).toMatch(/14/));
    fireEvent.click(remember(dialog));
    fireEvent.click(box(dialog));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    expect(
      await within(dialog).findByText(
        "Категорію й правило збережено, але правило не застосовано до минулих транзакцій. Застосуйте його в «Правила категорій».",
      ),
    ).toBeTruthy();
    expect(sent(fake, "PUT", `/v1/transactions/${TX}/category`)).toHaveLength(1);
    expect(sent(fake, "POST", "/v1/category-rules")).toHaveLength(1);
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
    fireEvent.click(remember(dialog));
    expect(box(dialog).disabled).toBe(true);
    expect(box(dialog).labels![0]!.textContent).toMatch(/…/);
  });
});
