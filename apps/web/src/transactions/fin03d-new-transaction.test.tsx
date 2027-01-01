import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import { AuthApiProvider } from "../auth/api.ts";
import {
  fakeApi,
  plain,
  problem,
  renderAt,
  resetAuthState,
  SUPPORT_ID,
  type Reply,
} from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { NewTransactionDialog } from "./NewTransactionDialog.tsx";
import type { Account, CategoryGroup, Merchant } from "./newTransaction.ts";

/**
 * FIN-03@poc d): S-048 «Нова транзакція» and its entry points — «+ Додати → Транзакція» (S-025), «Нова транзакція» in
 * the header of «Транзакції», `/money/transactions/new` (canvas PocMoneyNewTx, PocMoneyNewTxStep2, PocMoneyNewTxStep3,
 * PocMoneyNewTxAcc, PocMoneyNewTxCat, PocMoneyNewTxDate, PocMoneyNewTxNoAcc, PocAdd and the «Тексти» boards
 * PocMoneyNewTxTexts, PocAddTexts). Synthetic data only.
 */
const TODAY = "2026-11-02";
const ACC = "00000000-0000-4000-8000-000000000001";
const ACC2 = "00000000-0000-4000-8000-000000000002";
const TX = "00000000-0000-4000-8000-0000000000aa";
const GROCERIES = "00000000-0000-4000-8000-0000000000c1";

const eur = (amount: string) => ({ amount, currency: "EUR" });
function account(id: string, name: string, over: Partial<Account> = {}): Account {
  return {
    id,
    kind: "current",
    group: "cash",
    name,
    institution: null,
    number: { last4: "4417", masked: "••4417" },
    status: "active",
    closedOn: null,
    source: "manual",
    updatedOn: TODAY,
    inProfileCurrency: { total: eur("1000.00"), approximate: false, unavailableCount: 0 },
    currencies: [
      {
        currency: "EUR",
        amount: eur("1000.00"),
        equivalent: eur("1000.00"),
        rateDate: null,
        approximate: false,
        restricted: false,
      },
    ],
    creditCard: null,
    loan: null,
    ...over,
  } as Account;
}
const CURRENT = account(ACC, "Поточний");
const CARD = account(ACC2, "Кредитна", {
  kind: "credit-card",
  group: "credit",
  number: { last4: "9021", masked: "••9021" },
});
const MERCHANTS: Merchant[] = [
  { id: "m1", name: "Сільпо", initials: "С", intermediary: false, mergedInto: null, transactionCount: 23 },
  {
    id: "m2",
    name: "Сільська аптека",
    initials: "СА",
    intermediary: false,
    mergedInto: null,
    transactionCount: 2,
  },
];
const category = (id: string, name: string, groupId: string, kind: "expense" | "income") => ({
  id,
  groupId,
  systemKey: null,
  kind,
  name,
  renamed: false,
  icon: "shopping-cart",
  color: colors["chart-cat-1"].light,
  iconTone: "white" as const,
  essential: null,
  hidden: false,
  deletable: true,
});
const GROUPS: CategoryGroup[] = [
  {
    id: "g1",
    systemKey: null,
    kind: "expense",
    name: "Харчування",
    renamed: false,
    tone: colors["chart-cat-1"].light,
    categories: [category(GROCERIES, "Продукти", "g1", "expense"), category("c2", "Кафе", "g1", "expense")],
  },
  {
    id: "g2",
    systemKey: null,
    kind: "income",
    name: "Доходи",
    renamed: false,
    tone: colors["chart-group-income-1"].light,
    categories: [category("c3", "Зарплата", "g2", "income")],
  },
];

function created(body: { accountId: string; amount: { amount: string; currency: string } }) {
  return {
    id: TX,
    accountId: body.accountId,
    amount: body.amount,
    type: body.amount.amount.startsWith("-") ? "expense" : "income",
    date: TODAY,
    counterparty: null,
    description: null,
    status: "posted",
    source: "manual",
    hidden: false,
    split: null,
    transfer: null,
    mergedInto: null,
    mergedDuplicates: [],
    note: null,
    tags: [],
    review: null,
    version: 1,
    recordedAt: `${TODAY}T09:14:00Z`,
  };
}

type Handlers = Record<string, Reply | ((call: { body: unknown }) => Reply | Promise<Reply>)>;
const base = (accounts: Account[] = [CURRENT, CARD]): Handlers => ({
  "GET /v1/accounts": { status: 200, body: { items: accounts, nextCursor: null } },
  "GET /v1/merchants": { status: 200, body: { items: MERCHANTS } },
  "GET /v1/categories": { status: 200, body: { groups: GROUPS } },
  "POST /v1/transactions": (call) => ({ status: 201, body: created(call.body as never) }),
  [`PUT /v1/transactions/${TX}/category`]: { status: 200, body: {} },
  [`PATCH /v1/transactions/${TX}/attributes`]: { status: 200, body: {} },
});

/** The method, path and Idempotency-Key of every request the fake API reads (it reads each body with `text()`). */
let sentHeaders: { method: string; path: string; key: string | null }[] = [];
function recordHeaders() {
  sentHeaders = [];
  const text = Request.prototype.text;
  vi.spyOn(Request.prototype, "text").mockImplementation(function (this: Request) {
    sentHeaders.push({
      method: this.method,
      path: new URL(this.url).pathname,
      key: this.headers.get("Idempotency-Key"),
    });
    return text.call(this);
  });
}

