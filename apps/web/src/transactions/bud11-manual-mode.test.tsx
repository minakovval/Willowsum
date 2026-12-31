import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CATALOGUES, I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { IMPORT_WIZARD_PATH, resolveRoute } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { NewTransactionDialog } from "./NewTransactionDialog.tsx";
import type { Account, CategoryGroup } from "./newTransaction.ts";

/**
 * BUD-11@poc «Ручний режим без підключення банку» in the web app: a manual expense goes through the one form «Нова
 * транзакція» opened by «+ Додати → Транзакція», with «Імпортувати виписку» in it (FR 2, AC1); «Схожа витрата вже є»
 * after the save, which is never blocked (FR 3, AC4, edge case 1); and what the PoC has not — onboarding «Вести вручну»
 * (FR 1), the reminder «Внести витрати» (FR 9), «Зв'язати з підключеним рахунком» (FR 10). Synthetic data only.
 */
const TODAY = "2026-11-02";
const WALLET = "00000000-0000-4000-8000-000000000011";
const TX = "00000000-0000-4000-8000-0000000000ab";
const CAFES = "00000000-0000-4000-8000-0000000000c4";
const eur = (amount: string) => ({ amount, currency: "EUR" });

const ACCOUNT = {
  id: WALLET,
  kind: "cash",
  group: "cash",
  name: "Гаманець",
  institution: null,
  number: null,
  status: "active",
  closedOn: null,
  source: "manual",
  updatedOn: TODAY,
  inProfileCurrency: { total: eur("140.00"), approximate: false, unavailableCount: 0 },
  currencies: [
    {
      currency: "EUR",
      amount: eur("140.00"),
      equivalent: eur("140.00"),
      rateDate: null,
      approximate: false,
      restricted: false,
    },
  ],
  creditCard: null,
  loan: null,
} as unknown as Account;

const GROUPS: CategoryGroup[] = [
  {
    id: "g1",
    systemKey: null,
    kind: "expense",
    name: "Харчування",
    renamed: false,
    tone: colors["chart-cat-1"].light,
    categories: [
      {
        id: CAFES,
        groupId: "g1",
        systemKey: null,
        kind: "expense",
        name: "Кафе і ресторани",
        renamed: false,
        icon: "shopping-cart",
        color: colors["chart-cat-1"].light,
        iconTone: "white",
        essential: null,
        hidden: false,
        deletable: true,
      },
    ],
  },
] as unknown as CategoryGroup[];

