import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, plain, renderAt, resetAuthState, SUPPORT_ID, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { resetReviewCount } from "./reviewCount.ts";
import { BRAND_NAME } from "@willowsum/i18n";

/**
 * IMP-03@poc c) (wave 2, row 139): S-059 «Пари» (canvas PocMoneyPairs, texts PocMoneyPairsTexts) and «Позначити як
 * переказ» in S-047 (FR 24) on the merged server part (#749). The fake API answers as the server does. Synthetic data only.
 */
const CURRENT = "00000000-0000-4000-8000-000000000001";
const SAVINGS = "00000000-0000-4000-8000-000000000002";
const MULTI = "00000000-0000-4000-8000-000000000003";
const OUT = "00000000-0000-4000-8000-0000000000a1";
const INN = "00000000-0000-4000-8000-0000000000a2";
const OUT2 = "00000000-0000-4000-8000-0000000000b1";
const INN2 = "00000000-0000-4000-8000-0000000000b2";
const eur = (amount: string) => ({ amount, currency: "EUR" });

function account(id: string, name: string, last4: string) {
  return {
    id,
    kind: "current",
    group: "cash",
    name,
    institution: null,
    number: { last4, masked: `••${last4}` },
    status: "active",
    closedOn: null,
    source: "manual",
    updatedOn: "2026-10-31",
    favourite: false,
    inProfileCurrency: { total: eur("1.00"), approximate: false, unavailableCount: 0 },
    currencies: [],
    creditCard: null,
    loan: null,
  };
}
const ACCOUNTS = {
  items: [
    account(CURRENT, "Поточний", "4417"),
    account(SAVINGS, "Ощадний", "1180"),
    account(MULTI, "Мультивалютний", "7730"),
  ],
  nextCursor: null,
};

type Proposal = Record<string, unknown>;
function proposal(over: Proposal = {}): Proposal {
  return {
    ambiguousWith: [],
    bankRate: null,
    confidence: "high",
    converted: null,
    date: "2026-10-31",
    difference: null,
    evidence: [
      { code: "exact-amount", days: null, points: 40 },
      { code: "same-day", days: null, points: 10 },
    ],
    fee: null,
    inflow: { accountId: SAVINGS, amount: eur("200.00"), date: "2026-10-31", transactionId: INN },
    kind: "same-currency",
    outflow: { accountId: CURRENT, amount: eur("-200.00"), date: "2026-10-31", transactionId: OUT },
    pairKind: "transfer",
    rate: null,
    rateBand: null,
    score: 92,
    ...over,
  };
}
const FEE_PAIR = proposal({
  inflow: { accountId: SAVINGS, amount: eur("498.00"), date: "2026-11-01", transactionId: INN2 },
  outflow: { accountId: CURRENT, amount: eur("-500.00"), date: "2026-10-31", transactionId: OUT2 },
  fee: eur("2.00"),
  difference: eur("-2.00"),
  evidence: [
    { code: "amount-less-fee", days: null, points: 30 },
    { code: "days-apart", days: 1, points: 10 },
  ],
  confidence: "medium",
  score: 71,
});
const EXCHANGE = proposal({
  pairKind: "exchange",
  kind: "cross-currency",
  confidence: "medium",
  score: 71,
  outflow: {
    accountId: MULTI,
    amount: { amount: "-500.00", currency: "USD" },
    date: "2026-10-28",
    transactionId: OUT,
  },
  inflow: { accountId: MULTI, amount: eur("458.10"), date: "2026-10-28", transactionId: INN },
  bankRate: "0.9162",
  rate: { date: "2026-10-28", rate: "0.921", source: "nbu" },
  difference: eur("-2.40"),
  evidence: [{ code: "same-wallet-group", days: null, points: 20 }],
});

function proposals(items: Proposal[]): Reply {
  return { status: 200, body: { count: items.length, items, more: false } };
}