function open(handlers: Handlers = base(), props: { accountId?: string; transferTo?: string } = {}) {
  recordHeaders();
  const api = fakeApi(handlers);
  const onClose = vi.fn();
  const onCreated = vi.fn();
  render(
    <I18nProvider initialLocale="uk">
      <AuthApiProvider value={api.client}>
        <NewTransactionDialog open onClose={onClose} onCreated={onCreated} today={TODAY} {...props} />
      </AuthApiProvider>
    </I18nProvider>,
  );
  // The Idempotency-Key of each POST to `path`, in order (read from the requests the fake API receives).
  const keys = (path: string) =>
    sentHeaders.flatMap((h) => (h.method === "POST" && h.path === path ? [h.key] : []));
  return { calls: api.calls, keys, onClose, onCreated };
}

const dialog = () => screen.getByRole("dialog", { name: "Нова транзакція" });
const button = (name: string | RegExp) => within(dialog()).getByRole("button", { name });
const dateInput = () => within(dialog()).getByRole("textbox", { name: /^Дата/ }) as HTMLInputElement;
const press = (name: string | RegExp) => act(() => button(name).click());
const disabled = (name: string | RegExp) => button(name).getAttribute("aria-disabled") === "true";
async function typeAmount(text: string) {
  const input = within(dialog()).getByRole("textbox", { name: /Сума(?! зарахування)/ });
  await act(async () => {
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: text } });
    fireEvent.blur(input);
  });
}
async function choose(field: RegExp, option: string | RegExp) {
  await act(async () => within(dialog()).getByRole("button", { name: field }).click());
  await act(async () => within(dialog()).getByRole("option", { name: option }).click());
}
const accountReady = () => waitFor(() => expect(button(/^Рахунок/).textContent).toContain("Поточний"));

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  localStorage.clear();
  sessionStorage.clear();
  resetNavigationSession();
  resetAuthState();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("FIN-03@poc d): «Нова транзакція» (S-048)", () => {
  it("FIN-03@poc FR 29: three steps «1 Основне · 2 Отримувач і категорія · 3 Додатково», every required field on step 1, «Скасувати · Далі · Додати транзакцію»; «Назад» from step 2 (types «Списання», «Надходження» and «Переказ між рахунками»)", async () => {
    open();
    await accountReady();
    const steps = within(dialog()).getByRole("list", { name: "Кроки форми" });
    // Each step reads its number, name and state (CMP-14); the current one is not a button and has aria-current.
    expect(
      [...steps.querySelectorAll(".ws-stepper-step")].map(
        (s) => s.querySelector(".ws-visually-hidden")!.textContent,
      ),
    ).toEqual([
      "Крок 1: Основне — поточний",
      "Крок 2: Отримувач і категорія — ще недоступний",
      "Крок 3: Додатково — ще недоступний",
    ]);
    expect(steps.querySelector('[aria-current="step"]')!.textContent).toContain("Крок 1: Основне — поточний");
    expect(dialog().textContent).toContain("Поля з * обов’язкові.");
    const type = within(dialog()).getByRole("group", { name: "Тип транзакції" });
    expect(
      within(type)
        .getAllByRole("radio")
        .map((r) => r.closest("label")?.textContent),
    ).toEqual(["Витрата", "Надходження", "Переказ між рахунками"]);
    expect((within(type).getByRole("radio", { name: "Витрата" }) as HTMLInputElement).checked).toBe(true);
    for (const name of [/^Сума/, /^Рахунок/, /^Дата/])
      expect(within(dialog()).getAllByText(name.source.slice(1)).length).toBeGreaterThan(0);
    expect(
      within(dialog())
        .getAllByRole("button")
        .filter((b) => b.classList.contains("ws-dialog-action"))
        .map((b) => b.textContent),
    ).toEqual(["Скасувати", "Далі", "Додати транзакцію"]);
    expect(disabled("Додати транзакцію")).toBe(true);
    expect(disabled("Далі")).toBe(true);
    expect(dialog().textContent).toContain("Щоб продовжити, заповніть: Сума");

    await typeAmount("42,80");
    expect(disabled("Додати транзакцію")).toBe(false);
    press("Далі");
    expect(dialog().textContent).toContain("Необов’язково · категорію підставить правило для отримувача.");
    expect(within(steps).getByRole("button", { name: "Крок 1: Основне — заповнено" })).toBeTruthy();
    expect(
      within(dialog())
        .getAllByRole("button")
        .filter((b) => b.classList.contains("ws-dialog-action"))
        .map((b) => b.textContent),
    ).toEqual(["Скасувати", "Назад", "Далі", "Додати транзакцію"]);
    press("Далі");
    expect(dialog().textContent).toContain("Необов’язково · опис, теги і статус.");
    const status = within(dialog()).getByRole("group", { name: "Статус" });
    expect((within(status).getByRole("radio", { name: "Проведена" }) as HTMLInputElement).checked).toBe(true);
    expect(within(status).getByRole("radio", { name: "Очікує" })).toBeTruthy();
    expect(within(dialog()).queryByRole("button", { name: "Далі" })).toBeNull();
    press("Назад");
    press("Крок 1: Основне — заповнено");
    expect((within(dialog()).getByRole("textbox", { name: /Сума/ }) as HTMLInputElement).value).toBe("42,80");
  });

  it("FIN-03@poc FR 29: added from step 1 — the steps not opened keep their defaults: no counterparty or category, «Проведена»", async () => {
    const { calls, onClose } = open();
    await accountReady();
    await typeAmount("42,80");
    press("Додати транзакцію");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const post = calls.find((c) => c.method === "POST" && c.path === "/v1/transactions");
    expect(post?.body).toEqual({
      accountId: ACC,
      amount: { amount: "-42.80", currency: "EUR" },
      date: TODAY,
      counterparty: null,
      description: null,
      status: "posted",
    });
    expect(calls.some((c) => c.method === "PUT" || c.method === "PATCH")).toBe(false);
  });

  it("FIN-03@poc AC1: −45,50 EUR with a date, a counterparty, a category, a description and «Проведена» — one transaction with the sign, then its category", async () => {
    const { calls, onCreated, onClose } = open();
    await accountReady();
    await typeAmount("45,50");
    press("Далі");
    await choose(/^Отримувач/, /^Сільпо/);
    await choose(/^Категорія/, "Продукти");
    press("Далі");
    await act(async () =>
      fireEvent.change(within(dialog()).getByRole("textbox", { name: "Опис" }), {
        target: { value: "Продукти на тиждень" },
      }),
    );
    press("Додати транзакцію");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      accountId: ACC,
      amount: { amount: "-45.50", currency: "EUR" },
      date: TODAY,
      counterparty: "Сільпо",
      description: "Продукти на тиждень",
      status: "posted",
    });
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ categoryId: GROCERIES });
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: TX }));
  });

  it("CMP-02@ds FR 15: a description over 1000 characters is kept, and no transaction is saved with it", async () => {
    const { calls } = open();
    await accountReady();
    await typeAmount("45,50");
    press("Далі");
    await choose(/^Отримувач/, /^Сільпо/);
    await choose(/^Категорія/, "Продукти");
    press("Далі");
    const description = within(dialog()).getByRole<HTMLTextAreaElement>("textbox", { name: "Опис" });
    await act(async () => fireEvent.change(description, { target: { value: "x".repeat(1001) } }));
    const save = within(dialog()).getByRole<HTMLButtonElement>("button", { name: "Додати транзакцію" });
    await act(async () => fireEvent.click(save));
    expect(description.value).toHaveLength(1001);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("FIN-03@poc FR 2: «Надходження» is saved with plus; «Очікує» and tags go with it", async () => {
    const { calls, onClose } = open();
    await accountReady();
    act(() => within(dialog()).getByRole("radio", { name: "Надходження" }).click());
    await typeAmount("3400");
    press("Крок 3: Додатково");
    act(() => within(dialog()).getByRole("radio", { name: "Очікує" }).click());
    await act(async () =>
      fireEvent.change(within(dialog()).getByRole("textbox", { name: "Теги" }), {
        target: { value: "родина, тиждень 45, Родина" },
      }),
    );
    press("Додати транзакцію");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const post = calls.find((c) => c.method === "POST")?.body as { amount: unknown; status: string };
    expect(post.amount).toEqual({ amount: "3400.00", currency: "EUR" });
    expect(post.status).toBe("pending");
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ tags: ["родина", "тиждень 45"] });
  });

  it("FIN-03@poc FR 2: a minus typed under «Надходження» is dropped — the field shows «45,50» and the body has +45.50", async () => {
    const { calls } = open();
    await accountReady();
    act(() => within(dialog()).getByRole("radio", { name: "Надходження" }).click());
    await typeAmount("-45,50");
    const field = within(dialog()).getByRole<HTMLInputElement>("textbox", { name: /Сума(?! зарахування)/ });
    expect(field.value).toBe("45,50");
    await act(async () => button("Додати транзакцію").click());
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    const post = calls.find((c) => c.method === "POST")!;
    expect((post.body as { amount: unknown }).amount).toEqual({ amount: "45.50", currency: "EUR" });
  });

  it("FIN-03@poc FR 2: under «Списання» a typed minus is not doubled — the field shows «45,50» and the body has −45.50", async () => {
    const { calls } = open();
    await accountReady();
    await typeAmount("-45,50");
    expect(
      within(dialog()).getByRole<HTMLInputElement>("textbox", { name: /Сума(?! зарахування)/ }).value,
    ).toBe("45,50");
    await act(async () => button("Додати транзакцію").click());
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect((calls.find((c) => c.method === "POST")!.body as { amount: unknown }).amount).toEqual({
      amount: "-45.50",
      currency: "EUR",
    });
  });

  it("FIN-03@poc AC1: a retry after a lost answer sends the same Idempotency-Key; a double click sends one POST", async () => {
    const handlers = base();
    let lost = true;
    let release: (r: Reply) => void = () => undefined;
    handlers["POST /v1/transactions"] = (call) => {
      if (lost) {
        lost = false;
        return "network";
      }
      return new Promise<Reply>(
        (r) => (release = () => r({ status: 201, body: created(call.body as never) })),
      );
    };
    const { calls, keys: keysOf, onClose } = open(handlers);
    await accountReady();
    await typeAmount("45,50");
    await act(async () => button("Додати транзакцію").click());
    await waitFor(() => expect(dialog().textContent).toContain("Не вдалося зберегти."));
    // A double click: two separate presses; the second meets the busy action and does nothing.
    await act(async () => button("Додати транзакцію").click());
    await act(async () => button(/Додаємо|Додати транзакцію/).click());
    await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toHaveLength(2));
    await act(async () => release({ status: 201 }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const keys = keysOf("/v1/transactions");
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it("FIN-03@poc FR 2: another account in a currency with fewer digits — 45,50 € is cleared for JPY, 45,00 € becomes 45 ¥", async () => {
    const YEN = account("00000000-0000-4000-8000-000000000003", "Єни", {
      currencies: [
        {
          currency: "JPY",
          amount: { amount: "1000", currency: "JPY" },
          equivalent: eur("6.00"),
          rateDate: null,
          approximate: false,
          restricted: false,
        },
      ],
    });
    const { calls } = open(base([CURRENT, YEN]));
    await accountReady();
    await typeAmount("45,50");
    await choose(/^Рахунок/, /Єни/);
    expect(
      within(dialog()).getByRole<HTMLInputElement>("textbox", { name: /Сума(?! зарахування)/ }).value,
    ).toBe("");
    expect(dialog().textContent).toContain("Обов’язкове поле");
    await choose(/^Рахунок/, /Поточний/);
    await typeAmount("45");
    await choose(/^Рахунок/, /Єни/);
    await act(async () => button("Додати транзакцію").click());
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect((calls.find((c) => c.method === "POST")!.body as { amount: unknown }).amount).toEqual({
      amount: "-45",
      currency: "JPY",
    });
  });

  it("FIN-03@poc FR 33: «Рахунок» lists the accounts by group with their currency and ends with «Новий рахунок»", async () => {
    open();
    await accountReady();
    await act(async () => button(/^Рахунок/).click());
    const list = within(dialog()).getByRole("listbox");
    expect(within(list).getByRole("group", { name: "Готівкові" })).toBeTruthy();
    expect(within(list).getByRole("group", { name: "Кредитні" })).toBeTruthy();
    const options = within(list)
      .getAllByRole("option")
      .map((o) => plain(o.textContent));
    expect(options).toEqual(["Поточний ··4417EUR", "Кредитна ··9021EUR", "Новий рахунок"]);
  });

  it("CMP-21@ds FR 6: «Новий рахунок» with a typed name asks «Вийти без збереження?»; «Не зберігати» returns to the transaction", async () => {
    const handlers = base();
    handlers["GET /v1/accounts"] = () => ({ status: 200, body: { items: [], nextCursor: null } });
    open(handlers);
    await waitFor(() => expect(dialog().textContent).toContain("Рахунків ще немає"));
    press("Новий рахунок");
    const form = screen.getByRole("dialog", { name: "Новий рахунок" });
    fireEvent.change(within(form).getByRole("textbox", { name: /Назва/ }), {
      target: { value: "Гаманець" },
    });
    fireEvent.keyDown(form, { key: "Escape" });
    const question = screen.getByRole("alertdialog", { name: "Вийти без збереження?" });
    expect(question.textContent).toContain("Рахунок не збережено.");
    fireEvent.click(within(question).getByRole("button", { name: "Не зберігати" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Новий рахунок" })).toBeNull());
  });

  it("FIN-03@poc AC17: no accounts — the explanation and «Новий рахунок»; the short form fills in the new account and «Додати транзакцію» is active after the amount", async () => {
    let accounts: Account[] = [];
    const handlers = base();
    handlers["GET /v1/accounts"] = () => ({ status: 200, body: { items: accounts, nextCursor: null } });
    handlers["POST /v1/accounts"] = (call) => {
      const body = call.body as { name: string; kind: string; balance: unknown; balanceDate: string };
      expect(body).toEqual({
        kind: "cash",
        name: "Гаманець",
        balance: { amount: "100.00", currency: "EUR" },
        balanceDate: TODAY,
      });
      const fresh = account("00000000-0000-4000-8000-000000000009", "Гаманець", {
        kind: "cash",
        number: null,
      });
      accounts = [fresh];
      return { status: 201, body: fresh };
    };
    open(handlers);
    await waitFor(() =>
      expect(dialog().textContent).toContain(
        "Рахунків ще немає. Транзакція завжди належить рахунку — створіть його тут, не закриваючи форму.",
      ),
    );
    expect(button(/^Рахунок/).textContent).toContain("Оберіть рахунок");
    expect(dialog().textContent).toContain("Щоб продовжити, заповніть: Сума, Рахунок");
    press("Новий рахунок");
    const form = screen.getByRole("dialog", { name: "Новий рахунок" });
    fireEvent.change(within(form).getByRole("combobox", { name: /Тип рахунку/ }), {
      target: { value: "cash" },
    });
    fireEvent.change(within(form).getByRole("textbox", { name: /Назва/ }), { target: { value: "Гаманець" } });
    const balance = within(form).getByRole("textbox", { name: /Залишок/ });
    await act(async () => {
      fireEvent.focus(balance);
      fireEvent.change(balance, { target: { value: "100" } });
      fireEvent.blur(balance);
    });
    await act(async () => within(form).getByRole("button", { name: "Додати рахунок" }).click());
    await waitFor(() => expect(button(/^Рахунок/).textContent).toContain("Гаманець"));
    expect(disabled("Додати транзакцію")).toBe(true);
    await typeAmount("12");
    expect(disabled("Додати транзакцію")).toBe(false);
  });

  it("FIN-03@poc FR 33: «Новий рахунок» retried after a lost answer sends the same Idempotency-Key", async () => {
    let accounts: Account[] = [];
    let lost = true;
    const handlers = base();
    handlers["GET /v1/accounts"] = () => ({ status: 200, body: { items: accounts, nextCursor: null } });
    handlers["POST /v1/accounts"] = () => {
      if (lost) {
        lost = false;
        return "network";
      }
      const fresh = account("00000000-0000-4000-8000-000000000009", "Гаманець", { number: null });
      accounts = [fresh];
      return { status: 201, body: fresh };
    };
    const { keys: keysOf } = open(handlers);
    await waitFor(() => expect(button(/^Рахунок/).textContent).toContain("Оберіть рахунок"));
    press("Новий рахунок");
    const form = screen.getByRole("dialog", { name: "Новий рахунок" });
    fireEvent.change(within(form).getByRole("textbox", { name: /Назва/ }), { target: { value: "Гаманець" } });
    const balance = within(form).getByRole("textbox", { name: /Залишок/ });
    await act(async () => {
      fireEvent.focus(balance);
      fireEvent.change(balance, { target: { value: "100" } });
      fireEvent.blur(balance);
    });
    await act(async () => within(form).getByRole("button", { name: "Додати рахунок" }).click());
    await waitFor(() => expect(form.textContent).toContain("Не вдалося зберегти."));
    await act(async () => within(form).getByRole("button", { name: "Додати рахунок" }).click());
    await waitFor(() => expect(button(/^Рахунок/).textContent).toContain("Гаманець"));
    const keys = keysOf("/v1/accounts");
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it("FIN-03@poc AC18: the calendar of «Дата» opens on today of the space with «Сьогодні» and «Учора»; later days are unavailable", async () => {
    open();
    await accountReady();
    expect(dateInput().value).toBe("2 лист. 2026 р.");
    expect(dateInput().closest(".ws-date-frame")!.textContent).toContain("· сьогодні");
    await act(async () => dateInput().click());
    const calendar = within(dialog()).getByRole("dialog", { name: "Оберіть дату" });
    const day = (n: number) =>
      within(calendar)
        .getAllByRole("gridcell")
        .find((c) => c.textContent === String(n))!;
    expect(day(2).getAttribute("aria-selected")).toBe("true");
    expect(day(3).getAttribute("aria-disabled")).toBe("true");
    expect(within(calendar).getByRole("button", { name: "Сьогодні" })).toBeTruthy();
    expect(calendar.textContent).toContain(
      "Майбутні дати недоступні — для запланованих платежів є «Регулярні платежі».",
    );
    await act(async () => within(calendar).getByRole("button", { name: "Учора" }).click());
    expect(dateInput().value).toBe("1 лист. 2026 р.");
  });

  it("FIN-03@poc FR 30: «Дата» is today of the space by default", async () => {
    const { calls, onClose } = open();
    await accountReady();
    await typeAmount("1");
    press("Додати транзакцію");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect((calls.find((c) => c.method === "POST")?.body as { date: string }).date).toBe(TODAY);
  });

  it("FIN-03@poc FR 1, FIN-03@main-flows FR 1: on an account card the account is filled in", async () => {
    open(base(), { accountId: ACC2 });
    await waitFor(() => expect(button(/^Рахунок/).textContent).toContain("Кредитна"));
  });

  it("FIN-03@poc EC2: a currency that does not match the account — «Валюта не відповідає рахунку», the form keeps its values", async () => {
    const handlers = base();
    const refused = problem(400, "VALIDATION_FAILED") as {
      status: number;
      body: object;
      headers: Record<string, string>;
    };
    handlers["POST /v1/transactions"] = {
      ...refused,
      body: {
        ...refused.body,
        errors: [{ in: "body", path: "amount.currency", issue: "currency_mismatch" }],
      },
    };
    const { onClose } = open(handlers);
    await accountReady();
    await typeAmount("5");
    press("Додати транзакцію");
    await waitFor(() =>
      expect(within(dialog()).getByRole("alert").textContent).toContain("Валюта не відповідає рахунку"),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect((within(dialog()).getByRole("textbox", { name: /Сума/ }) as HTMLInputElement).value).toBe("5,00");
  });

  it("FIN-03@poc criterion «Помилка»: a failed save shows «Помилка. Не вдалося зберегти…» with «Код: …»; the dialog stays", async () => {
    const handlers = base();
    handlers["POST /v1/transactions"] = problem(503, "MODULE_UNAVAILABLE");
    open(handlers);
    await accountReady();
    await typeAmount("5");
    press("Додати транзакцію");
    const alert = await within(dialog()).findByRole("alert");
    expect(plain(alert.textContent)).toContain(
      "Помилка. Не вдалося зберегти. Дані у формі збережено — спробуйте ще раз.",
    );
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
  });

  it("S-048 → S-047 (#462): added, but the category was not saved — «Відкрити транзакцію» opens its details (S-047), where it is changed", async () => {
    const handlers = base();
    handlers[`PUT /v1/transactions/${TX}/category`] = problem(503, "MODULE_UNAVAILABLE");
    open(handlers);
    await accountReady();
    await typeAmount("5");
    press("Далі");
    await choose(/^Категорія/, "Продукти");
    press("Додати транзакцію");
    await waitFor(() =>
      expect(dialog().textContent).toContain(
        "Транзакцію додано, але категорію або теги не збережено. Змініть їх у деталі транзакції.",
      ),
    );
    press("Відкрити транзакцію");
    expect(window.location.hash).toBe(`#/money/transactions/${TX}`);
  });

  it("S-048 states: loading — «Рахунок» is a skeleton in the shape of the field; a list that failed leaves the explanation and «Новий рахунок»", async () => {
    let release: ((r: Reply) => void) | null = null;
    const handlers = base();
    handlers["GET /v1/accounts"] = () => new Promise<Reply>((r) => (release = r));
    open(handlers);
    expect(dialog().querySelector(".ws-skeleton")).toBeTruthy();
    await waitFor(() => expect(release).not.toBeNull());
    await act(async () => release!(problem(500, "INTERNAL")));
    await waitFor(() => expect(dialog().textContent).toContain("Не вдалося завантажити рахунки."));
    expect(button("Новий рахунок")).toBeTruthy();
  });

  it("S-048 counterparty: the known counterparties with their number of transactions and «Додати «…» як нового отримувача / платника»", async () => {
    const { calls, onClose } = open();
    await accountReady();
    await typeAmount("7");
    press("Далі");
    await act(async () => button(/^Отримувач/).click());
    const list = within(dialog()).getByRole("listbox");
    expect(within(list).getByRole("group", { name: "Відомі отримувачі" })).toBeTruthy();
    expect(plain(within(list).getByRole("option", { name: /^Сільпо/ }).textContent)).toContain(
      "23 транзакції",
    );
    expect(plain(within(list).getByRole("option", { name: /^Сільська аптека/ }).textContent)).toContain(
      "2 транзакції",
    );
    fireEvent.change(within(dialog()).getByRole("combobox"), { target: { value: "Кава" } });
    await act(async () =>
      within(dialog()).getByRole("option", { name: "Додати «Кава» як нового отримувача" }).click(),
    );
    expect(button(/^Отримувач/).textContent).toContain("Кава");
    press("Додати транзакцію");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect((calls.find((c) => c.method === "POST")?.body as { counterparty: string }).counterparty).toBe(
      "Кава",
    );
  });

  it("S-048 category: the categories of the transaction's kind by group; «Нова категорія» is last and adds one in the same dialog", async () => {
    const handlers = base();
    handlers["POST /v1/categories"] = (call) => {
      expect(call.body).toEqual({ groupId: "g1", name: "Кава" });
      GROUPS[0]!.categories.push(category("c9", "Кава", "g1", "expense"));
      return { status: 201, body: category("c9", "Кава", "g1", "expense") };
    };
    open(handlers);
    await accountReady();
    await typeAmount("3");
    press("Далі");
    await act(async () => button(/^Категорія/).click());
    const list = within(dialog()).getByRole("listbox");
    expect(within(list).getByRole("group", { name: "Харчування" })).toBeTruthy();
    expect(within(list).queryByRole("option", { name: "Зарплата" })).toBeNull();
    const options = within(list).getAllByRole("option");
    expect(options.at(-1)!.textContent).toBe("Нова категорія");
    await act(async () => options.at(-1)!.click());
    const form = screen.getByRole("dialog", { name: "Нова категорія" });
    fireEvent.change(within(form).getByRole("textbox", { name: /Назва/ }), { target: { value: "Кава" } });
    await act(async () => within(form).getByRole("button", { name: "Додати категорію" }).click());
    await waitFor(() => expect(button(/^Категорія/).textContent).toContain("Кава"));
    GROUPS[0]!.categories.pop();
  });
});

describe("FIN-03@poc FR 1: the entry points of «Нова транзакція»", () => {
  const app = () => fakeApi(base()).client;

  it("GRID-02@main-flows FR 1, FLW-19@main-flows FR 2, FIN-03@poc FR 1: «Нова транзакція» in the header of «Гроші → Транзакції» opens the form over the page", async () => {
    renderAt("#/money/transactions", app());
    const header = screen.getByRole("heading", { level: 1, name: "Транзакції" }).closest("header")!;
    // CMP-61: «Історія імпорту» and «Шаблони імпорту» are two icon buttons after them, no «…».
    const actions = [...header.querySelectorAll("a, button")].map(
      (el) => el.getAttribute("aria-label") ?? el.textContent,
    );
    expect(actions).toEqual([
      "Додати дані з файлів",
      "Нова транзакція",
      "Історія імпорту",
      "Шаблони імпорту",
    ]);
    expect(within(header).getByRole("link", { name: "Додати дані з файлів" }).className).not.toMatch(
      /ws-button-(primary|tonal|quiet)/,
    );
    expect(within(header).getByRole("button", { name: "Нова транзакція" }).className).toContain(
      "ws-button-tonal",
    );
    act(() => within(header).getByRole("button", { name: "Нова транзакція" }).click());
    expect(screen.getByRole("dialog", { name: "Нова транзакція" })).toBeTruthy();
    act(() => within(dialog()).getByRole("button", { name: "Скасувати" }).click());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("FIN-03@poc FR 1: `/money/transactions/new` is «Транзакції» with the form open; closing it stays on «Транзакції»", async () => {
    renderAt("#/money/transactions/new", app());
    expect(screen.getByRole("dialog", { name: "Нова транзакція" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Транзакції");
    act(() => within(dialog()).getByRole("button", { name: "Закрити" }).click());
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions"));
  });

  it("FIN-03@poc FR 1, FIN-03@main-flows FR 1: «+ Додати → Транзакція» opens the form over the current page, and «Скасувати» gives the focus back to «+ Додати»", async () => {
    renderAt("#/planning/budget", app());
    const add = screen.getByRole("button", { name: "Додати" });
    act(() => add.click());
    act(() =>
      within(screen.getByRole("menu", { name: "Додати" }))
        .getByRole("menuitem", { name: "Транзакція" })
        .click(),
    );
    expect(window.location.hash).toBe("#/planning/budget");
    act(() => within(dialog()).getByRole("button", { name: "Скасувати" }).click());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(add);
  });
});

/** FIN-03@poc AC30, FR 29, FR 37: «Переказ між рахунками» in S-048 (the agent's texts, no canvas board yet). */
describe("FIN-03@poc AC30: «Переказ між рахунками» in «Нова транзакція»", () => {
  const UAH_ID = "00000000-0000-4000-8000-000000000004";
  const UAH = account(UAH_ID, "Гривневий", {
    currencies: [
      {
        currency: "UAH",
        amount: { amount: "50000.00", currency: "UAH" },
        equivalent: eur("1100.00"),
        rateDate: null,
        approximate: false,
        restricted: false,
      },
    ],
  });
  const EUR2 = account("00000000-0000-4000-8000-000000000005", "Другий євро");
  const quote = (over: Record<string, unknown> = {}) => ({
    status: 200,
    body: {
      status: "available",
      from: "EUR",
      to: "UAH",
      date: TODAY,
      rate: "43.5",
      rateDate: TODAY,
      approximate: false,
      source: "nbu",
      deviation: null,
      ...over,
    },
  });
  const transferred = (body: { amount: { amount: string; currency: string } }) => ({
    status: 201,
    body: {
      outflow: created({ accountId: ACC, amount: body.amount }),
      inflow: created({ accountId: UAH_ID, amount: body.amount }),
    },
  });
  type Q = Record<string, string>;
  function setup(over: Handlers = {}, accounts: Account[] = [CURRENT, UAH]) {
    const queries: Q[] = [];
    const handlers: Handlers = {
      ...base(accounts),
      "GET /v1/transactions/transfer-rate": (async (_c: unknown, url: URL) => {
        const q = Object.fromEntries(url.searchParams) as Q;
        queries.push(q);
        return q["sent"] && q["received"]
          ? quote({ deviation: { percent: "5.75", exceeds: true, thresholdPercent: "5" } })
          : quote();
      }) as never,
      "POST /v1/transactions/transfers": (call) => transferred(call.body as never),
      ...over,
    };
    return { ...open(handlers), queries };
  }
  const toTransfer = async () => {
    await accountReady();
    await act(async () => within(dialog()).getByRole("radio", { name: "Переказ між рахунками" }).click());
  };
  const field = (name: RegExp) => within(dialog()).getByRole<HTMLInputElement>("textbox", { name });

  it("FIN-03@poc FR 29: the transfer mode asks «Рахунок списання», «Рахунок зарахування», «Сума списання» and «Сума зарахування» by labels", async () => {
    setup();
    await toTransfer();
    expect(button(/^Рахунок списання/).textContent).toContain("Поточний");
    await waitFor(() => expect(button(/^Рахунок зарахування/).textContent).toContain("Гривневий"));
    expect(field(/Сума списання/)).toBeTruthy();
    expect(field(/Сума зарахування/)).toBeTruthy();
    expect(dialog().textContent).not.toContain("Категорія");
  });

  it("UX-09@poc FR 9: a transfer opened for a goal is «Новий переказ» with the goal's account as the receiver and another account as the debit", async () => {
    const handlers = {
      ...base([UAH, CURRENT]),
      "GET /v1/transactions/transfer-rate": (() => quote()) as never,
      "POST /v1/transactions/transfers": (call: { body: unknown }) => transferred(call.body as never),
    };
    open(handlers as never, { transferTo: UAH_ID });
    const form = await screen.findByRole("dialog", { name: "Новий переказ" });
    const pick = (name: RegExp) => within(form).getByRole("button", { name });
    await waitFor(() => expect(pick(/^Рахунок списання/).textContent).toContain("Поточний"));
    expect(pick(/^Рахунок зарахування/).textContent).toContain("Гривневий");
  });

  it("FIN-03@poc FR 29: «Рахунок зарахування» does not offer the debit account", async () => {
    setup({}, [CURRENT, UAH, EUR2]);
    await toTransfer();
    await act(async () => button(/^Рахунок зарахування/).click());
    const names = within(dialog())
      .getAllByRole("option")
      .map((o) => o.textContent ?? "");
    expect(names.some((n) => n.includes("Поточний"))).toBe(false);
    expect(names.some((n) => n.includes("Гривневий"))).toBe(true);
  });

  it("FIN-03@poc FR 29: the credit is prefilled from the rate of the date — 100,00 EUR at 43,5 is 4350,00 UAH", async () => {
    const { queries } = setup();
    await toTransfer();
    await typeAmount("100");
    await waitFor(() => expect(field(/Сума зарахування/).value).toMatch(/4\s?350,00/));
    expect(queries[0]).toEqual({ from: "EUR", to: "UAH", date: TODAY });
    expect(plain(dialog().textContent)).toContain("Курс НБУ на 2026-11-02: 1 EUR = 43.5 UAH");
  });

  it("FIN-03@poc FR 29: the prefilled credit is rounded half to even in minor units, no floats (0,05 EUR at 0,5 is 0,02)", async () => {
    const { receivedAtRate } = await import("./newTransaction.ts");
    expect(receivedAtRate("0.05", "0.5", 2, 2)).toBe("0.02");
    expect(receivedAtRate("0.07", "0.5", 2, 2)).toBe("0.04");
    expect(receivedAtRate("100.10", "43.55", 2, 2)).toBe("4359.36");
    expect(receivedAtRate("1000", "0.2791", 0, 2)).toBe("279.10");
  });

  it("FIN-03@poc FR 37: a rate that deviates by more than 5 % — the form warns and the credit stays as entered", async () => {
    const { queries } = setup();
    await toTransfer();
    await typeAmount("100");
    await waitFor(() => expect(field(/Сума зарахування/).value).toMatch(/4\s?350,00/));
    await act(async () => {
      const input = field(/Сума зарахування/);
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "4600" } });
      fireEvent.blur(input);
    });
    await waitFor(() =>
      expect(plain(dialog().textContent)).toContain("відрізняється від курсу НБУ на 5,75 % — понад 5 %"),
    );
    expect(queries.some((q) => q["sent"] === "100.00" && q["received"] === "4600.00")).toBe(true);
  });

  it("VAL-05@accounts AC17: an average central-bank rate is named as such, in the rate line and in the warning", async () => {
    setup({
      "GET /v1/transactions/transfer-rate": (async (_c: unknown, url: URL) =>
        quote({
          source: "FRANKFURTER",
          deviation: url.searchParams.get("sent")
            ? { percent: "5.75", exceeds: true, thresholdPercent: "5" }
            : null,
        })) as never,
    });
    await toTransfer();
    await typeAmount("100");
    await waitFor(() =>
      expect(plain(dialog().textContent)).toContain(
        "Середній курс центробанків на 2026-11-02: 1 EUR = 43.5 UAH",
      ),
    );
    await waitFor(() =>
      expect(plain(dialog().textContent)).toContain(
        "від середнього курсу центробанків на 5,75 % — понад 5 %",
      ),
    );
    expect(dialog().textContent).not.toContain("курсу НБУ");
  });

  it("FIN-03@poc FR 37: no warning while the rate of the entered amounts is within the threshold", async () => {
    setup({
      "GET /v1/transactions/transfer-rate": (async (_c: unknown, url: URL) =>
        quote({
          deviation: url.searchParams.get("sent")
            ? { percent: "0", exceeds: false, thresholdPercent: "5" }
            : null,
        })) as never,
    });
    await toTransfer();
    await typeAmount("100");
    await waitFor(() => expect(field(/Сума зарахування/).value).toMatch(/4\s?350,00/));
    await act(async () => Promise.resolve());
    expect(dialog().textContent).not.toContain("відрізняється від курсу НБУ");
  });

  it("FIN-03@poc AC30: the step «Додатково» of a transfer has no «Статус»", async () => {
    setup();
    await toTransfer();
    await typeAmount("100");
    await waitFor(() => expect(field(/Сума зарахування/).value).not.toBe(""));
    await press("Далі");
    await press("Далі");
    expect(within(dialog()).queryByText("Статус")).toBeNull();
    expect(within(dialog()).queryByRole("radio", { name: "Очікує" })).toBeNull();
  });

  it("FIN-03@poc AC30: 100,00 EUR to 4 600,00 UAH is saved by one createTransfer with amounts in both currencies and no status", async () => {
    const { calls, keys, onCreated, onClose } = setup();
    await toTransfer();
    await typeAmount("100");
    await waitFor(() => expect(field(/Сума зарахування/).value).toMatch(/4\s?350,00/));
    await act(async () => {
      const input = field(/Сума зарахування/);
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "4600" } });
      fireEvent.blur(input);
    });
    await waitFor(() => expect(disabled("Додати транзакцію")).toBe(false));
    await act(async () => button("Додати транзакцію").click());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const post = calls.filter((c) => c.method === "POST");
    expect(post).toHaveLength(1);
    expect(post[0]!.path).toBe("/v1/transactions/transfers");
    expect(post[0]!.body).toEqual({
      fromAccountId: ACC,
      toAccountId: UAH_ID,
      amount: { amount: "100.00", currency: "EUR" },
      received: { amount: "4600.00", currency: "UAH" },
      date: TODAY,
      counterparty: null,
      description: null,
    });
    expect(keys("/v1/transactions/transfers")).toHaveLength(1);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("FIN-03@poc FR 37: «Додати транзакцію» is disabled while the rate loads and enabled when it arrives", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    setup({
      "GET /v1/transactions/transfer-rate": (async () => {
        await gate;
        return quote();
      }) as never,
    });
    await toTransfer();
    await typeAmount("100");
    await waitFor(() => expect(plain(dialog().textContent)).toContain("Завантажуємо курс на дату"));
    expect(disabled("Додати транзакцію")).toBe(true);
    await act(async () => {
      release();
      await gate;
    });
    await waitFor(() => expect(disabled("Додати транзакцію")).toBe(false));
  });

  it("FIN-03@poc FR 37: a 403 on the rate is shown as «Курс недоступний для вашої ролі», the credit is entered by hand", async () => {
    setup({ "GET /v1/transactions/transfer-rate": problem(403, "FORBIDDEN") });
    await toTransfer();
    await typeAmount("100");
    await waitFor(() => expect(dialog().textContent).toContain("Курс недоступний для вашої ролі"));
    expect(dialog().textContent).not.toContain("FORBIDDEN");
    expect(field(/Сума зарахування/).value).toBe("");
    expect(disabled("Додати транзакцію")).toBe(true);
  });

  it("FIN-03@poc FR 37: a 422 on the rate is shown as text about the date, not as the raw problem", async () => {
    setup({ "GET /v1/transactions/transfer-rate": problem(422, "VALIDATION_FAILED") });
    await toTransfer();
    await typeAmount("100");
    await waitFor(() => expect(dialog().textContent).toContain("Курс для цієї дати не знайдено"));
    expect(dialog().textContent).not.toContain("VALIDATION_FAILED");
  });

  it("FIN-03@poc FR 37: «Курс недоступний» (no rate for the date) leaves the credit empty for the user", async () => {
    setup({
      "GET /v1/transactions/transfer-rate": {
        ...quote({ status: "unavailable", rate: null, rateDate: null, source: null }),
      },
    });
    await toTransfer();
    await typeAmount("100");
    await waitFor(() => expect(dialog().textContent).toContain("Курс недоступний. Введіть суму зарахування"));
    expect(field(/Сума зарахування/).value).toBe("");
  });

  it("FIN-03@poc FR 37: a failed quote request (network) is shown as «Не вдалося завантажити курс на дату»", async () => {
    setup({ "GET /v1/transactions/transfer-rate": "network" });
    await toTransfer();
    await typeAmount("100");
    await waitFor(() => expect(dialog().textContent).toContain("Не вдалося завантажити курс на дату"));
  });

  it("FIN-03@poc FR 29: two accounts in one currency — no «Сума зарахування», no rate request, the credit is the same amount", async () => {
    const { queries, calls } = setup({}, [CURRENT, EUR2]);
    await toTransfer();
    await typeAmount("100");
    expect(within(dialog()).queryByRole("textbox", { name: /Сума зарахування/ })).toBeNull();
    await waitFor(() => expect(disabled("Додати транзакцію")).toBe(false));
    await act(async () => button("Додати транзакцію").click());
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(queries).toHaveLength(0);
    expect(
      (calls.find((c) => c.method === "POST")!.body as Record<string, unknown>)["received"],
    ).toBeUndefined();
  });

  it("FIN-03@poc FR 29: a failed transfer save shows the text with the support code and keeps the form", async () => {
    setup({ "POST /v1/transactions/transfers": problem(500, "INTERNAL") });
    await toTransfer();
    await typeAmount("100");
    await waitFor(() => expect(field(/Сума зарахування/).value).not.toBe(""));
    await act(async () => button("Додати транзакцію").click());
    await waitFor(() => expect(dialog().textContent).toContain("Не вдалося зберегти"));
    expect(dialog().textContent).toContain(SUPPORT_ID);
    expect(field(/Сума списання/).value).toMatch(/100/);
  });
});
