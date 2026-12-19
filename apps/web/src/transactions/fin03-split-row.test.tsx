import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import { fakeApi, plain, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";

/**
 * FIN-03@poc FR 23 (BUD-13@poc FR 8, FIN-03@main-flows FR 8; #1661): a split transaction in the list shows «розділено» and
 * its first part category; a split made in the panel reaches the list without a reload. Synthetic data only.
 */
const HOME = "00000000-0000-4000-8000-0000000000c2";
const ACC = "00000000-0000-4000-8000-000000000001";
const FOOD = "00000000-0000-4000-8000-0000000000c1";
const TX = "00000000-0000-4000-8000-0000000000aa";

function tx(over: Record<string, unknown> = {}) {
  return {
    id: TX,
    accountId: ACC,
    amount: { amount: "-42.80", currency: "EUR" },
    type: "expense",
    date: "2026-11-02",
    counterparty: "Сільпо",
    description: "Продукти на тиждень",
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
    ...over,
  };
}

const GROUPS = [
  {
    id: "g1",
    systemKey: null,
    kind: "expense",
    name: "Харчування",
    renamed: false,
    tone: colors["chart-cat-1"].light,
    categories: [
      {
        id: FOOD,
        groupId: "g1",
        systemKey: null,
        kind: "expense",
        name: "Продукти",
        renamed: false,
        icon: "budget",
        color: colors["chart-cat-1"].light,
        iconTone: "white",
        essential: null,
        hidden: false,
        deletable: true,
      },
      {
        id: HOME,
        groupId: "g1",
        systemKey: null,
        kind: "expense",
        name: "Дім",
        renamed: false,
        icon: "budget",
        color: colors["chart-cat-1"].light,
        iconTone: "white",
        essential: null,
        hidden: false,
        deletable: true,
      },
    ],
  },
];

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

const LIST = "#/money/transactions";
const OTHER_TX = "00000000-0000-4000-8000-0000000000bb";
const summary = Object.fromEntries(
  ["income", "expense", "difference"].map((k) => [
    k,
    {
      total: null,
      converted: false,
      approximate: false,
      nearestRateCount: 0,
      partial: false,
      noRateCount: 0,
    },
  ]),
);
const rows = () => [
  tx({ source: "import" }),
  tx({ id: OTHER_TX, counterparty: "Uklon", description: "Поїздка", source: "import" }),
];

type Handlers = Record<string, Reply | (() => Reply | Promise<Reply>)>;
function handlers(over: Handlers = {}): Handlers {
  return {
    "GET /v1/transactions": {
      status: 200,
      body: { items: rows(), page: 1, pageSize: 25, count: 2, from: 1, to: 2, summary },
    },
    [`GET /v1/transactions/${TX}`]: { status: 200, body: rows()[0] },
    [`GET /v1/transactions/${OTHER_TX}`]: { status: 200, body: rows()[1] },
    [`GET /v1/transactions/${TX}/category`]: {
      status: 200,
      body: { transactionId: TX, categoryId: FOOD, source: "merchant" },
    },
    [`GET /v1/transactions/${OTHER_TX}/category`]: {
      status: 200,
      body: { transactionId: OTHER_TX, categoryId: FOOD, source: "merchant" },
    },
    "GET /v1/categories": { status: 200, body: { groups: GROUPS } },
    "GET /v1/accounts": { status: 200, body: { items: [ACCOUNT], nextCursor: null } },
    [`GET /v1/accounts/${ACC}`]: { status: 200, body: ACCOUNT },
    "GET /v1/duplicate-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    ...over,
  };
}

function open(over: Handlers = {}) {
  const api = fakeApi(handlers(over));
  renderAt(LIST, api.client);
  return api;
}
const rowLink = (name: string) => screen.findByRole("link", { name: new RegExp(`^${name},`) });
const panel = () => screen.getByRole("complementary");

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

vi.setConfig({ testTimeout: 20000 });

const part = (categoryId: string, amount: string) => ({
  categoryId,
  month: null,
  amount: { amount, currency: "EUR" },
});
const PARTS = [part(FOOD, "-30.00"), part(HOME, "-12.80")];

describe("FIN-03@poc FR 23: a split transaction in the list", () => {
  it("FIN-03@poc FR 23, BUD-13@poc FR 8: a split by categories shows «розділено» and the first part's category, not the transaction's own", async () => {
    const split = tx({ split: { mode: "categories", needsReview: false, parts: PARTS } });
    open({
      "GET /v1/transactions": {
        status: 200,
        body: { items: [split], page: 1, pageSize: 25, count: 1, from: 1, to: 1, summary },
      },
      // The transaction's own category stays the one it had before the split.
      [`GET /v1/transactions/${TX}/category`]: {
        status: 200,
        body: { transactionId: TX, categoryId: HOME, source: "manual" },
      },
    });
    const row = (await rowLink("Сільпо")).closest("tr")!;
    expect(plain(row.textContent)).toContain("розділено");
    expect(within(row).getByText("Продукти")).toBeTruthy();
    expect(within(row).queryByText("Дім")).toBeNull();
  });

  it("FIN-03@poc FR 23: a transaction split in the panel shows «розділено» and the first part in its row without a reload — the list is read again", async () => {
    const state = { row: tx({ source: "import" }) };
    const api = open({
      "GET /v1/transactions": () => ({
        status: 200,
        body: { items: [state.row], page: 1, pageSize: 25, count: 1, from: 1, to: 1, summary },
      }),
      [`GET /v1/transactions/${TX}`]: () => ({ status: 200, body: state.row }),
      [`GET /v1/transactions/${TX}/category`]: {
        status: 200,
        body: { transactionId: TX, categoryId: HOME, source: "manual" },
      },
      [`POST /v1/transactions/${TX}/split`]: () => {
        state.row = tx({
          source: "import",
          split: { mode: "categories", needsReview: false, parts: PARTS },
        });
        return { status: 200, body: state.row };
      },
    });
    const link = await rowLink("Сільпо");
    expect(plain(link.closest("tr")!.textContent)).not.toContain("розділено");
    await act(async () => link.click());
    await screen.findByRole("heading", { level: 2, name: "Сільпо" });
    await act(async () => within(panel()).getByRole("button", { name: "Ще дії" }).click());
    await act(async () => screen.getByRole("menuitem", { name: "Розділити" }).click());
    const dialog = await screen.findByRole("dialog", { name: "Розділити транзакцію" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "На кілька місяців" }));
    fireEvent.change(within(dialog).getByLabelText(/^Категорія$/), { target: { value: FOOD } });
    await act(async () => within(dialog).getByRole("button", { name: "Зберегти" }).click());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const reads = () => api.calls.filter((c) => `${c.method} ${c.path}` === "GET /v1/transactions").length;
    await waitFor(() => expect(reads()).toBe(2));
    await waitFor(() => {
      const row = screen.getByRole("link", { name: /^Сільпо,/ }).closest("tr")!;
      expect(plain(row.textContent)).toContain("розділено");
      expect(within(row).getByText("Продукти")).toBeTruthy();
    });
  });
});
