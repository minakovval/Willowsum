import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { ColumnPickerDemo } from "../pages/GalleryTokensPage.tsx";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";

/** CMP-63@PoC v2 on the S-046 «Транзакції» list: the picker hides columns, the choice is kept per user. Synthetic data. */
const ACC = "00000000-0000-4000-8000-000000000001";
const eur = (amount: string) => ({ amount, currency: "EUR" });
const row = (n: number) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  accountId: ACC,
  amount: eur(`-${n}.50`),
  type: "expense",
  date: "2026-10-30",
  counterparty: `Мерчант ${n}`,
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
  recordedAt: "2026-10-31T09:14:00Z",
});
const none = {
  total: eur("0.00"),
  converted: false,
  approximate: false,
  nearestRateCount: 0,
  partial: false,
  noRateCount: 0,
};
const session = (email: string): Reply => ({ status: 200, body: { name: "Тест", email } });

function open(email: string) {
  const items = [row(1), row(2)];
  const categories = Object.fromEntries(
    items.map((r) => [
      `GET /v1/transactions/${r.id}/category`,
      { status: 200, body: { transactionId: r.id, categoryId: null, source: "manual" } },
    ]),
  );
  const api = fakeApi({
    ...categories,
    "GET /v1/session": session(email),
    "GET /v1/transactions": {
      status: 200,
      body: {
        items,
        page: 1,
        pageSize: 25,
        count: 2,
        from: 1,
        to: 2,
        summary: { currency: "EUR", income: none, expense: none, difference: none },
      },
    },
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/merchants": { status: 200, body: { items: [] } },
  });
  renderAt("#/money/transactions", api.client);
}

const heads = () =>
  [...document.querySelectorAll<HTMLElement>(".tx-table thead th")]
    .filter((th) => !th.matches(".ws-dtable-select"))
    .map((th) => th.textContent?.replace(/[▲▼↕]$/, ""));
const loaded = () => screen.findByRole("link", { name: /^Мерчант 1,/ });
const panel = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Колонки" }));
  return screen.getByRole("dialog", { name: "Колонки" });
};
const keys = () => Object.keys(localStorage).filter((k) => k.startsWith("ws:columns:"));

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  localStorage.clear();
  sessionStorage.clear();
  resetNavigationSession();
  resetAuthState();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CMP-63@PoC v2: the column picker of the transactions list", () => {
  it("CMP-63@PoC v2 AC1: clearing «Категорія» removes the column from the table at once; «Контрагент» and «Сума» are always on", async () => {
    open("ada@example.test");
    await loaded();
    expect(heads()).toEqual(["Контрагент", "Категорія", "Рахунок", "Дата і час", "Сума"]);
    const dialog = await panel();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Категорія" }));
    expect(heads()).toEqual(["Контрагент", "Рахунок", "Дата і час", "Сума"]);
    expect((within(dialog).getByRole("checkbox", { name: /Контрагент/ }) as HTMLInputElement).disabled).toBe(
      true,
    );
    expect((within(dialog).getByRole("checkbox", { name: /Сума/ }) as HTMLInputElement).disabled).toBe(true);
  });

  it("CMP-63@PoC v2 AC3: two hidden columns are still hidden after a reload for the same user, a hash (not the address) is in the key, and another user sees all columns", async () => {
    open("ada@example.test");
    await loaded();
    const dialog = await panel();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Категорія" }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Рахунок" }));
    await waitFor(() => expect(keys()).toHaveLength(1));
    expect(keys()[0]).not.toContain("ada");
    cleanup();
    sessionStorage.clear();
    resetNavigationSession();
    open("ada@example.test");
    await loaded();
    await waitFor(() => expect(heads()).toEqual(["Контрагент", "Дата і час", "Сума"]), { timeout: 8000 });
    cleanup();
    sessionStorage.clear();
    resetNavigationSession();
    open("bob@example.test");
    await loaded();
    expect(heads()).toEqual(["Контрагент", "Категорія", "Рахунок", "Дата і час", "Сума"]);
  }, 20000);

  it("CMP-63@PoC v2 AC3: storage that throws or holds another shape never breaks the list", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    open("ada@example.test");
    await loaded();
    const dialog = await panel();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Категорія" }));
    expect(heads()).not.toContain("Категорія");
  });

  it("CMP-63@PoC v2 AC4: «Скинути до типових» brings every column back and the saved choice is emptied", async () => {
    open("ada@example.test");
    await loaded();
    const dialog = await panel();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Категорія" }));
    await waitFor(() => expect(keys()).toHaveLength(1));
    act(() => within(dialog).getByRole("button", { name: "Скинути до типових" }).click());
    expect(heads()).toEqual(["Контрагент", "Категорія", "Рахунок", "Дата і час", "Сума"]);
    expect(localStorage.getItem(keys()[0]!)).toBe("[]");
  });

  it("CMP-63@PoC v2 gallery: the entry /gallery/tokens#g-column-picker hides a column of its table with the real picker", () => {
    render(
      <I18nProvider>
        <ColumnPickerDemo />
      </I18nProvider>,
    );
    const grid = screen.getByRole("table", { name: "Таблиця з вибором колонок" });
    expect(within(grid).getByText("Категорія")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Колонки" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Категорія" }));
    expect(within(grid).queryByText("Категорія")).toBeNull();
  });
});