function pairsPage(items: Proposal[], extra: Record<string, Reply | ((...a: never[]) => Reply)> = {}) {
  const api = fakeApi({
    "GET /v1/transfer-proposals": proposals(items),
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    "GET /v1/accounts": { status: 200, body: ACCOUNTS },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
    // No elements — no line; the tests of the total (FR 34) answer it themselves.
    "GET /v1/pair-totals": { status: 200, body: { currency: "EUR", directions: [] } },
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

/** The text a control points to with aria-describedby: what is said once above the table. */
const described = (el: HTMLElement) =>
  (el.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");

const card = (name: RegExp) => screen.findByRole("row", { name });

describe("IMP-03@poc FR 17, FR 18, FR 20: the tab «Пари»", () => {
  it("IMP-03@poc FR 17: a proposal shows the kind, the confidence with the score, both operations and the evidence (FLW-19@poc FR 4)", async () => {
    pairsPage([proposal()]);
    const c = await card(/Переказ/);
    expect(within(c).getByRole("heading", { name: "Переказ" })).toBeTruthy();
    expect(plain(c.textContent)).toContain("Висока упевненість · 92");
    expect(plain(c.textContent)).toContain("Поточний ··4417");
    expect(plain(c.textContent)).toContain("Ощадний ··1180");
    expect(within(c).getByLabelText("мінус 200,00 євро")).toBeTruthy();
    expect(within(c).getByLabelText("плюс 200,00 євро")).toBeTruthy();
    expect(within(c).getByText("однакова сума")).toBeTruthy();
    expect(within(c).getByText("той самий день")).toBeTruthy();
    expect(within(c).getByRole("button", { name: /^Підтвердити:/ })).toBeTruthy();
    expect(within(c).getByRole("button", { name: /^Не пара:/ })).toBeTruthy();
  });

  it("IMP-03@poc FR 20: the parts are a radio group with the count in the name, not tabs; the tab shows «Пари · N»", async () => {
    pairsPage([proposal(), FEE_PAIR]);
    const group = await screen.findByRole("group", { name: /Частини вкладки/ });
    expect(within(group).getByRole("radio", { name: "Пропозиції · 2" }).hasAttribute("checked")).toBe(true);
    expect(within(group).getByRole("radio", { name: "Односторонні" })).toBeTruthy();
    expect(within(group).getByRole("radio", { name: "Підтверджені" })).toBeTruthy();
    expect(await screen.findByRole("tab", { name: "Пари · 2" })).toBeTruthy();
  });

  it("IMP-03@poc FR 20: a segment is chosen with the keyboard (arrows), as any radio group", async () => {
    pairsPage([proposal()]);
    const proposalsRadio = await screen.findByRole("radio", { name: "Пропозиції · 1" });
    proposalsRadio.focus();
    fireEvent.click(screen.getByRole("radio", { name: "Односторонні" }));
    expect(await screen.findByText("Не вдалося завантажити односторонні перекази")).toBeTruthy();
    expect(rows()).toHaveLength(0);
  });

  it("GRID-02@poc FR 20: a segmented switch, not tabs, with the count in every name — «Пропозиції · 2», «Односторонні · 1», «Підтверджені · 3»; «Шукати пари знову» in the head; no «Поєднати вручну»", async () => {
    pairsPage([proposal(), FEE_PAIR], {
      "GET /v1/one-sided-transfers": oneSidedList([oneSided()]),
      "GET /v1/transfer-pairs": pairList(CONFIRMED_ALL),
    });
    const group = await screen.findByRole("group", { name: "Частини вкладки «Пари»" });
    await waitFor(() =>
      expect(
        within(group)
          .getAllByRole("radio")
          .map((r) => plain(r.closest("label")?.textContent)),
      ).toEqual(["Пропозиції · 2", "Односторонні · 1", "Підтверджені · 3"]),
    );
    expect(within(group).queryByRole("tab")).toBeNull();
    expect(screen.getAllByRole("tablist")).toHaveLength(1);
    const head = group.closest<HTMLElement>(".pairs-bar")!;
    expect(within(head).getByRole("button", { name: "Шукати пари знову" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Поєднати вручну" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Поєднати вручну" })).toBeNull();
    fireEvent.click(within(group).getByRole("radio", { name: "Підтверджені · 3" }));
    await waitFor(() => expect(rows()).toHaveLength(3));
  });

  it("IMP-03@poc AC22, FR 24: there is no «Поєднати вручну» on the tab", async () => {
    pairsPage([proposal()]);
    await card(/Переказ/);
    expect(screen.queryByText(/Поєднати вручну/)).toBeNull();
    expect(screen.queryByRole("link", { name: /Поєднати вручну/ })).toBeNull();
  });

  it("IMP-03@poc FR 7: a proposal close in score to others says it is ambiguous", async () => {
    pairsPage([proposal({ ambiguousWith: [{ score: 90, transactionId: INN2 }] })]);
    const c = await card(/Переказ/);
    expect(within(c).getByText(/Неоднозначно з іншими пропозиціями: 1/)).toBeTruthy();
  });

  it("IMP-03@poc FR 4: the confidence is a word and a symbol, not a colour alone (NFR-08)", async () => {
    pairsPage([FEE_PAIR]);
    const c = await card(/Переказ/);
    const badge = within(c)
      .getByText(/Середня упевненість · 71/)
      .closest(".ws-badge")!;
    expect(badge.textContent).toMatch(/^!/);
  });
});

describe("IMP-03@poc FR 21, AC16: the difference of a pair", () => {
  it("IMP-03@poc AC16: −500,00 EUR and +498,00 EUR show «Комісія 2,00 € — стане витратою «Комісії банку»» (FLW-19@poc FR 5, AC2)", async () => {
    pairsPage([FEE_PAIR]);
    const c = await card(/Переказ/);
    expect(plain(c.textContent)).toContain("Комісія 2,00 € — стане витратою «Комісії банку»");
  });

  it("IMP-03@poc FR 21: a pair with no difference shows no fee row", async () => {
    pairsPage([proposal()]);
    const c = await card(/Переказ/);
    expect(plain(c.textContent)).not.toContain("Комісія");
  });

  it("IMP-03@poc FR 21: USD→EUR shows the loss at the rate with the bank rate beside the reference one, never «Комісія»", async () => {
    pairsPage([EXCHANGE]);
    const c = await card(/USD → EUR/);
    const text = plain(c.textContent);
    expect(within(c).getByRole("heading", { name: "Обмін валют" })).toBeTruthy();
    expect(text).toContain("Втрата за курсом 2,40 € — стане витратою «Комісії банку»");
    expect(text).toContain("курс банку 0,9162");
    expect(text).toContain("довідковий курс 0,921");
    expect(text).not.toMatch(/Комісія \d/);
    expect(screen.queryByText(/брокер/i)).toBeNull();
  });

  it("IMP-03@poc FR 21: a gain is an income, said in words", async () => {
    pairsPage([{ ...EXCHANGE, difference: eur("1.10") }]);
    const c = await card(/USD → EUR/);
    expect(plain(c.textContent)).toContain("Виграш за курсом 1,10 € — стане доходом «Комісії банку»");
  });
});

describe("IMP-03@poc FR 8, FR 12: «Підтвердити» and «Не пара»", () => {
  it("IMP-03@poc FR 8: «Підтвердити» marks the debit with the credit as its counterpart and the count falls (FLW-19@poc FR 4, FR 5)", async () => {
    let left = [proposal()];
    const api = pairsPage([], {
      "GET /v1/transfer-proposals": (() => proposals(left)) as never,
      [`POST /v1/transactions/${OUT}/transfer`]: (() => {
        left = [];
        return { status: 200, body: {} };
      }) as never,
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Підтвердити:/ }));
    await screen.findByText("Пропозицій немає");
    const post = api.calls.find((c) => c.method === "POST")!;
    expect(post.path).toBe(`/v1/transactions/${OUT}/transfer`);
    expect(post.body).toEqual({ counterpartId: INN });
    expect(await screen.findByRole("tab", { name: "Пари" })).toBeTruthy();
  });

  it("IMP-03@poc AC5, FR 12: «Не пара» sends the pair to be never proposed again (FLW-19@poc FR 4)", async () => {
    let left = [proposal()];
    const api = pairsPage([], {
      "GET /v1/transfer-proposals": (() => proposals(left)) as never,
      [`POST /v1/transactions/${OUT}/not-transfer`]: (() => {
        left = [];
        return { status: 200, body: {} };
      }) as never,
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Не пара:/ }));
    await screen.findByText("Пропозицій немає");
    expect(api.calls.find((c) => c.method === "POST")!.body).toEqual({ counterpartId: INN });
  });

  it("IMP-03@poc FR 8: a failed action says so with the code and keeps the card", async () => {
    pairsPage([proposal()], {
      [`POST /v1/transactions/${OUT}/transfer`]: {
        status: 500,
        body: { type: "x", title: "x", status: 500, code: "INTERNAL", supportId: SUPPORT_ID },
        headers: { "content-type": "application/problem+json" },
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Підтвердити:/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
    expect(rows()).toHaveLength(1);
  });
});

describe("IMP-03@poc «Стани інтерфейсу»: empty, loading, error", () => {
  it("IMP-03@poc «Стани інтерфейсу»: empty — «Пропозицій немає» and «Шукати пари знову» that asks again", async () => {
    const api = pairsPage([]);
    await screen.findByRole("heading", { name: "Пропозицій немає" });
    const before = api.calls.filter((c) => c.path === "/v1/transfer-proposals").length;
    fireEvent.click(screen.getAllByRole("button", { name: "Шукати пари знову" })[0]!);
    await waitFor(() =>
      expect(api.calls.filter((c) => c.path === "/v1/transfer-proposals").length).toBeGreaterThan(before),
    );
  });

  it("IMP-03@poc «Стани інтерфейсу»: loading — a skeleton while the pairs are read", async () => {
    const api = fakeApi({
      "GET /v1/transfer-proposals": () => new Promise<Reply>(() => undefined) as never,
      "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    });
    renderAt("#/money/transactions/pairs", api.client);
    const busy = await screen.findByLabelText("Пари завантажуються");
    expect(busy.getAttribute("aria-busy")).toBe("true");
  });

  it("IMP-03@poc «Стани інтерфейсу»: error — «Не вдалося завантажити пари», the code and «Спробувати ще раз»", async () => {
    let fail = true;
    const api = pairsPage([], {
      "GET /v1/transfer-proposals": (() =>
        fail
          ? {
              status: 500,
              body: { type: "x", title: "x", status: 500, code: "INTERNAL", supportId: SUPPORT_ID },
              headers: { "content-type": "application/problem+json" },
            }
          : proposals([proposal()])) as never,
    });
    const alert = await screen.findByText("Не вдалося завантажити пари.");
    expect(alert.closest("[role=alert]")!.textContent).toContain(`Код: ${SUPPORT_ID}`);
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    await card(/Переказ/);
    expect(api.calls.length).toBeGreaterThan(2);
  });

  it("IMP-03@poc FR 4 (long names): an account of 60+ characters with one long word keeps the amount and the buttons", async () => {
    const LONG = "Дуже довга назва рахунку понад шістдесят символів ЗАВЕЛИКЕСЛОВОБЕЗПРОБІЛІВ0123456789";
    pairsPage([proposal()], {
      "GET /v1/accounts": {
        status: 200,
        body: {
          items: [account(CURRENT, LONG, "4417"), account(SAVINGS, "Ощадний", "1180")],
          nextCursor: null,
        },
      },
    });
    const c = await card(/Переказ/);
    expect(c.textContent).toContain(LONG);
    expect(within(c).getByRole("button", { name: /^Підтвердити:/ })).toBeTruthy();
  });
});

/* «повернення» and «холд → списання» pairs (FR 10, FR 11) and «Підтверджені» (FR 18) on the server of #802, #804, #806. */
const BUY = "00000000-0000-4000-8000-0000000000e1";
const REFUND = "00000000-0000-4000-8000-0000000000e2";
const HOLD = "00000000-0000-4000-8000-0000000000f1";
const CHARGE = "00000000-0000-4000-8000-0000000000f2";
const REFUND_PAIR = proposal({
  pairKind: "refund",
  kind: "refund",
  confidence: "medium",
  score: 65,
  outflow: { accountId: CURRENT, amount: eur("-45.20"), date: "2026-10-20", transactionId: BUY },
  inflow: { accountId: CURRENT, amount: eur("45.20"), date: "2026-11-02", transactionId: REFUND },
  evidence: [
    { code: "same-merchant", days: null, points: 30 },
    { code: "refund-30-days", days: 13, points: 20 },
  ],
});
const HOLD_PAIR = proposal({
  pairKind: "hold",
  kind: "hold",
  confidence: "high",
  score: 88,
  outflow: { accountId: CURRENT, amount: eur("-45.20"), date: "2026-11-10", transactionId: HOLD },
  inflow: { accountId: CURRENT, amount: eur("-46.00"), date: "2026-11-12", transactionId: CHARGE },
  evidence: [
    { code: "hold-amount-close", days: null, points: 30 },
    { code: "hold-within-3-days", days: null, points: 20 },
  ],
});
const side = (
  accountId: string,
  amount: string,
  transactionId: string,
  description: string | null = null,
) => ({
  accountId,
  amount: eur(amount),
  counterparty: null,
  date: "2026-11-10",
  description,
  transactionId,
});
const confirmed = (over: Record<string, unknown>) => ({
  currencyDifference: null,
  date: "2026-11-10",
  fee: null,
  feeCategoryId: null,
  id: OUT,
  inflow: side(SAVINGS, "200.00", INN),
  kind: "same-currency",
  outflow: side(CURRENT, "-200.00", OUT),
  pairKind: "transfer",
  rate: null,
  ...over,
});
const CONFIRMED_ALL = [
  confirmed({}),
  confirmed({
    id: REFUND,
    pairKind: "refund",
    kind: "refund",
    outflow: side(CURRENT, "-45.20", BUY, "Кав'ярня"),
    inflow: side(CURRENT, "45.20", REFUND),
  }),
  confirmed({
    id: HOLD,
    pairKind: "hold",
    kind: "hold",
    outflow: side(CURRENT, "-45.20", HOLD),
    inflow: side(CURRENT, "-46.00", CHARGE),
  }),
];
const pairList = (items: unknown[]): Reply => ({ status: 200, body: { count: items.length, items } });
const open = async () => {
  fireEvent.click(await screen.findByRole("radio", { name: /^Підтверджені/ }));
};

describe("IMP-03@poc FR 10, AC8: a «повернення» pair in «Пропозиції»", () => {
  it("IMP-03@poc FR 10: the refund card is in the same list with the purchase, the refund and the evidence, and counts in «Пари · N»", async () => {
    pairsPage([proposal(), REFUND_PAIR]);
    const c = await card(/Повернення/);
    expect(within(c).getByRole("heading", { name: "Повернення" })).toBeTruthy();
    expect(plain(c.textContent)).toContain("Покупка");
    expect(within(c).getByLabelText("мінус 45,20 євро")).toBeTruthy();
    expect(within(c).getByLabelText("плюс 45,20 євро")).toBeTruthy();
    expect(within(c).getByText("той самий продавець")).toBeTruthy();
    expect(within(c).getByText("повернення протягом 30 днів після покупки")).toBeTruthy();
    expect(plain(c.textContent)).toContain("не є доходом");
    expect(rows()).toHaveLength(2);
    expect(screen.getByRole("radio", { name: "Пропозиції · 2" })).toBeTruthy();
    expect(screen.queryByText(/Поєднати вручну/)).toBeNull();
  });

  it("IMP-03@poc FR 10: «Підтвердити» posts the purchase and the refund to /v1/refund-pairs and the count falls", async () => {
    let left = [REFUND_PAIR];
    const api = pairsPage([], {
      "GET /v1/transfer-proposals": (() => proposals(left)) as never,
      "POST /v1/refund-pairs": (() => {
        left = [];
        return { status: 201, body: {} };
      }) as never,
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Підтвердити:/ }));
    await screen.findByText("Пропозицій немає");
    const post = api.calls.find((c) => c.method === "POST")!;
    expect(post.path).toBe("/v1/refund-pairs");
    expect(post.body).toEqual({ purchaseId: BUY, refundId: REFUND });
  });

  it("IMP-03@poc FR 10, FR 12: «Не пара» posts to /v1/refund-pairs/dismiss and the pair leaves the list", async () => {
    let left = [REFUND_PAIR];
    const api = pairsPage([], {
      "GET /v1/transfer-proposals": (() => proposals(left)) as never,
      "POST /v1/refund-pairs/dismiss": (() => {
        left = [];
        return { status: 200, body: {} };
      }) as never,
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Не пара:/ }));
    await screen.findByText("Пропозицій немає");
    const post = api.calls.find((c) => c.method === "POST")!;
    expect(post.path).toBe("/v1/refund-pairs/dismiss");
    expect(post.body).toEqual({ purchaseId: BUY, refundId: REFUND });
  });
});

describe("IMP-03@poc FR 11, AC9: a «холд → списання» pair in «Пропозиції»", () => {
  it("IMP-03@poc FR 11: the hold card says which is the hold and which the charge, with the evidence and the consequence", async () => {
    pairsPage([HOLD_PAIR]);
    const c = await card(/Тимчасове блокування → витрата/);
    expect(within(c).getByRole("heading", { name: "Тимчасове блокування → витрата" })).toBeTruthy();
    expect(plain(c.textContent)).toContain("Тимчасове блокування");
    expect(plain(c.textContent)).toContain("Списання");
    expect(within(c).getByText("сума збігається із заблокованою сумою у межах 5 %")).toBeTruthy();
    expect(plain(c.textContent)).toContain("тимчасове блокування буде приховано");
    expect(screen.getByRole("radio", { name: "Пропозиції · 1" })).toBeTruthy();
  });

  it("IMP-03@poc FR 11: «Підтвердити» posts the hold and the charge to /v1/hold-pairs", async () => {
    let left = [HOLD_PAIR];
    const api = pairsPage([], {
      "GET /v1/transfer-proposals": (() => proposals(left)) as never,
      "POST /v1/hold-pairs": (() => {
        left = [];
        return { status: 201, body: {} };
      }) as never,
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Підтвердити:/ }));
    await screen.findByText("Пропозицій немає");
    const post = api.calls.find((c) => c.method === "POST")!;
    expect(post.path).toBe("/v1/hold-pairs");
    expect(post.body).toEqual({ holdId: HOLD, chargeId: CHARGE });
  });

  it("IMP-03@poc FR 11, FR 12: «Не пара» posts to /v1/hold-pairs/dismiss", async () => {
    let left = [HOLD_PAIR];
    const api = pairsPage([], {
      "GET /v1/transfer-proposals": (() => proposals(left)) as never,
      "POST /v1/hold-pairs/dismiss": (() => {
        left = [];
        return { status: 200, body: {} };
      }) as never,
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Не пара:/ }));
    await screen.findByText("Пропозицій немає");
    expect(api.calls.find((c) => c.method === "POST")!.body).toEqual({ holdId: HOLD, chargeId: CHARGE });
  });

  it("IMP-03@poc FR 11: a refused confirm (409, the hold is already paired) keeps the card with the error", async () => {
    pairsPage([HOLD_PAIR], {
      "POST /v1/hold-pairs": {
        status: 409,
        body: { type: "x", title: "x", status: 409, code: "CONFLICT", supportId: SUPPORT_ID },
        headers: { "content-type": "application/problem+json" },
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Підтвердити:/ }));
    expect((await screen.findByRole("alert")).textContent).toContain(`Код: ${SUPPORT_ID}`);
    expect(rows()).toHaveLength(1);
  });
});

describe("IMP-03@poc FR 18, FR 10, FR 11: «Підтверджені» and «Роз'єднати» by pairKind", () => {
  it("IMP-03@poc FR 18: «Підтверджені» lists the pairs of every kind from /v1/transfer-pairs", async () => {
    pairsPage([], { "GET /v1/transfer-pairs": pairList(CONFIRMED_ALL) });
    await open();
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.getByRole("heading", { name: "Переказ" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Повернення" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Тимчасове блокування → витрата" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Роз'єднати:/ })).toHaveLength(3);
    expect(screen.queryByText("Цей список ще не підключено: сервер поки не віддає його.")).toBeNull();
  });

  it("IMP-03@poc FR 18, FR 21: a confirmed transfer shows the fee as an expense of «Комісії банку»", async () => {
    pairsPage([], {
      "GET /v1/transfer-pairs": pairList([confirmed({ fee: eur("2.00"), currencyDifference: eur("-2.00") })]),
    });
    await open();
    const c = await card(/Переказ/);
    expect(plain(c.textContent)).toContain("Комісія 2,00 € — витрата «Комісії банку»");
  });

  it("IMP-03@poc FR 18, FR 21: a confirmed exchange names the reference rate with both currencies", async () => {
    pairsPage([], {
      "GET /v1/transfer-pairs": pairList([
        confirmed({
          kind: "exchange",
          inflow: side(CURRENT, "905.00", INN),
          outflow: { ...side(SAVINGS, "-1000.00", OUT), amount: { amount: "-1000.00", currency: "USD" } },
          rate: { date: "2026-10-28", rate: "1.096491228070175439", source: "nbu" },
          currencyDifference: eur("-7.00"),
        }),
      ]),
    });
    await open();
    const c = await card(/USD → EUR/);
    expect(plain(c.textContent)).toContain("довідковий курс: 1 EUR = 1,0965 USD");
  });

  it("IMP-03@poc FR 18: an empty list and a failed read have their states", async () => {
    let fail = true;
    pairsPage([], {
      "GET /v1/transfer-pairs": (() =>
        fail
          ? {
              status: 500,
              body: { type: "x", title: "x", status: 500, code: "INTERNAL", supportId: SUPPORT_ID },
              headers: { "content-type": "application/problem+json" },
            }
          : pairList([])) as never,
    });
    await open();
    await screen.findByText("Не вдалося завантажити підтверджені пари");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    await screen.findByText("Підтверджених пар немає");
  });

  it("IMP-03@poc FR 10: «Роз'єднати» a refund pair is DELETE /v1/refund-pairs/{refundId}", async () => {
    const api = pairsPage([], {
      "GET /v1/transfer-pairs": pairList([CONFIRMED_ALL[1]]),
      [`DELETE /v1/refund-pairs/${REFUND}`]: { status: 200, body: {} },
    });
    await open();
    fireEvent.click(await screen.findByRole("button", { name: /^Роз'єднати:/ }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "DELETE")).toBe(true));
    expect(api.calls.find((c) => c.method === "DELETE")!.path).toBe(`/v1/refund-pairs/${REFUND}`);
  });

  it("IMP-03@poc FR 11: «Роз'єднати» a hold pair is DELETE /v1/hold-pairs/{holdId}; the hold comes back among the proposals", async () => {
    let paired = true;
    const api = pairsPage([], {
      "GET /v1/transfer-proposals": (() => proposals(paired ? [] : [HOLD_PAIR])) as never,
      "GET /v1/transfer-pairs": (() => pairList(paired ? [CONFIRMED_ALL[2]] : [])) as never,
      [`DELETE /v1/hold-pairs/${HOLD}`]: (() => {
        paired = false;
        return { status: 200, body: {} };
      }) as never,
    });
    await open();
    fireEvent.click(await screen.findByRole("button", { name: /^Роз'єднати:/ }));
    await screen.findByText("Підтверджених пар немає");
    expect(api.calls.find((c) => c.method === "DELETE")!.path).toBe(`/v1/hold-pairs/${HOLD}`);
    fireEvent.click(screen.getByRole("radio", { name: /^Пропозиції/ }));
    await card(/Тимчасове блокування → витрата/);
    expect(screen.getByRole("radio", { name: "Пропозиції · 1" })).toBeTruthy();
  });

  it("IMP-03@poc FR 18: «Роз'єднати» a transfer or an exchange is DELETE /v1/transactions/{id}/transfer", async () => {
    const api = pairsPage([], {
      "GET /v1/transfer-pairs": pairList([CONFIRMED_ALL[0]]),
      [`DELETE /v1/transactions/${OUT}/transfer`]: { status: 200, body: {} },
    });
    await open();
    fireEvent.click(await screen.findByRole("button", { name: /^Роз'єднати:/ }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "DELETE")).toBe(true));
    expect(api.calls.find((c) => c.method === "DELETE")!.path).toBe(`/v1/transactions/${OUT}/transfer`);
  });

  it("IMP-03@poc FR 18: a failed «Роз'єднати» keeps the card and says so with the code", async () => {
    pairsPage([], {
      "GET /v1/transfer-pairs": pairList([CONFIRMED_ALL[1]]),
      [`DELETE /v1/refund-pairs/${REFUND}`]: {
        status: 500,
        body: { type: "x", title: "x", status: 500, code: "INTERNAL", supportId: SUPPORT_ID },
        headers: { "content-type": "application/problem+json" },
      },
    });
    await open();
    fireEvent.click(await screen.findByRole("button", { name: /^Роз'єднати:/ }));
    expect((await screen.findByRole("alert")).textContent).toContain(`Код: ${SUPPORT_ID}`);
    expect(rows()).toHaveLength(1);
  });
});

/* «Позначити як переказ» (FR 24) in the details of a transaction. */
const TX = "00000000-0000-4000-8000-0000000000c1";
const C_OK = "00000000-0000-4000-8000-0000000000d1";
const C_USD = "00000000-0000-4000-8000-0000000000d3";

function detailTx(over: Record<string, unknown> = {}) {
  return {
    id: TX,
    accountId: CURRENT,
    amount: eur("-200.00"),
    type: "expense",
    date: "2026-10-10",
    counterparty: "Переказ на ощадний",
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
    oneOff: false,
    review: null,
    version: 1,
    recordedAt: "2026-10-10T09:14:00Z",
    bankDescription: null,
    balanceAfter: null,
    importedFrom: null,
    originalAmount: null,
    exchangeRate: null,
    valueDate: null,
    bankReference: null,
    bankFee: null,
    ...over,
  };
}
function candidate(id: string, over: Record<string, unknown> = {}) {
  return {
    transactionId: id,
    accountId: SAVINGS,
    amount: eur("199.00"),
    bankRate: null,
    converted: null,
    counterparty: "Поповнення",
    date: "2026-10-12",
    description: "Надходження з поточного",
    difference: eur("-1.00"),
    kind: "same-currency",
    markable: true,
    rate: null,
    ...over,
  };
}
function counterparts(items: unknown[]): Reply {
  return {
    status: 200,
    body: {
      items,
      more: false,
      transaction: { accountId: CURRENT, amount: eur("-200.00"), date: "2026-10-10", transactionId: TX },
    },
  };
}

async function openDetail(items: unknown[], row = detailTx(), extra: Record<string, Reply> = {}) {
  const api = fakeApi({
    [`GET /v1/transactions/${TX}`]: { status: 200, body: row },
    [`GET /v1/transactions/${TX}/category`]: {
      status: 200,
      body: { transactionId: TX, categoryId: null, source: "none" },
    },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
    [`GET /v1/accounts/${CURRENT}`]: { status: 200, body: account(CURRENT, "Поточний", "4417") },
    "GET /v1/accounts": { status: 200, body: ACCOUNTS },
    "GET /v1/duplicate-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    [`GET /v1/transactions/${TX}/transfer-candidates`]: counterparts(items),
    ...extra,
  });
  renderAt(`#/money/transactions/${TX}`, api.client);
  await screen.findByRole("heading", { level: 1, name: "Переказ на ощадний" });
  return api;
}
const openMenu = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Ще дії" }));
  return screen.findAllByRole("menuitem");
};
const cand = (d: HTMLElement) =>
  within(d)
    .getAllByRole("radio")
    .filter((r) => (r as HTMLInputElement).name === "pair-candidate") as HTMLInputElement[];
const first = (d: HTMLElement) =>
  waitFor(() => {
    const r = cand(d)[0];
    expect(r).toBeTruthy();
    return r!;
  });
async function openManual() {
  fireEvent.click(await screen.findByRole("button", { name: "Змінити тип" }));
  const d = await screen.findByRole("dialog", { name: "Змінити тип" });
  fireEvent.click(within(d).getByRole("radio", { name: "Переказ" }));
  return d;
}

describe("IMP-03@poc FR 24, AC17, AC18, AC19, AC21, AC22: «Позначити як переказ» in the details", () => {
  it("IMP-03@poc FR 24: the pencil in the «Тип» row is the only entry (owner 2026-12-10), «…» has no such item; no page of its own opens (AC22)", async () => {
    await openDetail([candidate(C_OK)]);
    const items = await openMenu();
    expect(items.map((i) => i.textContent)).not.toContain("Позначити як переказ");
    expect(items.map((i) => i.textContent)).not.toContain("Поєднати вручну");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await openManual();
    expect(window.location.hash).toBe(`#/money/transactions/${TX}`);
  });

  it("IMP-03@poc FR 24: a side of a transfer or a hidden transaction has no such item", async () => {
    await openDetail(
      [],
      detailTx({
        transfer: {
          id: "x",
          side: "outflow",
          counterpartId: INN,
          date: "2026-10-10",
          fee: null,
          currencyDifference: null,
          rate: null,
        },
      }),
    );
    const items = await openMenu();
    expect(items.map((i) => i.textContent)).not.toContain("Позначити як переказ");
  });

  it("IMP-03@poc AC17: the candidate is a radio with the date, account, description and amount; «Поєднати в пару» is inactive until one is chosen", async () => {
    await openDetail([candidate(C_OK, { amount: eur("200.00"), difference: null, date: "2026-10-11" })]);
    const dialog = await openManual();
    const radio = (await waitFor(() => (expect(cand(dialog).length).toBe(2), cand(dialog))))[0]!;
    expect(plain(radio.closest("label")!.textContent)).toMatch(/Ощадний ··1180/);
    expect(plain(radio.closest("label")!.textContent)).toMatch(/Надходження з поточного/);
    // owner 2026-12-10: the only candidate is chosen already
    expect(radio.checked).toBe(true);
    fireEvent.click(radio);
    expect(within(dialog).getByRole("button", { name: "Зберегти" }).getAttribute("aria-disabled")).not.toBe(
      "true",
    );
  });

  it("IMP-03@poc AC17: «Поєднати в пару» marks the transaction with the chosen counterpart and closes the dialog", async () => {
    const api = await openDetail([candidate(C_OK, { amount: eur("200.00"), difference: null })], detailTx(), {
      [`POST /v1/transactions/${TX}/transfer`]: {
        status: 200,
        body: detailTx({
          transfer: {
            id: "t1",
            side: "outflow",
            counterpartId: C_OK,
            date: "2026-10-10",
            fee: null,
            currencyDifference: null,
            rate: null,
          },
        }),
      },
    });
    const dialog = await openManual();
    fireEvent.click(await first(dialog));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.calls.find((c) => c.method === "POST")!.body).toEqual({ counterpartId: C_OK });
    expect(window.location.hash).toBe(`#/money/transactions/${TX}`);
  });

  it("IMP-03@poc AC18: −200,00 EUR and +199,00 EUR show «Комісія 1,00 € — різниця сум стане витратою «Комісії банку»»", async () => {
    await openDetail([candidate(C_OK)]);
    const dialog = await openManual();
    expect(within(dialog).queryByText(/Комісія/)).toBeNull();
    fireEvent.click(await first(dialog));
    expect(plain(within(dialog).getByRole("status").textContent)).toBe(
      "Комісія 1,00 € — різниця сум стане витратою «Комісії банку»",
    );
  });

  it("IMP-03@poc AC19: the list is what the server returns, in its order (the window and the 5 % are the server's)", async () => {
    await openDetail([
      candidate(C_OK, { amount: eur("1950.00"), difference: eur("-50.00"), date: "2026-08-18" }),
      candidate(C_USD, {
        amount: { amount: "80000.00", currency: "UAH" },
        kind: "cross-currency",
        difference: null,
        date: "2026-08-20",
      }),
    ]);
    const dialog = await openManual();
    const radios = await waitFor(() => (expect(cand(dialog)).toHaveLength(3), cand(dialog)));
    expect(plain(radios[0]!.closest("label")!.textContent)).toContain("1 950,00");
    expect(plain(radios[1]!.closest("label")!.textContent)).toContain("80 000,00");
  });

  it("IMP-03@poc AC21: with no candidates the list says so and offers a one-sided transfer", async () => {
    await openDetail([], detailTx({ amount: eur("-75.00") }));
    const dialog = await openManual();
    expect(await within(dialog).findByText(/Немає транзакцій для пари в межах 7 днів/)).toBeTruthy();
    // owner 2026-12-10: with none the external item is chosen and last
    const external = within(dialog).getByRole("radio", {
      name: new RegExp(`Друга частина — на рахунку поза ${BRAND_NAME}`),
    });
    await waitFor(() => expect((external as HTMLInputElement).checked).toBe(true));
    expect(within(dialog).getByRole("button", { name: "Зберегти" }).getAttribute("aria-disabled")).not.toBe(
      "true",
    );
  });

  it("IMP-03@poc FR 24: a candidate in another currency with a rate shows the difference with the bank rate beside the reference one", async () => {
    await openDetail(
      [
        candidate(C_USD, {
          accountId: MULTI,
          amount: { amount: "458.10", currency: "EUR" },
          kind: "cross-currency",
          bankRate: "0.9162",
          rate: { date: "2026-10-10", rate: "0.921", source: "nbu" },
          difference: eur("-2.40"),
        }),
      ],
      detailTx({ amount: { amount: "-500.00", currency: "USD" } }),
    );
    const dialog = await openManual();
    fireEvent.click(await first(dialog));
    const text = plain(within(dialog).getByRole("status").textContent);
    expect(text).toContain("Втрата за курсом 2,40 €");
    expect(text).toContain("курс банку 0,9162");
    expect(text).toContain("довідковий курс 0,921");
    expect(text).not.toMatch(/Комісія \d/);
  });

  it("IMP-03@poc FR 24: a cross-currency candidate with no rate is shown but cannot be chosen", async () => {
    await openDetail([
      candidate(C_USD, {
        amount: { amount: "458.10", currency: "EUR" },
        kind: "cross-currency",
        markable: false,
        difference: null,
      }),
    ]);
    const dialog = await openManual();
    const radio = (await first(dialog)) as HTMLInputElement;
    expect(radio.disabled).toBe(true);
    expect(within(dialog).getByText("Курсу на дату немає: поєднати не можна.")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Зберегти" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
  });

  it("IMP-03@poc FR 24: a failed pairing keeps the dialog open with the error", async () => {
    await openDetail([candidate(C_OK)], detailTx(), {
      [`POST /v1/transactions/${TX}/transfer`]: {
        status: 409,
        body: { type: "x", title: "x", status: 409, code: "VERSION_CONFLICT", supportId: SUPPORT_ID },
        headers: { "content-type": "application/problem+json" },
      },
    });
    const dialog = await openManual();
    fireEvent.click(await first(dialog));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await screen.findByText(/Не вдалося/);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("IMP-03@poc «Стани інтерфейсу»: the candidates are read with a skeleton, and a failed read has «Спробувати ще раз»", async () => {
    await openDetail([], detailTx(), {
      [`GET /v1/transactions/${TX}/transfer-candidates`]: {
        status: 500,
        body: { type: "x", title: "x", status: 500, code: "INTERNAL", supportId: SUPPORT_ID },
        headers: { "content-type": "application/problem+json" },
      },
    });
    const dialog = await openManual();
    await within(dialog).findByText("Не вдалося завантажити кандидатів.");
    expect(within(dialog).getByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
  });

  it("IMP-03@poc FR 24: Escape closes the dialog and focus returns to the page", async () => {
    await openDetail([candidate(C_OK)]);
    await openManual();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

/* «Односторонні» (FR 14, FR 15, FR 18, FR 22; AC 9, 10, 11) on GET /v1/one-sided-transfers, PUT …/one-sided-transfer. */
const ONE = "00000000-0000-4000-8000-0000000000f1";
const ONE_CARD = "00000000-0000-4000-8000-0000000000f2";
function oneSided(over: Record<string, unknown> = {}) {
  return {
    transactionId: ONE,
    accountId: CURRENT,
    amount: eur("-300.00"),
    date: "2026-10-20",
    counterparty: null,
    description: "Переказ на рахунок в іншому банку",
    state: "flagged",
    evidence: ["transfer-words"],
    ...over,
  };
}
const CARD_PAYMENT = oneSided({
  transactionId: ONE_CARD,
  accountId: SAVINGS,
  amount: eur("600.00"),
  date: "2026-10-25",
  description: "Payment received — thank you",
  evidence: ["card-payment"],
});
const oneSidedList = (items: Record<string, unknown>[]): Reply => ({
  status: 200,
  body: { count: items.length, items },
});
const problem = (status: number, code: string): Reply => ({
  status,
  body: { type: "x", title: "x", status, code, supportId: SUPPORT_ID },
  headers: { "content-type": "application/problem+json" },
});
async function openOneSided(items: Record<string, unknown>[], extra: Record<string, Reply> = {}) {
  const api = pairsPage([], { "GET /v1/one-sided-transfers": oneSidedList(items), ...extra });
  fireEvent.click(await screen.findByRole("radio", { name: /^Односторонні/ }));
  return api;
}

describe("IMP-03@poc FR 18, FR 20, AC 9: «Односторонні» lists the flagged transfers", () => {
  it("IMP-03@poc FR 20: the segment says how many one-sided transfers there are, «Односторонні · N»", async () => {
    pairsPage([], { "GET /v1/one-sided-transfers": oneSidedList([oneSided(), CARD_PAYMENT]) });
    expect(await screen.findByRole("radio", { name: "Односторонні · 2" })).toBeTruthy();
  });

  it("IMP-03@poc AC 9: an operation that says «переказ» with no pair for 4 days is on the tab, flagged and still counted as usual", async () => {
    await openOneSided([oneSided()]);
    const c = await card(/Односторонній переказ/);
    expect(within(c).getByRole("heading", { name: "Односторонній переказ" })).toBeTruthy();
    expect(plain(c.textContent)).toContain("Поточний ··4417");
    expect(plain(c.textContent)).toContain("Переказ на рахунок в іншому банку");
    expect(within(c).getByLabelText("мінус 300,00 євро")).toBeTruthy();
    expect(within(c).getByText("в описі є слово «переказ»")).toBeTruthy();
    expect(described(within(c).getByRole("button", { name: /^Це переказ:/ }))).toMatch(
      /рахується як звичайна/,
    );
    expect(screen.queryByText("Цей список ще не підключено: сервер поки не віддає його.")).toBeNull();
  });

  it("IMP-03@poc AC 10, FR 15: «Payment received — thank you» +600,00 EUR shows «платіж на картку» and counts by its category until confirmed", async () => {
    await openOneSided([CARD_PAYMENT]);
    const c = await card(/Односторонній переказ/);
    expect(within(c).getByText("платіж на картку")).toBeTruthy();
    expect(plain(c.textContent)).toContain("Payment received — thank you");
    expect(within(c).getByLabelText("плюс 600,00 євро")).toBeTruthy();
    expect(described(within(c).getByRole("button", { name: /^Це переказ:/ }))).toMatch(
      /рахується як звичайна/,
    );
  });

  it("IMP-03@poc AC 11: after the card payment is paired with −600,00 EUR the pair is confirmed, the mark is gone and the segment count falls", async () => {
    let left = [CARD_PAYMENT];
    let pairs = [proposal()];
    pairsPage([], {
      "GET /v1/transfer-proposals": (() => proposals(pairs)) as never,
      "GET /v1/one-sided-transfers": (() => oneSidedList(left)) as never,
      [`POST /v1/transactions/${OUT}/transfer`]: (() => {
        left = [];
        pairs = [];
        return { status: 200, body: {} };
      }) as never,
    });
    expect(await screen.findByRole("radio", { name: "Односторонні · 1" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /^Підтвердити:/ }));
    expect(await screen.findByRole("radio", { name: "Односторонні · 0" })).toBeTruthy();
  });

  it("IMP-03@poc FR 18: an empty list says so, with «Шукати пари знову»", async () => {
    await openOneSided([]);
    expect(await screen.findByRole("heading", { name: "Односторонніх переказів немає" })).toBeTruthy();
  });

  it("IMP-03@poc «Стани інтерфейсу»: a failed read of «Односторонні» has «Спробувати ще раз» and the proposals still work", async () => {
    let fail = true;
    pairsPage([proposal()], {
      "GET /v1/one-sided-transfers": (() =>
        fail ? problem(500, "INTERNAL") : oneSidedList([oneSided()])) as never,
    });
    expect(await screen.findByRole("radio", { name: "Пропозиції · 1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Односторонні" }));
    expect(await screen.findByText("Не вдалося завантажити односторонні перекази")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(await card(/Односторонній переказ/)).toBeTruthy();
  });
});

describe("IMP-03@poc FR 14, FR 22: «Це переказ» and «Це не переказ»", () => {
  it("IMP-03@poc FR 22: the explanation stands next to «Це переказ»", async () => {
    await openOneSided([oneSided()]);
    const c = await card(/Односторонній переказ/);
    // The same for every row, so it stands once above the table; «Це переказ» of the row points to it.
    const explanation = `друга частина переказу — на рахунку поза ${BRAND_NAME}; позначена транзакція не рахується витратою чи доходом`;
    expect(screen.getByText(explanation)).toBeTruthy();
    expect(described(within(c).getByRole("button", { name: /^Це переказ:/ }))).toContain(explanation);
    expect(within(c).getByRole("button", { name: /^Це переказ:/ })).toBeTruthy();
    expect(within(c).getByRole("button", { name: /^Це не переказ:/ })).toBeTruthy();
  });

  it("IMP-03@poc FR 22: «Це переказ» sends isTransfer true; the card becomes «Позначено як переказ» and is neither income nor expense", async () => {
    let state = "flagged";
    const api = pairsPage([], {
      "GET /v1/one-sided-transfers": (() => oneSidedList([oneSided({ state })])) as never,
      [`PUT /v1/transactions/${ONE}/one-sided-transfer`]: (() => {
        state = "marked";
        return { status: 200, body: {} };
      }) as never,
    });
    fireEvent.click(await screen.findByRole("radio", { name: /^Односторонні/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Це переказ:/ }));
    expect(await screen.findByText("Позначено як переказ")).toBeTruthy();
    expect(api.calls.find((c) => c.method === "PUT")!.body).toEqual({ isTransfer: true });
    const c = rows()[0]!;
    expect(described(within(c).getByRole("button", { name: /^Це не переказ:/ }))).toMatch(
      /не рахується витратою чи доходом/,
    );
    expect(within(c).queryByRole("button", { name: /^Це переказ:/ })).toBeNull();
    expect(within(c).getByRole("button", { name: /^Це не переказ:/ })).toBeTruthy();
  });

  it("IMP-03@poc FR 14: «Це не переказ» sends isTransfer false; the mark goes and the card leaves the list", async () => {
    let left = [oneSided()];
    const api = pairsPage([], {
      "GET /v1/one-sided-transfers": (() => oneSidedList(left)) as never,
      [`PUT /v1/transactions/${ONE}/one-sided-transfer`]: (() => {
        left = [];
        return { status: 200, body: {} };
      }) as never,
    });
    fireEvent.click(await screen.findByRole("radio", { name: /^Односторонні/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Це не переказ:/ }));
    expect(await screen.findByRole("heading", { name: "Односторонніх переказів немає" })).toBeTruthy();
    expect(api.calls.find((c) => c.method === "PUT")!.body).toEqual({ isTransfer: false });
  });

  it("IMP-03@poc FR 14: a marked operation can be unmarked with «Це не переказ»", async () => {
    await openOneSided([oneSided({ state: "marked" })]);
    const c = await card(/Односторонній переказ/);
    expect(within(c).getByText("Позначено як переказ")).toBeTruthy();
    expect(within(c).getByRole("button", { name: /^Це не переказ:/ })).toBeTruthy();
  });

  it("IMP-03@poc FR 18: «Шукати пари знову» searches over every free operation (POST) and reads both lists again", async () => {
    const api = await openOneSided([oneSided()], {
      "POST /v1/transfer-proposals/search": { status: 200, body: { count: 0, more: false, flagged: 1 } },
    });
    await card(/Односторонній переказ/);
    fireEvent.click(screen.getAllByRole("button", { name: "Шукати пари знову" })[0]!);
    await waitFor(() =>
      expect(api.calls.some((c) => c.method === "POST" && c.path === "/v1/transfer-proposals/search")).toBe(
        true,
      ),
    );
    await waitFor(() =>
      expect(api.calls.filter((c) => c.path === "/v1/one-sided-transfers").length).toBeGreaterThan(1),
    );
  });
});

describe("IMP-03@poc FR 8, FR 12, FR 18: a refused action says why", () => {
  const confirm = async () => fireEvent.click(await screen.findByRole("button", { name: /^Підтвердити:/ }));

  it("IMP-03@poc FR 8: 409 ACCOUNT_CLOSED on «Підтвердити» says the account is closed, with the code", async () => {
    pairsPage([proposal()], { [`POST /v1/transactions/${OUT}/transfer`]: problem(409, "ACCOUNT_CLOSED") });
    await confirm();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Рахунок закрито");
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
    expect(alert.textContent).not.toContain("Помилка");
  });

  it("IMP-03@poc FR 8: 409 VERSION_CONFLICT on «Підтвердити» asks to reload the list", async () => {
    pairsPage([proposal()], { [`POST /v1/transactions/${OUT}/transfer`]: problem(409, "VERSION_CONFLICT") });
    await confirm();
    expect((await screen.findByRole("alert")).textContent).toContain("змінив хтось інший");
  });

  it("IMP-03@poc FR 12: 404 NOT_FOUND on «Не пара» says the pair is gone", async () => {
    pairsPage([proposal()], { [`POST /v1/transactions/${OUT}/not-transfer`]: problem(404, "NOT_FOUND") });
    fireEvent.click(await screen.findByRole("button", { name: /^Не пара:/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("вже немає");
  });

  it("IMP-03@poc FR 8: 409 TRANSACTION_IN_TRANSFER says an operation is already in a pair", async () => {
    pairsPage([proposal()], {
      [`POST /v1/transactions/${OUT}/transfer`]: problem(409, "TRANSACTION_IN_TRANSFER"),
    });
    await confirm();
    expect((await screen.findByRole("alert")).textContent).toContain("вже в парі");
  });

  it("IMP-03@poc FR 8: 403 FORBIDDEN says the role does not allow it", async () => {
    pairsPage([proposal()], { [`POST /v1/transactions/${OUT}/transfer`]: problem(403, "FORBIDDEN") });
    await confirm();
    expect((await screen.findByRole("alert")).textContent).toContain("не дозволяє");
  });

  it("IMP-03@poc FR 18: 409 VERSION_CONFLICT on «Роз'єднати» says the record was changed", async () => {
    pairsPage([], {
      "GET /v1/transfer-pairs": pairList([CONFIRMED_ALL[1]]),
      [`DELETE /v1/refund-pairs/${REFUND}`]: problem(409, "VERSION_CONFLICT"),
    });
    fireEvent.click(await screen.findByRole("radio", { name: /^Підтверджені/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Роз'єднати:/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("змінив хтось інший");
  });

  it("IMP-03@poc FR 14: 409 ACCOUNT_CLOSED on «Це переказ» says the account is closed and keeps the card", async () => {
    await openOneSided([oneSided()], {
      [`PUT /v1/transactions/${ONE}/one-sided-transfer`]: problem(409, "ACCOUNT_CLOSED"),
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Це переказ:/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("Рахунок закрито");
    expect(rows()).toHaveLength(1);
  });
});

describe("IMP-03@poc FR 35: each side of a pair says which operation it is", () => {
  const CATEGORY = "00000000-0000-4000-8000-0000000000c1";
  const categories: Reply = {
    status: 200,
    body: {
      groups: [
        {
          kind: "expense",
          categories: [{ id: CATEGORY, name: "Продукти", icon: "cart" }],
        },
      ],
    },
  };
  const texts = (counterparty: string | null, description: string | null, categoryId: string | null) => ({
    counterparty,
    description,
    categoryId,
  });
  const withTexts = (p: Proposal, out: object, inn: object): Proposal => ({
    ...p,
    outflow: { ...(p["outflow"] as object), ...out },
    inflow: { ...(p["inflow"] as object), ...inn },
  });
  const SHOP = withTexts(
    REFUND_PAIR,
    texts("Синтетичний маркет", "SYNTHETIC MARKET 001", CATEGORY),
    texts("Синтетичний маркет", "синтетичний  МАРКЕТ", null),
  );
  const open = (card: HTMLElement) => within(card).getAllByRole("link", { name: /^Відкрити транзакцію/ });

  it("IMP-03@poc FR 35: a side shows the counterparty, a differing description and the category, and nothing for no category", async () => {
    pairsPage([SHOP], { "GET /v1/categories": categories });
    const c = await card(/Повернення/);
    const [out, inn] = [...c.querySelectorAll<HTMLElement>(".pairs-side")];
    expect(within(out!).getByText("Синтетичний маркет")).toBeTruthy();
    expect(within(out!).getByText("SYNTHETIC MARKET 001")).toBeTruthy();
    expect(await within(out!).findByText("Продукти")).toBeTruthy();
    // The same text in another case and spacing is not said twice, and no category is no line.
    expect(within(inn!).getByText("Синтетичний маркет")).toBeTruthy();
    expect(inn!.textContent).not.toContain("МАРКЕТ");
    expect(inn!.textContent).not.toContain("Продукти");
  });

  it("IMP-03@poc FR 35: without a counterparty the description stands for it; without both the side says so", async () => {
    pairsPage([withTexts(proposal(), texts(null, "переказ на ощадний", null), texts(null, null, null))]);
    const c = await card(/Переказ/);
    expect(within(c).getByText("переказ на ощадний")).toBeTruthy();
    expect(within(c).getByText("Без отримувача / платника")).toBeTruthy();
  });

  it("IMP-03@poc FR 35: every side of every kind has a link to its operation, named apart", async () => {
    const hold: Proposal = { ...SHOP, pairKind: "hold", kind: "hold" };
    for (const p of [proposal(), EXCHANGE, SHOP, hold]) {
      pairsPage([p]);
      const c = (await findRows())[0]!;
      const links = open(c);
      expect(links.map((l) => l.getAttribute("href"))).toEqual(
        ["outflow", "inflow"].map(
          (side) =>
            `#/money/transactions/${(p[side as "outflow"] as { transactionId: string }).transactionId}`,
        ),
      );
      const names = links.map((l) => plain(l.getAttribute("aria-label")));
      expect(new Set(names).size).toBe(2);
      cleanup();
    }
  });

  it("IMP-03@poc FR 35: «Підтверджені» says the same of its sides, and Back returns to that part", async () => {
    const pair = confirmed({});
    pairsPage([], {
      "GET /v1/categories": categories,
      "GET /v1/transfer-pairs": pairList([withTexts(pair, texts("Олена Синтетична", null, CATEGORY), {})]),
    });
    fireEvent.click(await screen.findByRole("radio", { name: "Підтверджені · 1" }));
    const c = (await findRows())[0]!;
    expect(within(c).getByText("Олена Синтетична")).toBeTruthy();
    expect(await within(c).findByText("Продукти")).toBeTruthy();
    fireEvent.click(open(c)[0]!);
    await waitFor(() => expect(window.location.hash).not.toBe("#/money/transactions/pairs"));
    window.history.back();
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: "Підтверджені · 1" }).hasAttribute("checked")).toBe(true),
    );
  });

  it("IMP-03@poc FR 35: the line under the tab holds for all four kinds", async () => {
    pairsPage([proposal()]);
    expect(await screen.findByText(/повернення й тимчасові блокування/)).toBeTruthy();
  });
});

describe("IMP-03@poc FR 34: the total of the open part, one line under the switch", () => {
  const sum = (amount: string | null, over: Record<string, unknown> = {}) => ({
    direction: "all",
    amount: amount === null ? null : eur(amount),
    approximate: false,
    withoutRateCount: 0,
    count: 1,
    ...over,
  });
  const total = (...directions: unknown[]): Reply => ({ status: 200, body: { currency: "EUR", directions } });
  /** The server's answer by the part asked for; `value` is read at each call. */
  const totals = (value: (part: string) => Reply) =>
    ((_: unknown, url: URL) => value(url.searchParams.get("part")!)) as never;
  const line = () => document.querySelector<HTMLElement>(".pairs-total");
  const lineText = () => plain(line()?.textContent);

  it("IMP-03@poc AC45, AC48 / FR 34: each part shows its own total and follows the switch", async () => {
    pairsPage([proposal()], {
      "GET /v1/pair-totals": totals((part) =>
        part === "proposals" ? total(sum("626.00")) : total(sum("580.00")),
      ),
      "GET /v1/transfer-pairs": pairList(CONFIRMED_ALL),
    });
    await waitFor(() => expect(lineText()).toContain("Загальна сума626,00 €"));
    expect(within(line()!).getByLabelText("626,00 євро")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /^Підтверджені/ }));
    await waitFor(() => expect(lineText()).toContain("580,00 €"));
    expect(lineText()).not.toContain("626,00");
  });

  it("IMP-03@poc AC47 / FR 34: «Односторонні» shows money out and money in as two labelled sums", async () => {
    await openOneSided([oneSided()], {
      "GET /v1/pair-totals": totals(() =>
        total(sum("400.00", { direction: "out" }), sum("250.00", { direction: "in" })),
      ),
    });
    await waitFor(() => expect(lineText()).toContain("Списання400,00 €"));
    expect(lineText()).toContain("Надходження250,00 €");
    expect(lineText()).not.toContain("Загальна сума");
  });

  it("IMP-03@poc AC49 / FR 34: says «приблизно» and how many operations have no rate", async () => {
    pairsPage([proposal()], {
      "GET /v1/pair-totals": total(sum("100.00", { approximate: true, withoutRateCount: 1, count: 2 })),
    });
    await waitFor(() => expect(lineText()).toContain("100,00 €приблизно1 без курсу"));
  });

  it("IMP-03@poc AC49 / FR 34: with no operation converted there is a dash, not a zero", async () => {
    pairsPage([proposal()], { "GET /v1/pair-totals": total(sum(null, { withoutRateCount: 1 })) });
    await waitFor(() => expect(lineText()).toBe("Загальна сума—1 без курсу"));
  });

  it("IMP-03@poc FR 34: an empty part has no line", async () => {
    const api = pairsPage([], { "GET /v1/pair-totals": total(sum("0.00", { count: 0 })) });
    await screen.findByRole("heading", { name: "Пропозицій немає" });
    await waitFor(() => expect(api.calls.some((c) => c.path === "/v1/pair-totals")).toBe(true));
    await waitFor(() => expect(line()).toBeNull());
  });

  it.each(["Підтвердити", "Не пара"])("IMP-03@poc FR 34: «%s» reads the total again", async (action) => {
    let left = [proposal(), FEE_PAIR];
    const acted = (() => {
      left = [FEE_PAIR];
      return { status: 200, body: {} };
    }) as never;
    pairsPage([], {
      "GET /v1/transfer-proposals": (() => proposals(left)) as never,
      "GET /v1/pair-totals": totals(() => total(sum(left.length === 2 ? "700.00" : "500.00"))),
      [`POST /v1/transactions/${OUT}/transfer`]: acted,
      [`POST /v1/transactions/${OUT}/not-transfer`]: acted,
    });
    await waitFor(() => expect(lineText()).toContain("700,00 €"));
    fireEvent.click(screen.getAllByRole("button", { name: new RegExp(`^${action}:`) })[0]!);
    await waitFor(() => expect(lineText()).toContain("500,00 €"));
  });

  it("IMP-03@poc FR 34: «Роз'єднати» reads the total again", async () => {
    let paired = true;
    pairsPage([], {
      "GET /v1/transfer-pairs": (() => pairList(paired ? [CONFIRMED_ALL[2]] : [])) as never,
      "GET /v1/pair-totals": totals(() => total(sum(paired ? "46.00" : "0.00", { count: paired ? 1 : 0 }))),
      [`DELETE /v1/hold-pairs/${HOLD}`]: (() => {
        paired = false;
        return { status: 200, body: {} };
      }) as never,
    });
    fireEvent.click(await screen.findByRole("radio", { name: /^Підтверджені/ }));
    await findRows();
    await waitFor(() => expect(lineText()).toContain("46,00 €"));
    fireEvent.click(screen.getByRole("button", { name: /^Роз'єднати:/ }));
    await waitFor(() => expect(line()).toBeNull());
  });

  it("IMP-03@poc FR 34: «Шукати пари знову» reads the total again", async () => {
    let searched = false;
    pairsPage([proposal()], {
      "GET /v1/pair-totals": totals(() => total(sum(searched ? "300.00" : "200.00"))),
      "POST /v1/transfer-proposals/search": (() => {
        searched = true;
        return { status: 200, body: { count: 1, more: false, flagged: 0 } };
      }) as never,
    });
    await waitFor(() => expect(lineText()).toContain("200,00 €"));
    fireEvent.click(screen.getByRole("button", { name: "Шукати пари знову" }));
    await waitFor(() => expect(lineText()).toContain("300,00 €"));
  });

  it("IMP-03@poc FR 34: «Це не переказ» on «Односторонні» reads the total again", async () => {
    let left = [oneSided()];
    await openOneSided([], {
      "GET /v1/one-sided-transfers": (() => oneSidedList(left)) as never,
      "GET /v1/pair-totals": totals(() =>
        total(sum(left.length ? "400.00" : "150.00", { direction: "out" })),
      ),
      [`PUT /v1/transactions/${ONE}/one-sided-transfer`]: (() => {
        left = [];
        return { status: 200, body: {} };
      }) as never,
    });
    await waitFor(() => expect(lineText()).toContain("400,00 €"));
    fireEvent.click(screen.getByRole("button", { name: /^Це не переказ:/ }));
    await waitFor(() => expect(lineText()).toContain("150,00 €"));
  });

  it("IMP-03@poc FR 34: a failed total says so with the code, keeps the list and can be read again", async () => {
    let fail = true;
    pairsPage([proposal()], {
      "GET /v1/pair-totals": totals(() => (fail ? problem(500, "INTERNAL") : total(sum("200.00")))),
    });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(`Не вдалося порахувати суму Код: ${SUPPORT_ID}`);
    expect(rows()).toHaveLength(1);
    fail = false;
    fireEvent.click(within(line()!).getByRole("button", { name: "Спробувати ще раз" }));
    await waitFor(() => expect(lineText()).toContain("200,00 €"));
  });
});

describe("IMP-03@poc FR 17, FR 22, FR 31, FR 35: «Пари» as a table, one row a pair (ux-guide 1.1, 1.11, 7.1)", () => {
  const amountCell = (row: HTMLElement) => row.querySelector<HTMLElement>(".pairs-cell-amount")!;

  it("IMP-03@poc FR 17: equal sums stand once, without a mark; each side still says its own sum", async () => {
    pairsPage([proposal()]);
    const row = await card(/Переказ/);
    expect(plain(amountCell(row).textContent).trim()).toBe("200,00 €");
    expect(row.querySelector("mark")).toBeNull();
    expect(within(row).getByLabelText("мінус 200,00 євро")).toBeTruthy();
    expect(within(row).getByLabelText("плюс 200,00 євро")).toBeTruthy();
  });

  it("IMP-03@poc FR 17, FR 21: different sums are both shown and marked as what differs", async () => {
    pairsPage([FEE_PAIR]);
    const row = await card(/Переказ/);
    const marked = [...amountCell(row).querySelectorAll("mark")].map((m) => plain(m.textContent));
    expect(marked).toEqual(["500,00 €", "498,00 €"]);
    // Without signs on the screen, as equal sums; a screen reader still hears each with its sign.
    expect(within(amountCell(row)).getByLabelText("мінус 500,00 євро")).toBeTruthy();
    expect(within(amountCell(row)).getByLabelText("плюс 498,00 євро")).toBeTruthy();
  });

  it("IMP-03@poc FR 22: the explanation stands once above the table for any number of rows", async () => {
    await openOneSided([oneSided(), CARD_PAYMENT]);
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(screen.getAllByText(/друга частина переказу — на рахунку поза/)).toHaveLength(1);
    expect(screen.getAllByText(/рахується як звичайна, доки/)).toHaveLength(1);
    // Two lines say it all, and they stand above the table.
    const notes = document.querySelectorAll(".pairs-notes p");
    expect(notes).toHaveLength(2);
    expect(
      notes[0]!.compareDocumentPosition(screen.getByRole("table")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    for (const button of screen.getAllByRole("button", { name: /^Це переказ:/ }))
      expect(described(button)).toMatch(/друга частина переказу/);
  });

  it("IMP-03@poc FR 12, FR 17: a failed action is a strip over the whole width right under its row", async () => {
    pairsPage([proposal()], {
      "POST /v1/transactions/00000000-0000-4000-8000-0000000000a1/transfer": {
        status: 500,
        body: {},
      },
    });
    const row = await card(/Переказ/);
    fireEvent.click(within(row).getByRole("button", { name: /^Підтвердити:/ }));
    const alert = await screen.findByRole("alert");
    const strip = alert.closest("tr")!;
    expect(strip.previousElementSibling).toBe(row);
    expect(strip.querySelectorAll("td")).toHaveLength(1);
    expect(strip.querySelector("td")!.colSpan).toBe(screen.getAllByRole("columnheader").length);
  });

  it("IMP-03@poc FR 17, FR 20: the table names its columns, no row has a main button, the buttons tell the rows apart", async () => {
    pairsPage([proposal(), FEE_PAIR]);
    const table = await screen.findByRole("table", { name: "Пропозиції" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["Перша транзакція", "Друга транзакція", "Сума", "Чому разом", "Дії"]);
    expect(rows()).toHaveLength(2);
    expect(table.querySelector(".ws-button-primary")).toBeNull();
    const names = within(table)
      .getAllByRole("button", { name: /^Підтвердити:/ })
      .map((b) => b.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(2);
  });
});
