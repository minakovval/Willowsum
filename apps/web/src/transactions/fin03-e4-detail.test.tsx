import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BRAND_NAME, I18nProvider } from "@willowsum/i18n";
import { colors, HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, resetAuthState, type Reply } from "../auth/testing.tsx";
import { Card } from "./TransactionDetailPage.tsx";
import type { DetailData } from "./detail.ts";

/** FIN-03@poc Е-4 (owner notes 29–34, 2026-12-10): the card of the detail. Only the card is rendered, with the fake API. Synthetic data only. */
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

const more = () => screen.getByRole("button", { name: "Ще дії" });
const items = () => within(screen.getByRole("menu", { name: "Ще дії" })).getAllByRole("menuitem");

describe("FIN-03@poc FR 38, Е-4: actions, pencils and the one entry to a transfer", () => {
  it("FIN-03@poc FR 38, note 28: the actions live in «…» — «Розділити» and «Схожі транзакції» are items there; no «Редагувати», no «Позначити як переказ»", () => {
    show(detail());
    expect(screen.queryByRole("button", { name: "Редагувати" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Розділити" })).toBeNull();
    fireEvent.click(more());
    const names = items().map((i) => i.textContent);
    expect(names).toContain("Розділити");
    expect(names).toContain("Схожі транзакції");
    expect(names).not.toContain("Позначити як переказ");
  });

  it("FIN-03@poc FR 38, note 34: the «…» menu is operated by the keyboard — Escape closes it and the focus returns to «…»", () => {
    show(detail());
    more().focus();
    fireEvent.click(more());
    expect(more().getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(screen.getByRole("menu", { name: "Ще дії" }), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(more());
  });

  it("FIN-03@poc FR 38, note 34: a pencil «Змінити отримувача» stands next to the name in the heading row", () => {
    show(detail());
    const title = screen.getByRole("heading", { level: 1 }).closest(".txd-title")!;
    expect(within(title as HTMLElement).getByRole("button", { name: "Змінити отримувача" })).toBeTruthy();
  });

  it("FIN-03@poc FR 38, note 31: «Категорія» shows its source and, for a rule, «Відкрити правило»; with none it says there is no rule", async () => {
    show(detail({ categorySource: "rule" } as Partial<DetailData>));
    expect(screen.getByRole("link", { name: "Відкрити правило" }).getAttribute("href")).toContain("/rules");
    cleanup();
    show(detail({ categorySource: "none" } as Partial<DetailData>));
    expect(screen.queryByRole("link", { name: "Відкрити правило" })).toBeNull();
    expect(await screen.findByText(/Правила для .* немає/)).toBeTruthy();
  });

  it("FIN-03@poc FR 38, note 33: the pencil in «Тип» is the entry to a transfer — «Переказ» with no candidates chooses «Друга частина — на рахунку поза Willowsum» and sends a one-sided transfer", async () => {
    const { fake, reload } = show(detail(), {
      [`GET /v1/transactions/${TX}/transfer-candidates`]: { status: 200, body: { items: [] } },
      [`PUT /v1/transactions/${TX}/one-sided-transfer`]: { status: 200, body: {} },
    });
    fireEvent.click(screen.getByRole("button", { name: "Змінити тип" }));
    const dialog = await screen.findByRole("dialog", { name: "Змінити тип" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "Переказ" }));
    const external = await within(dialog).findByRole("radio", {
      name: new RegExp(`Друга частина — на рахунку поза ${BRAND_NAME}`),
    });
    await waitFor(() => expect((external as HTMLInputElement).checked).toBe(true));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(sent(fake, "PUT", `/v1/transactions/${TX}/one-sided-transfer`)[0]!.body).toEqual({
      isTransfer: true,
    });
  });

  it("FIN-03@poc FR 38, note 33: a refused one-sided transfer keeps the dialog open and says so", async () => {
    show(detail(), {
      [`GET /v1/transactions/${TX}/transfer-candidates`]: { status: 200, body: { items: [] } },
      [`PUT /v1/transactions/${TX}/one-sided-transfer`]: { status: 500 },
    });
    fireEvent.click(screen.getByRole("button", { name: "Змінити тип" }));
    const dialog = await screen.findByRole("dialog", { name: "Змінити тип" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "Переказ" }));
    const external = await within(dialog).findByRole("radio", { name: new RegExp(`поза ${BRAND_NAME}`) });
    await waitFor(() => expect((external as HTMLInputElement).checked).toBe(true));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    expect(await within(dialog).findByText(/Не вдалося/)).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Змінити тип" })).toBeTruthy();
  });

  it("FIN-03@poc FR 38: a dialog closes on Escape and the focus returns to its pencil", async () => {
    show(detail());
    const pencil = screen.getByRole("button", { name: "Змінити отримувача" });
    pencil.focus();
    await act(async () => pencil.click());
    const dialog = await screen.findByRole("dialog", { name: "Змінити отримувача" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(pencil);
  });

  it("FIN-03@poc FR 38, note 34: «Теги» has «+» after the tags, «Опис» a pencil", () => {
    show(detail());
    expect(screen.getByRole("button", { name: "Змінити опис" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Додайте тег|Додати тег/ }).length).toBeGreaterThan(0);
  });

  it("FIN-03@poc AC32: imported «Сільпо» — «Лише в цій транзакції» sends the counterparty only, the description pencil sends the description only; no merchant rename, no bank field, no amount", async () => {
    const base = detail().transaction;
    const imported = detail({
      transaction: { ...base, source: "imported", bankDescription: "SILPO 1234" } as never,
    });
    const { fake } = show(imported, {
      [`PATCH /v1/transactions/${TX}`]: { status: 200, body: { ...base, source: "imported" } },
    });
    fireEvent.click(screen.getByRole("button", { name: "Змінити отримувача" }));
    let dialog = await screen.findByRole("dialog", { name: "Змінити отримувача" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Назва/ }), {
      target: { value: "Spotify" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Змінити опис" }));
    dialog = await screen.findByRole("dialog", { name: "Змінити опис" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Опис" }), {
      target: { value: "Сімейна підписка" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(fake, "PATCH", `/v1/transactions/${TX}`).map((c) => c.body)).toEqual([
      { counterparty: "Spotify" },
      { description: "Сімейна підписка" },
    ]);
    expect(fake.calls.filter((c) => c.path.startsWith("/v1/merchants") && c.method !== "GET")).toHaveLength(
      0,
    );
  });

  it("FIN-03@poc AC32: the type of an imported transaction offers «Витрата» and «Переказ» only; a manual one «Витрата», «Дохід», «Переказ»", async () => {
    const base = detail().transaction;
    const labels = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Змінити тип" }));
      const dialog = await screen.findByRole("dialog", { name: "Змінити тип" });
      return within(dialog)
        .getAllByRole("radio")
        .map((r) => r.parentElement?.textContent);
    };
    show(detail({ transaction: { ...base, source: "imported" } as never }));
    expect(await labels()).toEqual(["Витрата", "Переказ"]);
    cleanup();
    show(detail({ transaction: { ...base, source: "manual" } as never }));
    expect(await labels()).toEqual(["Витрата", "Дохід", "Переказ"]);
  });

  it("FIN-03@poc FR 38: «Витрата» → «Дохід» of a manual transaction sends the amount with the other sign", async () => {
    const base = detail().transaction;
    const manual = detail({ transaction: { ...base, source: "manual" } as never });
    const { fake } = show(manual, {
      [`PATCH /v1/transactions/${TX}`]: { status: 200, body: { ...base, source: "manual", type: "income" } },
    });
    fireEvent.click(screen.getByRole("button", { name: "Змінити тип" }));
    const dialog = await screen.findByRole("dialog", { name: "Змінити тип" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "Дохід" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(fake, "PATCH", `/v1/transactions/${TX}`)[0]!.body).toEqual({
      amount: { amount: "240.00", currency: "EUR" },
    });
  });
});
