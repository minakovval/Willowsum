import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, resetAuthState, type Reply } from "../auth/testing.tsx";
import { Card } from "./TransactionDetailPage.tsx";
import type { DetailData } from "./detail.ts";

/**
 * BUD-01@PoC FR 5, AC2: S-047 «Категорія» with a search, the switch «Застосувати до всіх транзакцій цього мерчанта»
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

describe("BUD-01@PoC FR 5: «Категорія» of the transaction details", () => {
  it("BUD-01@PoC FR 5: the field searches the categories of the transaction's type", () => {
    show(detail());
    fireEvent.click(screen.getByRole("button", { name: "Змінити категорію" }));
    const list = screen.getByRole("list", { name: "Категорія" });
    expect(
      within(list)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Дім", "Продукти"]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Пошук категорії" }), {
      target: { value: "прод" },
    });
    expect(
      within(list)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Продукти"]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Пошук категорії" }), {
      target: { value: "яяя" },
    });
    expect(screen.getByText("Нічого не знайдено")).toBeTruthy();
  });

  it("BUD-01@PoC FR 5: «Зберегти» without the switch changes this transaction only, no rule is created", async () => {
    const { fake, reload } = show(detail());
    fireEvent.click(screen.getByRole("button", { name: "Змінити категорію" }));
    fireEvent.click(screen.getByRole("button", { name: "Продукти" }));
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(sent(fake, "PUT", `/v1/transactions/${TX}/category`)[0]!.body).toEqual({ categoryId: FOOD });
    expect(sent(fake, "POST", "/v1/category-rules")).toHaveLength(0);
  });

  it("FIN-03@PoC FR 15, AC8: «Зберегти як правило» creates the rule «контрагент містить Сільпо → Продукти» for new transactions and does not apply it to the past", async () => {
    const { fake, reload } = show(detail());
    fireEvent.click(screen.getByRole("button", { name: "Змінити категорію" }));
    fireEvent.click(screen.getByRole("button", { name: "Продукти" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Зберегти як правило" }));
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(sent(fake, "PUT", `/v1/transactions/${TX}/category`)[0]!.body).toEqual({ categoryId: FOOD });
    expect(sent(fake, "POST", "/v1/category-rules")[0]!.body).toEqual({
      conditions: [{ field: "merchant", operator: "contains", value: "Сільпо" }],
      categoryId: FOOD,
    });
    expect(sent(fake, "POST", `/v1/category-rules/${RULE}/apply`)).toHaveLength(0);
  });

  it("FIN-03@PoC FR 15: «Зберегти як правило» is not offered while the rules function is off, and unchecked creates no rule", async () => {
    const { fake, reload } = show(detail());
    fireEvent.click(screen.getByRole("button", { name: "Змінити категорію" }));
    fireEvent.click(screen.getByRole("button", { name: "Продукти" }));
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(sent(fake, "POST", "/v1/category-rules")).toHaveLength(0);
    cleanup();
    show(detail({ rulesOn: false }));
    fireEvent.click(screen.getByRole("button", { name: "Змінити категорію" }));
    expect(screen.queryByRole("checkbox", { name: "Зберегти як правило" })).toBeNull();
  });

  it("BUD-01@PoC FR 5: the switch is not offered while the rules function is off", () => {
    show(detail({ rulesOn: false }));
    fireEvent.click(screen.getByRole("button", { name: "Змінити категорію" }));
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("BUD-01@PoC FR 5: a failed save says so and creates no rule", async () => {
    const { fake } = show(detail(), {
      [`PUT /v1/transactions/${TX}/category`]: { status: 500 },
    });
    fireEvent.click(screen.getByRole("button", { name: "Змінити категорію" }));
    fireEvent.click(screen.getByRole("button", { name: "Продукти" }));
    fireEvent.click(screen.getByRole("switch", { name: "Застосувати до всіх транзакцій цього мерчанта" }));
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Не вдалося зберегти категорію");
    expect(sent(fake, "POST", "/v1/category-rules")).toHaveLength(0);
  });
});

describe("BUD-01@PoC AC2, the rule and its application (not the budget recount): «Продукти» with the switch on", () => {
  it("BUD-01@PoC AC2 (rule and application only, no budget recount): «Зберегти» creates the rule «контрагент містить мерчант → Продукти», applies it to the past and offers «Відмінити»", async () => {
    const { fake, reload } = show(detail());
    fireEvent.click(screen.getByRole("button", { name: "Змінити категорію" }));
    fireEvent.click(screen.getByRole("button", { name: "Продукти" }));
    fireEvent.click(screen.getByRole("switch", { name: "Застосувати до всіх транзакцій цього мерчанта" }));
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(sent(fake, "POST", `/v1/category-rules/${RULE}/apply`)).toHaveLength(1));
    expect(sent(fake, "PUT", `/v1/transactions/${TX}/category`)[0]!.body).toEqual({ categoryId: FOOD });
    expect(sent(fake, "POST", "/v1/category-rules")[0]!.body).toEqual({
      conditions: [{ field: "merchant", operator: "contains", value: "Сільпо" }],
      categoryId: FOOD,
    });
    expect(await screen.findByRole("button", { name: /Відмінити/ })).toBeTruthy();
    expect(reload).toHaveBeenCalled();
  });

  it("BUD-01@PoC AC2 (rule failure path only): when the rule cannot be created the category of this transaction stays saved and the user is told", async () => {
    const { fake, reload } = show(detail(), { "POST /v1/category-rules": { status: 422 } });
    fireEvent.click(screen.getByRole("button", { name: "Змінити категорію" }));
    fireEvent.click(screen.getByRole("button", { name: "Продукти" }));
    fireEvent.click(screen.getByRole("switch", { name: "Застосувати до всіх транзакцій цього мерчанта" }));
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    expect((await screen.findByRole("alert")).textContent).toContain("правило для мерчанта не створено");
    expect(sent(fake, "POST", `/v1/category-rules/${RULE}/apply`)).toHaveLength(0);
    expect(reload).toHaveBeenCalled();
  });
});
