import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { clearDeleted } from "../transactions/deleted.ts";
import { resetNavigationSession } from "./session.ts";

/**
 * UX-09@ds FR «дія, розпочата з екрана… повертає на той самий екран» (UX guide 11.5): the cross and finishing lead
 * back to the screen the action started from, with its month, tab, filters and scroll. Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const NEW_ID = "00000000-0000-4000-8000-000000000002";
const TX = "00000000-0000-4000-8000-0000000000aa";
const DETAIL = `#/money/transactions/${TX}`;
const eur = (amount: string) => ({ amount, currency: "EUR" });

const TRANSACTION = {
  id: TX,
  accountId: ACC,
  amount: eur("-42.80"),
  type: "expense",
  date: "2026-11-02",
  counterparty: "Сільпо",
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
  recordedAt: "2026-11-02T09:14:00Z",
};
const account = (id: string, name: string) => ({
  id,
  kind: "current",
  group: "cash",
  name,
  institution: null,
  number: { last4: "4417", masked: "••4417" },
  status: "active",
  closedOn: null,
  source: "manual",
  updatedOn: "2026-11-02",
  favourite: false,
  inProfileCurrency: { total: eur("1.00"), approximate: false, unavailableCount: 0 },
  currencies: [],
  creditCard: null,
  loan: null,
});

const HANDLERS: Record<string, Reply> = {
  [`GET /v1/transactions/${TX}`]: { status: 200, body: TRANSACTION },
  [`GET /v1/transactions/${TX}/category`]: {
    status: 200,
    body: { transactionId: TX, categoryId: null, source: "manual" },
  },
  [`DELETE /v1/transactions/${TX}`]: { status: 200, body: { restorableUntil: "2099-01-01T00:00:00Z" } },
  [`GET /v1/accounts/${ACC}`]: { status: 200, body: account(ACC, "Поточний") },
  "GET /v1/accounts": { status: 200, body: { items: [account(ACC, "Поточний")], nextCursor: null } },
  "GET /v1/accounts/banks": {
    status: 200,
    body: {
      items: [],
      nextCursor: null,
      source: { attribution: "НБУ", url: "https://bank.gov.ua", asOf: null },
    },
  },
  "POST /v1/accounts/duplicate-check": { status: 200, body: { duplicate: null } },
  "POST /v1/accounts": { status: 201, body: { id: NEW_ID } },
  "GET /v1/categories": { status: 200, body: { groups: [] } },
  "GET /v1/goals": { status: 200, body: { goals: [] } },
  "POST /v1/goals": { status: 201, body: { id: NEW_ID } },
  "GET /v1/duplicate-proposals": { status: 200, body: { items: [], count: 0, more: false } },
  "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
};

const hash = () => window.location.hash;
/** Moves to a screen as a link does, and waits for the browser's `hashchange`. */
async function go(to: string) {
  if (hash() === to) return;
  const arrived = new Promise<void>((resolve) => {
    window.addEventListener("hashchange", () => resolve(), { once: true });
  });
  await act(async () => {
    window.location.hash = to;
    await arrived;
  });
}
async function back() {
  const arrived = new Promise<void>((resolve) => {
    window.addEventListener("hashchange", () => resolve(), { once: true });
  });
  await act(async () => {
    window.history.back();
    await arrived;
  });
}
const at = (to: string) => waitFor(() => expect(hash()).toBe(to));

/** Opens the app at the first address with nothing known before it, then walks the rest. */
async function walk(...route: string[]) {
  const [first, ...rest] = route as [string, ...string[]];
  await go(first);
  resetNavigationSession();
  renderAt(first, fakeApi(HANDLERS).client);
  for (const step of rest) await go(step);
}

/** The cross of the shown screen: a link on a page of its own, a button in a dialog and in focus mode. */
const cross = async () => {
  const close = await waitFor(() => {
    const found = [
      ...screen.queryAllByRole("link", { name: "Закрити" }),
      ...screen.queryAllByRole("button", { name: "Закрити" }),
    ];
    expect(found.length).toBeGreaterThan(0);
    return found[0]!;
  });
  act(() => void fireEvent.click(close));
};

beforeEach(async () => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  clearDeleted();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
  Object.defineProperty(document.documentElement, "scrollHeight", { value: 0, configurable: true });
});

