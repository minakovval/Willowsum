import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, plain, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { resetReviewCount } from "./reviewCount.ts";

/**
 * IMP-03@poc FR 28–31: what «Пари» shows of the pairs the system joins and of one refund that several purchases fit.
 * Synthetic data only; the fake API answers as the server does with the flag `transactions.obvious-pairs` on.
 */
const CARD = "00000000-0000-4000-8000-000000000001";
const SAVINGS = "00000000-0000-4000-8000-000000000002";
const OUT = "00000000-0000-4000-8000-0000000000a1";
const INN = "00000000-0000-4000-8000-0000000000a2";
const EARLY = "00000000-0000-4000-8000-0000000000b1";
const LATE = "00000000-0000-4000-8000-0000000000b2";
const REFUND = "00000000-0000-4000-8000-0000000000b3";
/** The id of a confirmed transfer is the pair's own, not an operation's. */
const TRANSFER = "00000000-0000-4000-8000-0000000000c1";
const eur = (amount: string) => ({ amount, currency: "EUR" });

const account = (id: string, name: string) => ({
  id,
  kind: "current",
  group: "cash",
  name,
  institution: null,
  number: { last4: "0000", masked: "••0000" },
  status: "active",
  closedOn: null,
  source: "manual",
  updatedOn: "2026-10-31",
  favourite: false,
  inProfileCurrency: { total: eur("1.00"), approximate: false, unavailableCount: 0 },
  currencies: [],
  creditCard: null,
  loan: null,
});

const side = (transactionId: string, accountId: string, amount: string, date: string) => ({
  transactionId,
  accountId,
  amount: eur(amount),
  date,
  counterparty: "Крамниця Тест",
  description: null,
  categoryId: null,
});

const confirmed = (over: Record<string, unknown>) => ({
  id: TRANSFER,
  pairKind: "transfer",
  kind: "same-currency",
  outflow: side(OUT, CARD, "-500.00", "2026-10-10"),
  inflow: side(INN, SAVINGS, "500.00", "2026-10-11"),
  date: "2026-10-10",
  fee: null,
  currencyDifference: null,
  rate: null,
  feeCategoryId: null,
  joinedBySystem: false,
  ...over,
});

const option = (transactionId: string, date: string, evidence: string[]) => ({
  ...side(transactionId, CARD, "-80.00", date),
  score: 95,
  confidence: "medium",
  evidence: evidence.map((code) => ({ code, days: null, points: 10 })),
});

const REFUND_LIST = {
  pairKind: "refund",
  kind: "refund",
  confidence: "medium",
  score: 95,
  date: "2026-10-10",
  outflow: side(LATE, CARD, "-80.00", "2026-10-10"),
  inflow: side(REFUND, CARD, "80.00", "2026-10-12"),
  shortfall: eur("0.00"),
  fee: null,
  rate: null,
  converted: null,
  difference: null,
  bankRate: null,
  rateBand: null,
  ambiguousWith: [{ transactionId: EARLY, score: 95 }],
  evidence: [{ code: "same-merchant", days: null, points: 40 }],
  purchases: [
    option(EARLY, "2026-10-03", ["same-merchant", "exact-amount"]),
    option(LATE, "2026-10-10", ["same-merchant", "partial-refund"]),
  ],
};

const ok = (body: unknown): Reply => ({ status: 200, body });

function page(
  proposals: unknown[],
  pairs: unknown[],
  extra: Record<string, Reply | ((...a: never[]) => Reply)> = {},
) {
  const api = fakeApi({
    "GET /v1/transfer-proposals": ok({ count: proposals.length, items: proposals, more: false }),
    "GET /v1/transfer-pairs": ok({ count: pairs.length, items: pairs }),
    "GET /v1/transaction-review": ok({ count: 0 }),
    "GET /v1/accounts": ok({
      items: [account(CARD, "Картка"), account(SAVINGS, "Ощадний")],
      nextCursor: null,
    }),
    "GET /v1/categories": ok({ groups: [] }),
    "GET /v1/one-sided-transfers": ok({ count: 0, items: [], more: false }),
    "GET /v1/pair-totals": ok({ currency: "EUR", directions: [] }),
    ...(extra as Record<string, Reply>),
  });
  renderAt("#/money/transactions/pairs", api.client);
  return api;
}

