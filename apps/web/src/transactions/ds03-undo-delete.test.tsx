import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, problem, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { clearDeleted } from "./deleted.ts";

/**
 * DS-03@poc AC6, AC10 (UI part; the server is #1091): «Відмінити» in the toast after «Видалити» puts the transaction
 * back, «Скасувати» in the dialog changes nothing, «Нічого не знайдено» after a search offers «Скинути пошук». Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const TX = "00000000-0000-4000-8000-0000000000aa";
const DETAIL = `#/money/transactions/${TX}`;
const LIST = "#/money/transactions";
const UNTIL = "2026-12-04T10:01:00.000Z";

const row = {
  id: TX,
  accountId: ACC,
  amount: { amount: "-42.80", currency: "EUR" },
  type: "expense",
  date: "2026-11-02",
  counterparty: "Сільпо",
  description: "Продукти",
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
const none = {
  total: null,
  converted: false,
  approximate: false,
  nearestRateCount: 0,
  partial: false,
  noRateCount: 0,
};
const ACCOUNT = {
  id: ACC,
  kind: "current",
  group: "cash",
  name: "Поточний",
  institution: null,
  number: { last4: "4417", masked: "••4417" },
  status: "active",
  closedOn: null,
  source: "manual",
  updatedOn: "2026-11-02",
  favourite: false,
  inProfileCurrency: { total: { amount: "1.00", currency: "EUR" }, approximate: false, unavailableCount: 0 },
  currencies: [],
  creditCard: null,
  loan: null,
};

type Handlers = Record<string, Reply | ((...a: never[]) => Reply | Promise<Reply>)>;
function handlers(over: Handlers = {}): Handlers {
  return {
    "GET /v1/transactions": (_c: unknown, url: URL) => {
      const empty = (url.searchParams.get("filter") ?? "") !== "";
      const items = empty ? [] : [row];
      return {
        status: 200,
        body: {
          items,
          page: 1,
          pageSize: 25,
          count: items.length,
          from: items.length,
          to: items.length,
          summary: { income: none, expense: none, difference: none },
        },
      };
    },
    [`GET /v1/transactions/${TX}`]: { status: 200, body: row },
    [`GET /v1/transactions/${TX}/category`]: {
      status: 200,
      body: { transactionId: TX, categoryId: null, source: "manual" },
    },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
    [`GET /v1/accounts/${ACC}`]: { status: 200, body: ACCOUNT },
    "GET /v1/accounts": { status: 200, body: { items: [ACCOUNT], nextCursor: null } },
    "GET /v1/duplicate-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/merchants": { status: 200, body: { items: [] } },
    [`DELETE /v1/transactions/${TX}`]: { status: 200, body: { deleted: true, restorableUntil: UNTIL } },
    [`POST /v1/transactions/${TX}/restore`]: { status: 200, body: row },
    ...over,
  } as Handlers;
}

function open(h: Handlers, hash = DETAIL) {
  const api = fakeApi(h as never);
  renderAt(hash, api.client);
  return api;
}
/** The toast: the one status region that holds the given text. */
const toastWith = async (text: string) =>
  (await screen.findByText(text, { exact: false })).closest<HTMLElement>("[role=status]")!;
const calls = (api: ReturnType<typeof open>, method: string) => api.calls.filter((c) => c.method === method);

async function deleteIt() {
  await screen.findByRole("heading", { level: 1, name: "Сільпо" });
  await act(async () => screen.getByRole("button", { name: "Ще дії" }).click());
  const item = within(screen.getByRole("menu", { name: "Ще дії" }))
    .getAllByRole("menuitem")
    .find((i) => i.textContent?.includes("Видалити"))!;
  await act(async () => item.click());
}
const confirmDelete = () =>
  act(async () =>
    within(screen.getByRole("alertdialog", { name: /^Видалити\s«Сільпо»,\s−42,80\s€\sвід\s2\sлистопада\?$/ }))
      .getByRole("button", { name: "Видалити транзакцію" })
      .click(),
  );

