import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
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

/**
 * FIN-03@PoC FR 37, AC32 (owner decision 2026-11-26): S-047 «Редагувати» — merchant, type and description of one
 * transaction (canvas PocMoneyTxDetailTexts, section «Редагування»). The fake API answers as the server does.
 * Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const FOOD = "00000000-0000-4000-8000-0000000000c1";
const TX = "00000000-0000-4000-8000-0000000000aa";
const DETAIL = `#/money/transactions/${TX}`;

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
    tone: "#5872D2",
    categories: [
      {
        id: FOOD,
        groupId: "g1",
        systemKey: null,
        kind: "expense",
        name: "Продукти",
        renamed: false,
        icon: "budget",
        color: "#5872D2",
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

type Handlers = Record<string, Reply | ((call: { body?: unknown }) => Reply | Promise<Reply>)>;

const SPOTIFY = "00000000-0000-4000-8000-0000000000d1";
const MERCHANTS = {
  items: [
    { id: SPOTIFY, name: "Spotify", mergedInto: null, renamed: false, transactionCount: 4 },
    {
      id: "00000000-0000-4000-8000-0000000000d2",
      name: "PayPal",
      mergedInto: null,
      renamed: false,
      transactionCount: 4,
    },
  ],
};
const IMPORTED = {
  source: "imported",
  counterparty: "PAYPAL",
  description: null,
  bankDescription: "PAYPAL *SPOTIFY",
  amount: { amount: "-9.99", currency: "EUR" },
};

const dialog = () => screen.getByRole("dialog");
const button = (name: string | RegExp) => within(dialog()).getByRole("button", { name });

function open(row: ReturnType<typeof tx>, over: Handlers = {}) {
  const api = fakeApi({
    [`GET /v1/transactions/${TX}`]: () => ({ status: 200, body: current }),
    [`GET /v1/transactions/${TX}/category`]: {
      status: 200,
      body: { transactionId: TX, categoryId: FOOD, source: "merchant" },
    },
    [`GET /v1/transactions/${TX}/merchant`]: () => ({
      status: 200,
      body: {
        transactionId: TX,
        originalDescription: current.counterparty,
        channel: null,
        merchant: { id: SPOTIFY, name: String(current.counterparty), initials: "S", mergedInto: null },
        joinedFrom: null,
      },
    }),
    "GET /v1/merchants": { status: 200, body: MERCHANTS },
    "GET /v1/categories": { status: 200, body: { groups: GROUPS } },
    [`GET /v1/accounts/${ACC}`]: { status: 200, body: ACCOUNT },
    "GET /v1/duplicate-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    ...over,
  });
  current = row;
  renderAt(DETAIL, api.client);
  return api;
}
let current = tx();

const loaded = () => waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toBeTruthy());
async function openEdit() {
  await loaded();
  // The heading is on the page while the row still loads (skeleton); the edit button appears once it is loaded.
  const edit = await screen.findByRole("button", { name: "Редагувати" });
  await act(async () => edit.click());
  await screen.findByRole("dialog", { name: "Редагувати транзакцію" });
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("FIN-03@PoC FR 37: the details change the merchant, the type and the description", () => {
  it("FIN-03@PoC AC32: imported −9,99 € «PAYPAL» (bank «PAYPAL *SPOTIFY») — «Spotify» chosen and the description «Сімейна підписка» saved send the counterparty and the description only, never the bank's description or the amount", async () => {
    const api = open(tx(IMPORTED), {
      [`PATCH /v1/transactions/${TX}`]: (call) => {
        current = tx({ ...IMPORTED, ...(call.body as object) });
        return { status: 200, body: current };
      },
    });
    await openEdit();
    await act(async () => button(/^Мерчант/).click());
    await act(async () =>
      within(dialog())
        .getByRole("option", { name: /^Spotify/ })
        .click(),
    );
    fireEvent.change(within(dialog()).getByRole("textbox", { name: "Опис" }), {
      target: { value: "Сімейна підписка" },
    });
    await act(async () => button("Зберегти").click());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const patch = api.calls.find((c) => c.method === "PATCH");
    expect(patch?.path).toBe(`/v1/transactions/${TX}`);
    expect(patch?.body).toEqual({ counterparty: "Spotify", description: "Сімейна підписка" });
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Spotify"));
    expect(screen.getByText("Сімейна підписка")).toBeTruthy();
    expect(document.body.textContent).toContain("PAYPAL *SPOTIFY");
  });

  it("FIN-03@PoC AC32: the merchant field says the choice is for this transaction only and renaming is a separate action", async () => {
    open(tx(IMPORTED));
    await openEdit();
    expect(within(dialog()).getByText(/лише цієї транзакції/)).toBeTruthy();
    expect(within(dialog()).getByText(/«Перейменувати мерчанта»/)).toBeTruthy();
  });

  it("FIN-03@PoC AC32: for the imported transaction there is no «Дохід» — «Витрата» and «Переказ» only; a manual one has all three", async () => {
    open(tx(IMPORTED));
    await openEdit();
    expect(
      within(dialog())
        .getAllByRole("radio")
        .map((r) => r.parentElement?.textContent),
    ).toEqual(["Витрата", "Переказ"]);
    cleanup();
    open(tx());
    await openEdit();
    expect(
      within(dialog())
        .getAllByRole("radio")
        .map((r) => r.parentElement?.textContent),
    ).toEqual(["Витрата", "Дохід", "Переказ"]);
  });

  it("FIN-03@PoC FR 37: «Витрата» → «Дохід» of a manual transaction sends the amount with the other sign", async () => {
    const api = open(tx(), {
      [`PATCH /v1/transactions/${TX}`]: (call) => {
        current = tx({ type: "income", ...(call.body as object) });
        return { status: 200, body: current };
      },
    });
    await openEdit();
    await act(async () => within(dialog()).getByRole("radio", { name: "Дохід" }).click());
    await act(async () => button("Зберегти").click());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.calls.find((c) => c.method === "PATCH")?.body).toEqual({
      amount: { amount: "42.80", currency: "EUR" },
    });
  });

  it("FIN-03@PoC AC32: «Переказ» shows the candidates of the other side and changes nothing until «Поєднати в пару» is confirmed", async () => {
    const OTHER_SIDE = "00000000-0000-4000-8000-0000000000cc";
    const api = open(tx(IMPORTED), {
      [`GET /v1/transactions/${TX}/transfer-candidates`]: {
        status: 200,
        body: {
          transaction: { transactionId: TX, accountId: ACC, amount: IMPORTED.amount, date: "2026-11-02" },
          items: [
            {
              transactionId: OTHER_SIDE,
              accountId: ACC,
              amount: { amount: "9.99", currency: "EUR" },
              date: "2026-11-02",
              counterparty: "Синтетичний вклад",
              description: null,
              kind: "same-currency",
              difference: null,
              bankRate: null,
              rate: null,
              markable: true,
            },
          ],
          more: false,
        },
      },
      [`POST /v1/transactions/${TX}/transfer`]: () => {
        current = tx({ ...IMPORTED, transfer: { id: "x" } });
        return { status: 200, body: current };
      },
    });
    await openEdit();
    await act(async () => within(dialog()).getByRole("radio", { name: "Переказ" }).click());
    await act(async () => button("Обрати другу сторону").click());
    await screen.findByText("Синтетичний вклад", { exact: false });
    expect(api.calls.filter((c) => c.method === "PATCH" || c.method === "POST")).toEqual([]);
    await act(async () => within(screen.getByRole("dialog")).getByRole("radio").click());
    await act(async () => button("Поєднати в пару").click());
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({ counterpartId: OTHER_SIDE }),
    );
  });

  it("FIN-03@PoC FR 37: a refused save keeps the dialog open with the error and its code", async () => {
    open(tx(), {
      [`PATCH /v1/transactions/${TX}`]: problem(400, "VALIDATION_FAILED"),
    });
    await openEdit();
    fireEvent.change(within(dialog()).getByRole("textbox", { name: "Опис" }), { target: { value: "Нове" } });
    await act(async () => button("Зберегти").click());
    expect(await within(dialog()).findByText(/Перевірте значення/)).toBeTruthy();
    expect(plain(dialog().textContent)).toContain(SUPPORT_ID);
  });
});