describe("UX-09@ds FR: the way back from a screen (UX guide 11.5)", () => {
  it.each([
    `#/money/accounts/${ACC}`,
    "#/money/transactions/review",
    "#/money/transactions/pairs",
    "#/import/00000000-0000-4000-8000-0000000000ff/result",
  ])("UX-09@ds: the cross of a transaction opened from %s returns there", async (from) => {
    await walk(from, DETAIL);
    await screen.findByRole("heading", { level: 1, name: "Сільпо" });
    await cross();
    await at(from);
  });

  it("UX-09@ds: a transaction opened from the «similar» dialog of «Нова транзакція» returns past the form", async () => {
    await walk("#/money/transactions/review", "#/money/transactions/new", DETAIL);
    await screen.findByRole("heading", { level: 1, name: "Сільпо" });
    await cross();
    await at("#/money/transactions/review");
  });

  it("UX-09@ds: after «Видалити» the person is back where the transaction was opened from, with «Відмінити»", async () => {
    await walk(`#/money/accounts/${ACC}`, DETAIL);
    await screen.findByRole("heading", { level: 1, name: "Сільпо" });
    await act(async () => screen.getByRole("button", { name: "Ще дії" }).click());
    await act(async () => screen.getByRole("menuitem", { name: /Видалити/ }).click());
    const confirm = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
    await act(async () =>
      within(confirm)
        .getByRole("button", { name: /Видалити/ })
        .click(),
    );
    await at(`#/money/accounts/${ACC}`);
    expect(await screen.findByText("Транзакцію видалено")).toBeTruthy();
  });

  it.each(["#/planning/budget?period=2026-10", "#/planning/budget/plan"])(
    "UX-09@ds: the cross of the budget wizard opened from %s returns there",
    async (from) => {
      await walk(from, "#/planning/budget/new");
      await cross();
      await at(from);
    },
  );

  it.each(["#/planning/debts", "#/money/transactions/review"])(
    "UX-09@ds: the cross of «Новий рахунок» opened from %s returns there",
    async (from) => {
      await walk(from, "#/money/accounts/new?type=loan");
      const form = await screen.findByRole("dialog", { name: "Новий рахунок" });
      act(() => void fireEvent.click(within(form).getByRole("button", { name: "Закрити" })));
      await at(from);
    },
  );

  it("UX-09@poc FR 14: the address of «Ціль» opens the form «Нова ціль» over «Цілі», also after a reload", async () => {
    await walk("#/planning/goals/new");
    expect(await screen.findByRole("dialog", { name: "Нова ціль" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, hidden: true }).textContent).toBe("Цілі");
    expect(screen.queryByText("Тут поки нічого немає")).toBeNull();
  });

  it.each(["#/planning/goals", "#/planning/budget"])(
    "UX-09@poc FR 9, FR 14: the cross of «Нова ціль» opened from %s returns there",
    async (from) => {
      await walk(from, "#/planning/goals/new");
      const form = await screen.findByRole("dialog", { name: "Нова ціль" });
      act(() => void fireEvent.click(within(form).getByRole("button", { name: "Закрити" })));
      await at(from);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("UX-09@poc FR 14: a goal saved from «+ Додати → Ціль» opens on «Цілі», and «Назад» does not reopen the form", async () => {
    await walk("#/planning/budget", "#/planning/goals/new");
    const form = await screen.findByRole("dialog", { name: "Нова ціль" });
    fireEvent.change(within(form).getByRole("textbox", { name: /^Назва/ }), { target: { value: "Диван" } });
    fireEvent.change(within(form).getByRole("textbox", { name: /^Цільова сума/ }), {
      target: { value: "1500" },
    });
    await act(async () => within(form).getByRole("button", { name: "Створити ціль" }).click());
    await at(`#/planning/goals?goal=${NEW_ID}`);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await back();
    expect(hash()).toBe("#/planning/budget");
  });

  it("UX-09@ds: a saved account goes back to «Рахунки», and «Назад» does not reopen the form", async () => {
    await walk("#/planning/budget", "#/money/accounts", "#/money/accounts/new");
    const dialog = () => screen.getByRole("dialog", { name: "Новий рахунок" });
    await screen.findByRole("dialog", { name: "Новий рахунок" });
    const step = () => dialog().querySelector<HTMLElement>(".ws-form-step:not([inert])")!;
    fireEvent.change(within(step()).getByRole("textbox", { name: /^Назва(?! установи)/ }), {
      target: { value: "Щоденний" },
    });
    fireEvent.click(within(dialog()).getByRole("button", { name: "Далі" }));
    await waitFor(() => expect(step().dataset["step"]).toBe("1"));
    fireEvent.change(within(step()).getByRole("textbox", { name: /^Залишок/ }), { target: { value: "10" } });
    fireEvent.click(within(step()).getAllByRole("button", { name: /^Валюта/ })[0]!);
    fireEvent.change(within(step()).getByRole("combobox", { name: "Пошук" }), { target: { value: "EUR" } });
    fireEvent.click(within(within(step()).getByRole("listbox")).getByRole("option", { name: "EUR" }));
    await act(async () => within(dialog()).getByRole("button", { name: "Додати рахунок" }).click());
    await at("#/money/accounts");
    await back();
    expect(hash()).toBe("#/planning/budget");
  });

  it("UX-09@ds: back from an account card «Рахунки» keeps the search and the scroll", async () => {
    await walk("#/money/accounts");
    const search = await screen.findByRole("searchbox");
    fireEvent.change(search, { target: { value: "Пото" } });
    Object.defineProperty(window, "scrollY", { value: 480, configurable: true });
    act(() => void window.dispatchEvent(new Event("scroll")));
    await go(`#/money/accounts/${ACC}`);
    await go("#/money/accounts");
    await waitFor(() => expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("Пото"));
    await waitFor(() => expect(window.scrollTo).toHaveBeenCalledWith(0, 480));
  });

  it("UX-09@ds: the way back restores the scroll position of the screen returned to", async () => {
    await walk("#/money/transactions/review");
    Object.defineProperty(window, "scrollY", { value: 640, configurable: true });
    await go(DETAIL);
    await screen.findByRole("heading", { level: 1, name: "Сільпо" });
    Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
    Object.defineProperty(document.documentElement, "scrollHeight", { value: 5000, configurable: true });
    await cross();
    await at("#/money/transactions/review");
    await waitFor(() => expect(window.scrollTo).toHaveBeenLastCalledWith(0, 640));
  });

  it.each(["#/planning/budget/plan", "#/planning/budget/compare", "#/planning/budget?period=2026-10"])(
    "UX-09@ds: «Бюджет» in the settings opened from %s returns to that tab, also after the other settings tab",
    async (from) => {
      await walk(from, "#/planning/budget/settings/accounts", "#/planning/budget/settings/general");
      const crumbs = await screen.findByRole("navigation", { name: "Хлібні крихти" });
      act(() => void fireEvent.click(within(crumbs).getByRole("link", { name: "Бюджет" })));
      await at(from);
    },
  );

  it("UX-09@ds: settings opened from a page that is not a tab of «Бюджет» lead up to «Бюджет»", async () => {
    await walk("#/money/transactions", "#/planning/budget/settings/accounts");
    const crumbs = await screen.findByRole("navigation", { name: "Хлібні крихти" });
    act(() => void fireEvent.click(within(crumbs).getByRole("link", { name: "Бюджет" })));
    await at("#/planning/budget");
  });

  it.each([
    [DETAIL, "#/money/transactions"],
    ["#/planning/budget/new", "#/planning/budget"],
    ["#/money/accounts/new", "#/money/accounts"],
  ])("UX-09@ds: with no origin (a direct link or a reload) %s closes to %s", async (screenAt, fallback) => {
    await go("#/planning/goals");
    // A reload: the history holds an earlier page, but this document has not shown it.
    await walk(screenAt);
    await cross();
    await at(fallback);
    // The closed screen is replaced, so «Назад» does not bounce back into it.
    await back();
    expect(hash()).not.toBe(screenAt);
  });

  it("UX-09@ds, FR 14: with no origin (a direct link or a reload) «Нова ціль» closes to «Цілі»", async () => {
    await go("#/planning/budget");
    await walk("#/planning/goals/new");
    await cross();
    await at("#/planning/goals");
    await back();
    expect(hash()).toBe("#/planning/budget");
  });

  it("UX-09@ds: after the way back «Назад» goes further back, not into the closed screen again", async () => {
    await walk("#/planning/budget", "#/money/transactions/review", DETAIL);
    await screen.findByRole("heading", { level: 1, name: "Сільпо" });
    await cross();
    await at("#/money/transactions/review");
    await back();
    expect(hash()).toBe("#/planning/budget");
  });

  it("UX-09@ds: an address named by the link itself is never followed", async () => {
    await walk(`${DETAIL}?returnTo=https://example.org&from=//example.org`);
    await cross();
    await at("#/money/transactions");
    expect(window.location.origin).toBe("http://localhost:3000");
  });
});