beforeEach(() => {
  // The year is written only for a date of another year, so the tests run on a fixed day of 2026.
  vi.setSystemTime(new Date("2026-12-04T10:00:00Z"));
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  clearDeleted();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("DS-03@poc AC10: «Відмінити» after «Видалити»", () => {
  it("DS-03@poc AC10: the toast after «Видалити» names its action «Відмінити» and closes with «Закрити»; «Відмінити» calls the restore endpoint and says the transaction is back", async () => {
    const api = open(handlers());
    await deleteIt();
    await confirmDelete();
    await waitFor(() => expect(window.location.hash).toBe(LIST));
    const toast = await toastWith("Транзакцію видалено");
    expect(toast.textContent).toContain("Транзакцію видалено");
    expect(within(toast).getByRole("button", { name: "Закрити" })).toBeTruthy();
    expect(within(toast).queryByRole("button", { name: "Скасувати" })).toBeNull();
    expect(calls(api, "POST").some((c) => c.path.endsWith("/restore"))).toBe(false);
    await act(async () => within(toast).getByRole("button", { name: "Відмінити" }).click());
    await waitFor(() =>
      expect(calls(api, "POST").map((c) => c.path)).toEqual([`/v1/transactions/${TX}/restore`]),
    );
    expect(await toastWith("Транзакцію повернуто")).toBeTruthy();
    // The list is asked again: the row is back.
    await screen.findByRole("link", { name: /^Сільпо,/ });
  });

  it("DS-03@poc AC10: a refused «Відмінити» (the window is over) shows «Помилка. …» that stays until closed", async () => {
    open(
      handlers({
        [`POST /v1/transactions/${TX}/restore`]: problem(404, "NOT_FOUND"),
      }),
    );
    await deleteIt();
    await confirmDelete();
    await act(async () =>
      within(await toastWith("Транзакцію видалено"))
        .getByRole("button", { name: "Відмінити" })
        .click(),
    );
    const toast = await screen.findByText("Помилка. Не вдалося відмінити видалення. Спробуйте ще раз.");
    expect(toast.closest("[role=status]")).toBeTruthy();
  });

  it("DS-03@poc AC10: a failed call of «Відмінити» (the network is down, or the call throws) shows the failure toast, not an unhandled rejection", async () => {
    open(
      handlers({
        [`POST /v1/transactions/${TX}/restore`]: () => {
          throw new Error("offline");
        },
      }),
    );
    await deleteIt();
    await confirmDelete();
    await act(async () =>
      within(await toastWith("Транзакцію видалено"))
        .getByRole("button", { name: "Відмінити" })
        .click(),
    );
    expect(
      await screen.findByText("Помилка. Не вдалося відмінити видалення. Спробуйте ще раз."),
    ).toBeTruthy();
  });

  it("DS-03@poc AC10: an imported transaction is hidden, not deleted (restorableUntil null): no toast", async () => {
    open(
      handlers({
        [`DELETE /v1/transactions/${TX}`]: { status: 200, body: { deleted: true, restorableUntil: null } },
      }),
    );
    await deleteIt();
    await confirmDelete();
    await waitFor(() => expect(window.location.hash).toBe(LIST));
    await screen.findByRole("link", { name: /^Сільпо,/ });
    expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull();
  });

  it("DS-03@poc AC10: in the dialog of the same page «Скасувати» closes it without changes: nothing is deleted, no toast", async () => {
    const api = open(handlers());
    await deleteIt();
    const dialog = screen.getByRole("alertdialog", {
      name: /^Видалити\s«Сільпо»,\s−42,80\s€\sвід\s2\sлистопада\?$/,
    });
    await act(async () => within(dialog).getByRole("button", { name: "Скасувати" }).click());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(calls(api, "DELETE")).toEqual([]);
    expect(window.location.hash).toBe(DETAIL);
    expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull();
  });
});

describe("DS-03@poc AC6: «Нічого не знайдено»", () => {
  it("DS-03@poc AC6, CMP-23@poc AC2: a search with no results shows «Нічого не знайдено» with the advice to check the spelling and one action «Скинути пошук»", async () => {
    open(handlers(), LIST);
    await screen.findByRole("link", { name: /^Сільпо,/ });
    fireEvent.change(
      within(screen.getByRole("toolbar", { name: "Керування списком" })).getByRole("searchbox"),
      {
        target: { value: "ikea" },
      },
    );
    const state = (await screen.findByRole("region", { name: "Нічого не знайдено" })) as HTMLElement;
    expect(state.textContent).toContain(
      "За запитом «ikea» транзакцій немає. Перевірте написання або скиньте пошук.",
    );
    expect(state.textContent).not.toContain("фільтри");
    expect(
      within(state)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Скинути пошук"]);
    expect(within(state).queryAllByRole("link")).toEqual([]);
    expect(screen.queryByText("Скинути фільтри")).toBeNull();
  });
});