beforeEach(() => {
  window.history.replaceState(null, "");
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  resetReviewCount();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The rows of the table of pairs, without the row of headings. */
const rows = () =>
  screen.queryAllByRole("row").filter((r) => r.closest("tbody") && !r.matches(".pairs-error-row"));
const findRows = () =>
  waitFor(() => {
    expect(rows().length).toBeGreaterThan(0);
    return rows();
  });

const openConfirmed = async () =>
  fireEvent.click(await screen.findByRole("radio", { name: /^Підтверджені · / }));
const MARK = "Поєднала система";

describe("IMP-03@poc FR 29: «Підтверджені» marks what the system joined", () => {
  it("IMP-03@poc AC23 FR 29: a system pair carries the mark, a pair a person confirmed does not", async () => {
    page([], [confirmed({ joinedBySystem: true }), confirmed({ id: INN })]);
    await openConfirmed();
    const [system, person] = await findRows();
    expect(within(system!).getByText(MARK)).toBeTruthy();
    expect(within(person!).queryByText(MARK)).toBeNull();
  });

  it.each([
    ["transfer", confirmed({ joinedBySystem: true }), `/v1/transactions/${OUT}/transfer`],
    [
      "refund",
      confirmed({ id: REFUND, pairKind: "refund", kind: "refund", joinedBySystem: true }),
      `/v1/refund-pairs/${REFUND}`,
    ],
  ])("IMP-03@poc FR 29: «Роз'єднати» works for a system %s pair", async (_k, pair, path) => {
    const api = page([], [pair], {
      [`DELETE ${path}`]: ok({}),
    });
    await openConfirmed();
    const c = (await findRows())[0]!;
    expect(within(c).getByText(MARK)).toBeTruthy();
    fireEvent.click(within(c).getByRole("button", { name: /^Роз'єднати:/ }));
    await waitFor(() => expect(api.calls.some((r) => r.method === "DELETE" && r.path === path)).toBe(true));
  });
});

describe("IMP-03@poc FR 30: the confidence word is the server's", () => {
  const card = async (score: number, confidence: string) => {
    const one: Record<string, unknown> = { ...REFUND_LIST };
    delete one.purchases;
    page([{ ...one, score, confidence }], []);
    return plain((await findRows())[0]!.textContent);
  };

  it.each([
    [95, "medium", "Середня упевненість"],
    [80, "low", "Низька упевненість"],
  ])(
    "IMP-03@poc AC26 FR 30: a word the server capped (%i) stands without the score",
    async (score, c, word) => {
      const text = await card(score, c);
      expect(text).toContain(word);
      expect(text).not.toContain(`${word} · `);
      expect(text).not.toContain("Висока");
    },
  );

  it.each([
    [79, "medium", "Середня упевненість · 79"],
    [95, "high", "Висока упевненість · 95"],
  ])("IMP-03@poc FR 30: a word that agrees with its score (%i) keeps it", async (score, c, label) => {
    expect(await card(score, c)).toContain(label);
  });

  it("IMP-03@poc FR 30, FR 31: a list card shows the word alone, also after another choice", async () => {
    const purchases = REFUND_LIST.purchases.map((p) => ({ ...p, score: 70 }));
    page([{ ...REFUND_LIST, score: 70, purchases }], []);
    const c = (await findRows())[0]!;
    expect(plain(c.textContent)).toContain("Середня упевненість");
    expect(plain(c.textContent)).not.toContain("Середня упевненість · ");
    fireEvent.click(within(c).getAllByRole("radio")[1]!);
    expect(plain(c.textContent)).not.toContain("Середня упевненість · ");
  });
});

describe("IMP-03@poc FR 28: after «Шукати пари знову»", () => {
  const search = (body: Record<string, unknown>) => ({
    "POST /v1/transfer-proposals/search": ok({ count: 0, more: false, flagged: 0, ...body }),
  });
  const rescan = async () =>
    fireEvent.click((await screen.findAllByRole("button", { name: "Шукати пари знову" }))[0]!);

  it.each([2, 0])("IMP-03@poc FR 28: the message says the system joined %i", async (joined) => {
    page([], [], search({ joined }));
    await rescan();
    const message = await screen.findByText(`Пар поєднано системою: ${joined}`);
    expect(message.closest("[role=status]")).toBeTruthy();
  });

  it("IMP-03@poc FR 28: with the flag off (no figure from the server) there is no message", async () => {
    const api = page([], [], search({}));
    await rescan();
    // The lists read again after the search: by then its answer is on the screen.
    await waitFor(() => {
      const seen = api.calls.map((r) => `${r.method} ${r.path}`);
      const at = seen.indexOf("POST /v1/transfer-proposals/search");
      expect(at).toBeGreaterThan(-1);
      expect(seen.slice(at)).toContain("GET /v1/transfer-proposals");
    });
    expect(screen.queryByText(/поєднано системою/)).toBeNull();
  });
});

describe("IMP-03@poc FR 31: one refund that several purchases fit", () => {
  const refundCard = async () => screen.findByRole("row", { name: /Повернення/ });
  const confirm = (c: HTMLElement) => within(c).getByRole("button", { name: /^Підтвердити:/ });

  const LIKELY = "Найімовірніша";
  const radiosOf = (c: HTMLElement) => within(c).getAllByRole("radio") as HTMLInputElement[];
  const checked = (c: HTMLElement) => radiosOf(c).map((r) => r.checked);
  const sentBy = async (api: ReturnType<typeof page>) => {
    await waitFor(() => expect(api.calls.some((r) => r.method === "POST")).toBe(true));
    return api.calls.find((r) => r.method === "POST")!.body;
  };

  it("IMP-03@poc AC35 FR 31: one card lists the purchases, the first chosen and marked, «Підтвердити» sends it", async () => {
    const api = page([REFUND_LIST], [], { "POST /v1/refund-pairs": ok({}) });
    const c = await refundCard();
    expect(rows()).toHaveLength(1);
    expect(within(c).getByRole("group", { name: /Покупка/ })).toBeTruthy();
    expect(radiosOf(c)).toHaveLength(2);
    expect(checked(c)).toEqual([true, false]);
    // The mark is part of the radio's accessible name, on the first purchase alone.
    expect(within(c).getByRole("radio", { name: new RegExp(LIKELY) })).toBe(radiosOf(c)[0]);
    expect(within(c).getAllByText(LIKELY)).toHaveLength(1);
    expect(confirm(c).getAttribute("aria-disabled")).not.toBe("true");
    expect(within(c).getAllByRole("link", { name: /^Відкрити транзакцію/ })).toHaveLength(3);
    // «Чому ці транзакції» says the chosen purchase's own evidence.
    expect(within(c).getByText("однакова сума")).toBeTruthy();
    fireEvent.click(confirm(c));
    // The suggested one is the list's first, whatever `outflow` the proposal names.
    expect(await sentBy(api)).toMatchObject({ purchaseId: EARLY, refundId: REFUND });
  });

  it("IMP-03@poc FR 31: the refund stands first, then the list of purchases", async () => {
    page([REFUND_LIST], []);
    const c = await refundCard();
    const group = within(c).getByRole("group", { name: /Покупка/ });
    const amount = within(c).getByText((text) => plain(text) === "+80,00 €");
    expect(amount.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("IMP-03@poc AC35 FR 31: another purchase chosen is the one confirmed, with its evidence; the mark stays", async () => {
    const api = page([REFUND_LIST], [], { "POST /v1/refund-pairs": ok({}) });
    const c = await refundCard();
    fireEvent.click(radiosOf(c)[1]!);
    expect(checked(c)).toEqual([false, true]);
    expect(within(c).queryByText("однакова сума")).toBeNull();
    expect(within(c).getByRole("radio", { name: new RegExp(LIKELY) })).toBe(radiosOf(c)[0]);
    fireEvent.click(confirm(c));
    expect(await sentBy(api)).toMatchObject({ purchaseId: LATE, refundId: REFUND });
  });

  it("IMP-03@poc FR 31: a chosen purchase that left the list after a re-read gives way to the suggested one", async () => {
    const third = option("0d000000-0000-4000-8000-0000000000f3", "2026-10-01", ["same-merchant"]);
    const [early, late] = REFUND_LIST.purchases;
    let reads = 0;
    const api = page([REFUND_LIST], [], {
      "GET /v1/transfer-proposals": () =>
        ok({
          count: 1,
          items: [{ ...REFUND_LIST, purchases: reads++ ? [early, third] : [early, late] }],
          more: false,
        }),
      "POST /v1/transfer-proposals/search": ok({ count: 1, more: false, flagged: 0 }),
      "POST /v1/refund-pairs": ok({}),
    });
    const c = await refundCard();
    fireEvent.click(radiosOf(c)[1]!);
    fireEvent.click(screen.getByRole("button", { name: "Шукати пари знову" }));
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    await waitFor(() => expect(checked(c)).toEqual([true, false]));
    fireEvent.click(confirm(c));
    await waitFor(() => expect(api.calls.some((r) => r.path === "/v1/refund-pairs")).toBe(true));
    expect(api.calls.find((r) => r.path === "/v1/refund-pairs")!.body).toMatchObject({ purchaseId: EARLY });
  });

  it("IMP-03@poc AC60 FR 31: «Не пара» rejects the refund with every purchase of the list", async () => {
    const api = page([REFUND_LIST], [], { "POST /v1/refund-pairs/dismiss": ok({}) });
    const c = await refundCard();
    fireEvent.click(within(c).getByRole("button", { name: /^Не пара:/ }));
    await waitFor(() => expect(api.calls.filter((r) => r.method === "POST")).toHaveLength(2));
    const rejected = api.calls.filter((r) => r.method === "POST").map((r) => r.body);
    expect(rejected).toEqual(
      expect.arrayContaining([
        { purchaseId: EARLY, refundId: REFUND },
        { purchaseId: LATE, refundId: REFUND },
      ]),
    );
  });

  it("IMP-03@poc AC60 FR 31: «Не пара» failing midway shows the error and keeps the purchases not yet rejected", async () => {
    const THIRD = "0d000000-0000-4000-8000-0000000000f3";
    const third = option(THIRD, "2026-10-11", ["same-merchant"]);
    const [early, late] = REFUND_LIST.purchases;
    const before = { ...REFUND_LIST, purchases: [early, late, third] };
    // The server no longer offers the one it did reject.
    const after = {
      ...REFUND_LIST,
      outflow: side(EARLY, CARD, "-80.00", "2026-10-03"),
      purchases: [early, third],
    };
    let rejected = 0;
    const api = page([before], [], {
      "GET /v1/transfer-proposals": () => ok({ count: 1, items: [rejected ? after : before], more: false }),
      "POST /v1/refund-pairs/dismiss": () => (++rejected === 1 ? ok({}) : { status: 500, body: {} }),
    });
    const c = await refundCard();
    expect(within(c).getAllByRole("radio")).toHaveLength(3);
    fireEvent.click(within(c).getByRole("button", { name: /^Не пара:/ }));
    await waitFor(() => expect(within(c).getAllByRole("radio")).toHaveLength(2));
    // The error is a strip under the row of the refund, not inside it.
    expect(screen.getByRole("alert").closest("tr")!.previousElementSibling).toBe(c);
    expect(api.calls.filter((r) => r.method === "POST")).toHaveLength(2);
    expect(rows()).toHaveLength(1);
  });
});