function created(body: { accountId: string; amount: { amount: string; currency: string } }) {
  return {
    id: TX,
    accountId: body.accountId,
    amount: body.amount,
    type: "expense",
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

type Handlers = Record<string, Reply | ((call: { body: unknown }, url: URL) => Reply | Promise<Reply>)>;
const handlers = (similar: Reply): Handlers => ({
  "GET /v1/accounts": { status: 200, body: { items: [ACCOUNT], nextCursor: null } },
  "GET /v1/merchants": { status: 200, body: { items: [] } },
  "GET /v1/categories": { status: 200, body: { groups: GROUPS } },
  "GET /v1/transactions/similar": similar,
  "POST /v1/transactions": (call) => ({ status: 201, body: created(call.body as never) }),
  [`PUT /v1/transactions/${TX}/category`]: { status: 200, body: {} },
});

function open(similar: Reply) {
  const api = fakeApi(handlers(similar));
  const onClose = vi.fn();
  render(
    <I18nProvider initialLocale="uk">
      <AuthApiProvider value={api.client}>
        <NewTransactionDialog open onClose={onClose} today={TODAY} />
      </AuthApiProvider>
    </I18nProvider>,
  );
  return { calls: api.calls, onClose };
}

const dialog = () => screen.getByRole("dialog", { name: "Нова транзакція" });
const press = (name: string | RegExp) => act(() => within(dialog()).getByRole("button", { name }).click());

/** 25,00 € «Кафе і ресторани» today on «Гаманець», then «Додати транзакцію». */
async function addCafe() {
  await waitFor(() =>
    expect(within(dialog()).getByRole("button", { name: /^Рахунок/ }).textContent).toContain("Гаманець"),
  );
  const amount = within(dialog()).getByRole("textbox", { name: /Сума/ });
  await act(async () => {
    fireEvent.focus(amount);
    fireEvent.change(amount, { target: { value: "25" } });
    fireEvent.blur(amount);
  });
  press("Далі");
  await act(async () =>
    within(dialog())
      .getByRole("button", { name: /^Категорія/ })
      .click(),
  );
  await act(async () => within(dialog()).getByRole("option", { name: "Кафе і ресторани" }).click());
  press("Додати транзакцію");
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  localStorage.clear();
  sessionStorage.clear();
  resetNavigationSession();
  resetAuthState();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("BUD-11@poc FR 2: a manual expense through the one form «Нова транзакція»", () => {
  it("BUD-11@poc FR 2, BUD-11@main-flows FR 1: «+ Додати → Транзакція» on «Бюджет» opens «Нова транзакція» with «Імпортувати виписку», which opens the import wizard; there is no other quick-add form", async () => {
    renderAt("#/planning/budget", fakeApi(handlers({ status: 200, body: { similar: false } })).client);
    act(() => screen.getByRole("button", { name: "Додати" }).click());
    const menu = screen.getByRole("menu", { name: "Додати" });
    act(() => within(menu).getByRole("menuitem", { name: "Транзакція" }).click());
    expect(window.location.hash).toBe("#/planning/budget");
    expect(
      screen.getAllByRole("dialog").map((d) => d.getAttribute("aria-label") ?? d.textContent),
    ).toHaveLength(1);
    const link = within(dialog()).getByRole("link", { name: "Додати дані з файлів" });
    expect(link.getAttribute("href")).toBe(`#${IMPORT_WIZARD_PATH}`);
    act(() => link.click());
    expect(screen.queryByRole("dialog")).toBeNull();
    // The link's own navigation ends inside this test: a late one would reach the next test's form and be asked about.
    await waitFor(() => expect(window.location.hash).toBe(`#${IMPORT_WIZARD_PATH}`));
  });

  it("BUD-11@poc AC1 (form): 25 € in «Кафе і ресторани» is saved by «Нова транзакція» as one expense of −25 with its category", async () => {
    const { calls, onClose } = open({ status: 200, body: { similar: false } });
    await addCafe();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([
      expect.objectContaining({ accountId: WALLET, amount: eur("-25.00"), date: TODAY }),
    ]);
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ categoryId: CAFES });
  });
});

describe("BUD-11@poc FR 3: «Схожа витрата вже є» on save", () => {
  it("BUD-11@poc AC4: another 25 € «Кафе і ресторани» today — saved, then «Схожа витрата вже є»; «Готово» closes the form", async () => {
    const { calls, onClose } = open({ status: 200, body: { similar: true } });
    await addCafe();
    const hint = await screen.findByRole("dialog", { name: "Схожа витрата вже є" });
    expect(hint.textContent).toContain("Витрату додано. Перевірте, чи це не повтор.");
    // Asked before the save, with the date, the signed amount and the category; the save went on.
    const asked = calls.findIndex((c) => c.method === "GET" && c.path === "/v1/transactions/similar");
    const posted = calls.findIndex((c) => c.method === "POST" && c.path === "/v1/transactions");
    expect(asked).toBeGreaterThanOrEqual(0);
    expect(posted).toBeGreaterThan(asked);
    expect(onClose).not.toHaveBeenCalled();
    act(() => within(hint).getByRole("button", { name: "Готово" }).click());
    expect(onClose).toHaveBeenCalled();
  });

  const earlier = (id: string, over: Record<string, unknown> = {}) => ({
    ...created({ accountId: WALLET, amount: eur("-25.00") }),
    id,
    counterparty: "Кав’ярня «Синтетична»",
    categoryId: CAFES,
    ...over,
  });
  const listed = (items: unknown[]): Reply => ({ status: 200, body: { items, count: items.length } });

  async function hintWith(list: Reply) {
    const api = fakeApi({
      ...handlers({ status: 200, body: { similar: true } }),
      "GET /v1/transactions": list,
    });
    render(
      <I18nProvider initialLocale="uk">
        <AuthApiProvider value={api.client}>
          <NewTransactionDialog open onClose={vi.fn()} today={TODAY} />
        </AuthApiProvider>
      </I18nProvider>,
    );
    await addCafe();
    const hint = await screen.findByRole("dialog", { name: "Схожа витрата вже є" });
    return { hint, calls: api.calls, text: hint.textContent!.replace(/\s/g, " ") };
  }

  it("BUD-11@poc FR 3: the hint names the earlier expense — name linking to it, amount, date, account — read before the save", async () => {
    const { hint, calls, text } = await hintWith(listed([earlier("earlier-1")]));
    const earlierBlock = within(hint).getByRole("group", { name: "Вже була" });
    const link = within(earlierBlock).getByRole("link", { name: "Кав’ярня «Синтетична»" });
    expect(link.getAttribute("href")).toBe("#/money/transactions/earlier-1");
    // Both expenses, with the same fields, to compare.
    const addedBlock = within(hint).getByRole("group", { name: "Щойно додана" });
    expect(within(addedBlock).getByRole("link").getAttribute("href")).toBe(`#/money/transactions/${TX}`);
    for (const block of [addedBlock, earlierBlock])
      expect(block.textContent!.replace(/\s/g, " ")).toContain("−25,00 € · 2 лист. 2026 р. · Гаманець");
    expect(within(hint).getByRole("button", { name: "Відкрити додану" })).toBeTruthy();
    expect(text).not.toContain("і ще");
    const read = calls.findIndex((c) => c.method === "GET" && c.path === "/v1/transactions");
    expect(read).toBeGreaterThanOrEqual(0);
    expect(read).toBeLessThan(calls.findIndex((c) => c.method === "POST"));
  });

  it("BUD-11@poc FR 3: several matches — the first and how many more; without a name, its category; rows the check does not count are left out", async () => {
    const { hint, text } = await hintWith(
      listed([
        earlier("hidden", { hidden: true }),
        earlier("other-currency", { amount: { amount: "-25.00", currency: "USD" } }),
        earlier("earlier-1", { counterparty: null }),
        earlier("earlier-2"),
        earlier("earlier-3"),
      ]),
    );
    const earlierBlock = within(hint).getByRole("group", { name: "Вже була" });
    expect(within(earlierBlock).getByRole("link", { name: "Кафе і ресторани" }).getAttribute("href")).toBe(
      "#/money/transactions/earlier-1",
    );
    expect(text).toContain("і ще 2 такі витрати");
  });

  it("BUD-11@poc FR 3: when the list cannot be read or does not find it, the hint is as before", async () => {
    const { hint, text } = await hintWith({ status: 503, body: { code: "MODULE_UNAVAILABLE" } });
    expect(text).toContain("Витрату додано. Перевірте, чи це не повтор.");
    expect(within(hint).queryByRole("link")).toBeNull();
    expect(within(hint).getByRole("button", { name: "Відкрити додану" })).toBeTruthy();
  });

  it("BUD-11@poc EC1: the query carries the same date, amount and category the expense is saved with; no hint when the check fails — the save is never blocked", async () => {
    const seen: URL[] = [];
    const api = fakeApi({
      ...handlers({ status: 200, body: { similar: false } }),
      "GET /v1/transactions/similar": (_call, url) => {
        seen.push(url);
        return { status: 503, body: { code: "MODULE_UNAVAILABLE" } };
      },
    });
    const onClose = vi.fn();
    render(
      <I18nProvider initialLocale="uk">
        <AuthApiProvider value={api.client}>
          <NewTransactionDialog open onClose={onClose} today={TODAY} />
        </AuthApiProvider>
      </I18nProvider>,
    );
    await addCafe();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(Object.fromEntries(seen[0]!.searchParams)).toEqual({
      date: TODAY,
      amount: "-25.00",
      currency: "EUR",
      categoryId: CAFES,
    });
    expect(api.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("BUD-11@poc FR 3: without a category or for an income nothing is asked", async () => {
    const { calls, onClose } = open({ status: 200, body: { similar: true } });
    await waitFor(() =>
      expect(within(dialog()).getByRole("button", { name: /^Рахунок/ }).textContent).toContain("Гаманець"),
    );
    const amount = within(dialog()).getByRole("textbox", { name: /Сума/ });
    await act(async () => {
      fireEvent.focus(amount);
      fireEvent.change(amount, { target: { value: "25" } });
      fireEvent.blur(amount);
    });
    press("Додати транзакцію");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.some((c) => c.path === "/v1/transactions/similar")).toBe(false);
  });
});

describe("BUD-11@poc: what the PoC web app has not", () => {
  const texts = [...Object.values(CATALOGUES.uk), ...Object.values(CATALOGUES.en)].map((v) =>
    String(v).toLowerCase(),
  );

  it("BUD-11@poc FR 1: no onboarding step «Вести вручну» — no such text and no onboarding route", () => {
    expect(texts.filter((v) => v.includes("вести вручну") || v.includes("track manually"))).toEqual([]);
    for (const path of ["/onboarding", "/onboarding/manual", "/welcome"])
      expect(resolveRoute(path)).toEqual({ kind: "notFound" });
  });

  it("BUD-11@poc FR 9: no reminder «Внести витрати» — no such text", () => {
    expect(texts.filter((v) => v.includes("внести витрати") || v.includes("enter your expenses"))).toEqual(
      [],
    );
  });

  it("BUD-11@poc FR 10: no «Зв'язати з підключеним рахунком» and no bank connection — no such action text", () => {
    expect(
      texts.filter((v) =>
        [
          "зв'язати з підключеним",
          "зв’язати з підключеним",
          "підключити банк",
          "link to a connected",
          "connect a bank",
        ].some((w) => v.includes(w)),
      ),
    ).toEqual([]);
  });
});
