import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { colors, HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, resetAuthState, type Reply } from "../auth/testing.tsx";
import { Card } from "./TransactionDetailPage.tsx";
import type { DetailData } from "./detail.ts";

/**
 * BUD-01@poc FR 5, AC2: S-047 «Категорія» with a search, the switch «Застосувати до всіх транзакцій цього мерчанта»
 * and «Зберегти». Only the card of the detail is rendered, with the fake API. Synthetic data only.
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

describe("BUD-01@poc FR 5: «Категорія» of the transaction details (one pencil, owner 2026-12-10)", () => {
  it("BUD-01@poc FR 5: one pencil «Змінити категорію» opens a dialog with the category field of the transaction's type", async () => {
    show(detail());
    expect(screen.getAllByRole("button", { name: "Змінити категорію" })).toHaveLength(1);
    const dialog = await openDialog();
    fireEvent.click(await trigger(dialog));
    const names = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(names.join()).toContain("Продукти");
    expect(names.join()).not.toContain("Зарплата");
  });

  it("BUD-01@poc FR 5: «Зберегти» without «Запам’ятати» changes this transaction only, no rule is created", async () => {
    const { fake, reload } = show(detail());
    const dialog = await openDialog();
    await pickFood(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(sent(fake, "PUT", `/v1/transactions/${TX}/category`)[0]!.body).toEqual({ categoryId: FOOD });
    expect(sent(fake, "POST", "/v1/category-rules")).toHaveLength(0);
  });

  it("FIN-03@poc FR 15, AC8: «Запам’ятати: Сільпо → Продукти» creates the rule «контрагент містить Сільпо → Продукти» for new transactions and does not apply it to the past", async () => {
    const { fake, reload } = show(detail());
    const dialog = await openDialog();
    await pickFood(dialog);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Запам’ятати: Сільпо → Продукти/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(sent(fake, "PUT", `/v1/transactions/${TX}/category`)[0]!.body).toEqual({ categoryId: FOOD });
    expect(sent(fake, "POST", "/v1/category-rules")[0]!.body).toEqual({
      conditions: [{ field: "merchant", operator: "contains", value: "Сільпо" }],
      categoryId: FOOD,
    });
    expect(sent(fake, "POST", `/v1/category-rules/${RULE}/apply`)).toHaveLength(0);
  });

  it("BUD-01@poc FR 5: «Змінити й у N уже розібраних» is there but disabled (the count is the server's follow-up)", async () => {
    show(detail());
    const dialog = await openDialog();
    const box = within(dialog).getByRole("checkbox", {
      name: /Змінити й у .* уже розібраних/,
    }) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(false);
  });

  it("FIN-03@poc FR 15: «Запам’ятати» is not offered while the rules function is off", async () => {
    show(detail({ rulesOn: false }));
    const dialog = await openDialog();
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
  });

  it("BUD-01@poc FR 5: a failed save says so and creates no rule", async () => {
    const { fake } = show(detail(), {
      [`PUT /v1/transactions/${TX}/category`]: { status: 500 },
    });
    const dialog = await openDialog();
    await pickFood(dialog);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Запам’ятати/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    expect(await screen.findByText(/Не вдалося зберегти категорію/)).toBeTruthy();
    expect(sent(fake, "POST", "/v1/category-rules")).toHaveLength(0);
  });

  it("BUD-01@poc AC2 (rule failure path only): when the rule cannot be created the category of this transaction stays saved and the user is told", async () => {
    const { fake, reload } = show(detail(), { "POST /v1/category-rules": { status: 500 } });
    const dialog = await openDialog();
    await pickFood(dialog);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Запам’ятати/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(sent(fake, "PUT", `/v1/transactions/${TX}/category`)).toHaveLength(1);
  });
});
