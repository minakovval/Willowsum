import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, plain, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { resetTracked } from "./bulk.ts";
import { resetReviewCount } from "./reviewCount.ts";

/**
 * IMP-03@poc FR 32–34: the bulk actions of «Пари → Пропозиції» and «Односторонні». Synthetic data only; the fake API
 * answers as the server does (`/v1/bulk-actions`, `/v1/pair-totals/selection`).
 */
const CARD = "00000000-0000-4000-8000-000000000001";
const SAVINGS = "00000000-0000-4000-8000-000000000002";
const id = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
const ACTION = "00000000-0000-4000-8000-000000000999";
const eur = (amount: string) => ({ amount, currency: "EUR" });
const ok = (body: unknown): Reply => ({ status: 200, body });

const account = (accountId: string, name: string) => ({
  id: accountId,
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

const side = (transactionId: string, accountId: string, amount: string, counterparty: string) => ({
  transactionId,
  accountId,
  amount: eur(amount),
  date: "2026-10-10",
  counterparty,
  description: null,
  categoryId: null,
});

const proposal = (n: number, amount: string, over: Record<string, unknown> = {}) => ({
  id: id(n),
  unambiguous: true,
  pairKind: "transfer",
  kind: "same-currency",
  confidence: "high",
  score: 90,
  date: "2026-10-10",
  outflow: side(id(n + 20), CARD, `-${amount}`, `Переказ ${n}`),
  inflow: side(id(n + 40), SAVINGS, amount, `Переказ ${n}`),
  shortfall: null,
  fee: null,
  rate: null,
  converted: null,
  difference: null,
  bankRate: null,
  rateBand: null,
  ambiguousWith: [],
  evidence: [{ code: "exact-amount", days: null, points: 40 }],
  ...over,
});

const PROPOSALS = [
  proposal(1, "500.00"),
  proposal(2, "80.00"),
  proposal(3, "46.00", { unambiguous: false, ambiguousWith: [{ transactionId: id(70), score: 90 }] }),
];

const oneSided = (n: number, amount: string) => ({
  ...side(id(n), CARD, amount, `Банк ${n}`),
  state: "flagged",
  evidence: ["transfer-words"],
});

const sumOf = (direction: string, amount: string, over: Record<string, unknown> = {}) => ({
  direction,
  amount: eur(amount),
  approximate: false,
  withoutRateCount: 0,
  count: 1,
  ...over,
});

const report = (over: Record<string, unknown> = {}) => ({
  id: ACTION,
  action: "proposals.confirm",
  status: "completed",
  background: false,
  count: 3,
  processed: 3,
  changed: 2,
  skipped: { unavailable: 0, unchanged: 0, conflict: 0, invalid: 1 },
  skippedRecords: [{ id: id(3), reason: "invalid", issue: "proposal.ambiguous" }],
  undo: { available: true, until: "2099-01-01T00:00:00Z", restored: 0, notRestored: 0 },
  createdAt: "2026-10-12T00:00:00Z",
  endedAt: "2026-10-12T00:00:01Z",
  ...over,
});

const preview = (over: Record<string, unknown> = {}) => ({
  action: "proposals.confirm",
  entity: "transfer-proposals",
  count: 3,
  changes: 2,
  skipped: { unavailable: 0, unchanged: 0, conflict: 0, invalid: 1 },
  examples: [{ id: id(3), reason: "invalid", issue: "proposal.ambiguous" }],
  background: false,
  undoable: true,
  ...over,
});

interface World {
  proposals?: unknown[];
  more?: boolean;
  unambiguousCount?: number;
  oneSided?: unknown[];
  features?: string[];
  extra?: Record<string, Reply | ((call: Call) => Reply)>;
}

function page(world: World = {}) {
  const state = { proposals: world.proposals ?? PROPOSALS, oneSided: world.oneSided ?? [] };
  const api = fakeApi({
    "GET /v1/me/features": ok({ features: world.features ?? ["data.bulk_actions"] }),
    "GET /v1/transfer-proposals": () =>
      ok({
        count: state.proposals.length,
        items: state.proposals,
        unambiguousCount: world.unambiguousCount ?? 2,
        more: world.more ?? false,
      }),
    "GET /v1/one-sided-transfers": () =>
      ok({ count: state.oneSided.length, items: state.oneSided, more: false }),
    "GET /v1/transfer-pairs": ok({ count: 0, items: [] }),
    "GET /v1/transaction-review": ok({ count: 0 }),
    "GET /v1/accounts": ok({
      items: [account(CARD, "Картка"), account(SAVINGS, "Ощадний")],
      nextCursor: null,
    }),
    "GET /v1/categories": ok({ groups: [] }),
    "GET /v1/pair-totals": ok({ currency: "EUR", directions: [sumOf("all", "626.00", { count: 3 })] }),
    "POST /v1/pair-totals/selection": (call: Call) =>
      (call.body as { part: string }).part === "proposals"
        ? ok({ currency: "EUR", directions: [sumOf("all", "580.00", { count: 2 })] })
        : ok({
            currency: "EUR",
            directions: [
              sumOf("out", "300.00", { approximate: true, withoutRateCount: 1 }),
              sumOf("in", "250.00"),
            ],
          }),
    "POST /v1/bulk-actions/preview": ok(preview()),
    "POST /v1/bulk-actions": { status: 201, body: report() },
    [`GET /v1/bulk-actions/${ACTION}`]: ok(report()),
    ...world.extra,
  });
  renderAt("#/money/transactions/pairs", api.client);
  return { api, state };
}

const bar = () => screen.getByRole("toolbar", { name: "Дії з вибраним" });
const queryBar = () => screen.queryByRole("toolbar", { name: "Дії з вибраним" });
const box = (name: RegExp) => screen.getByRole("checkbox", { name });
const all = () => screen.getByRole("checkbox", { name: /^Вибрати всі/ }) as HTMLInputElement;
const action = (name: string) => {
  fireEvent.click(within(bar()).getByRole("button", { name: /Дії з вибраними/ }));
  fireEvent.click(screen.getByRole("menuitem", { name }));
};
const sent = (api: ReturnType<typeof page>["api"], path: string) =>
  api.calls.filter((c) => c.method === "POST" && c.path === path).map((c) => c.body);
const reads = (api: ReturnType<typeof page>["api"], path: string) =>
  api.calls.filter((c) => c.method === "GET" && c.path === path).length;

/** The rows of the table of pairs, without the row of headings. */
const rows = () =>
  screen.queryAllByRole("row").filter((r) => r.closest("tbody") && !r.matches(".pairs-error-row"));
const findRows = () =>
  waitFor(() => {
    expect(rows().length).toBeGreaterThan(0);
    return rows();
  });

beforeEach(() => {
  window.history.replaceState(null, "");
  sessionStorage.clear();
  resetTracked();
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

describe("IMP-03@poc FR 33: the selection of «Пари»", () => {
  it("every card has a checkbox; «Вибрати всі» takes the shown ones and shows a partial state", async () => {
    page();
    fireEvent.click(await screen.findByRole("checkbox", { name: /Вибрати: Переказ, Переказ 1/ }));
    expect(all().getAttribute("aria-checked")).toBe("mixed");
    fireEvent.click(all());
    expect(await screen.findByText("Вибрано 3")).toBeTruthy();
    expect(all().checked).toBe(true);
    fireEvent.click(all());
    expect(queryBar()).toBeNull();
  });

  it("IMP-03@poc FR 32, FR 33: with a selection «Підтвердити всі» leaves, and comes back once it is cleared", async () => {
    page();
    await screen.findByRole("button", { name: "Підтвердити всі (2)" });
    fireEvent.click(box(/Переказ 1/));
    await screen.findByText("Вибрано 1");
    expect(screen.queryByRole("button", { name: /^Підтвердити всі/ })).toBeNull();
    fireEvent.click(within(bar()).getByRole("button", { name: "Зняти вибір" }));
    expect(screen.getByRole("button", { name: "Підтвердити всі (2)" })).toBeTruthy();
  });

  it("a cut list says «Вибрати всі показані (N)»; «Підтверджені» has no selection", async () => {
    page({ more: true });
    expect(await screen.findByRole("checkbox", { name: "Вибрати всі показані (3)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /^Підтверджені/ }));
    await screen.findByText("Підтверджених пар немає");
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("without data.bulk_actions there are no checkboxes, panel or «Підтвердити всі»", async () => {
    page({ features: [] });
    await findRows();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Підтвердити всі/ })).toBeNull();
  });

  it("the selection is cleared when the part changes and for a card that has gone", async () => {
    const { state } = page({
      extra: { [`POST /v1/transactions/${id(21)}/transfer`]: () => ok({}) },
    });
    fireEvent.click(await screen.findByRole("checkbox", { name: /Переказ 1/ }));
    fireEvent.click(box(/Переказ 2/));
    await screen.findByText("Вибрано 2");
    state.proposals = PROPOSALS.slice(1);
    fireEvent.click(within(rows()[0]!).getByRole("button", { name: /^Підтвердити:/ }));
    await waitFor(() => expect(within(bar()).getByText("Вибрано 1")).toBeTruthy());
    fireEvent.click(screen.getByRole("radio", { name: /^Односторонні/ }));
    fireEvent.click(screen.getByRole("radio", { name: /^Пропозиції/ }));
    await findRows();
    expect(queryBar()).toBeNull();
  });
});

describe("IMP-03@poc FR 34: the sum of the selection", () => {
  it("IMP-03@poc AC50: «Вибрано 2» with their sum; the part's total stays; «×» clears", async () => {
    const { api } = page();
    fireEvent.click(await screen.findByRole("checkbox", { name: /Переказ 1/ }));
    fireEvent.click(box(/Переказ 2/));
    await waitFor(() => expect(plain(bar().textContent)).toContain("Сума 580,00 €"));
    expect(plain(bar().textContent)).toContain("Вибрано 2");
    expect(plain(screen.getByText("Загальна сума").closest("dl")!.textContent)).toContain("626,00 €");
    expect(sent(api, "/v1/pair-totals/selection").at(-1)).toEqual({
      part: "proposals",
      proposals: [
        { pairKind: "transfer", inflowTransactionId: id(41) },
        { pairKind: "transfer", inflowTransactionId: id(42) },
      ],
    });
    fireEvent.click(within(bar()).getByRole("button", { name: "Зняти вибір" }));
    expect(queryBar()).toBeNull();
  });

  it("IMP-03@poc FR 34: «Односторонні» shows money out and money in apart, «приблизно» and the ones without a rate", async () => {
    const { api } = page({ oneSided: [oneSided(5, "-300.00"), oneSided(6, "250.00")] });
    fireEvent.click(await screen.findByRole("radio", { name: /^Односторонні/ }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Банк 5/ }));
    fireEvent.click(box(/Банк 6/));
    await waitFor(() => expect(plain(bar().textContent)).toContain("Надходження 250,00 €"));
    expect(plain(bar().textContent)).toContain("Списання приблизно 300,00 €");
    expect(plain(bar().textContent)).toContain("1 без курсу");
    expect(sent(api, "/v1/pair-totals/selection").at(-1)).toEqual({ part: "one-sided", ids: [id(5), id(6)] });
  });
});

describe("IMP-03@poc FR 33: the actions", () => {
  it("IMP-03@poc AC42: the summary names the ambiguous one; then the report, the lists read again, «Відмінити»", async () => {
    const { api } = page({
      extra: {
        [`POST /v1/bulk-actions/${ACTION}/undo`]: ok(
          report({ status: "undone", undo: { available: false, until: null, restored: 2, notRestored: 0 } }),
        ),
      },
    });
    fireEvent.click(await screen.findByRole("checkbox", { name: /^Вибрати всі/ }));
    action("Підтвердити");
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Буде підтверджено 2, пропущено 1: неоднозначна");
    const listed = reads(api, "/v1/transfer-proposals");
    const totals = reads(api, "/v1/pair-totals");
    fireEvent.click(within(dialog).getByRole("button", { name: "Підтвердити" }));
    await screen.findByText("Підтверджено 2 з 3");
    expect(screen.getByText(/Пропущено 1: неоднозначна\./)).toBeTruthy();
    expect(queryBar()).toBeNull();
    await waitFor(() => expect(reads(api, "/v1/transfer-proposals")).toBe(listed + 1));
    await waitFor(() => expect(reads(api, "/v1/pair-totals")).toBeGreaterThan(totals));
    expect(sent(api, "/v1/bulk-actions")).toEqual([
      { action: "proposals.confirm", selection: { kind: "ids", ids: [id(1), id(2), id(3)] }, params: {} },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Відмінити" }));
    await screen.findByText(/Дію відмінено: відновлено 2/);
    await waitFor(() => expect(reads(api, "/v1/transfer-proposals")).toBe(listed + 2));
  });

  it("the report stands only over the list the action was done in", async () => {
    page({ oneSided: [oneSided(1, "-300.00")] });
    fireEvent.click(await screen.findByRole("checkbox", { name: /^Вибрати всі/ }));
    action("Підтвердити");
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/Буде підтверджено 2/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Підтвердити" }));
    await screen.findByText("Підтверджено 2 з 3");
    const open = (name: RegExp) => fireEvent.click(screen.getByRole("radio", { name }));
    for (const other of [/^Односторонні/, /^Підтверджені/]) {
      open(other);
      expect(screen.queryByText("Підтверджено 2 з 3")).toBeNull();
      expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull();
    }
    open(/^Пропозиції/);
    expect(screen.getByText("Підтверджено 2 з 3")).toBeTruthy();
  });

  it("IMP-03@poc AC60: «Не пара» sends the card of a list once, the server rejects its whole list", async () => {
    const { api } = page();
    fireEvent.click(await screen.findByRole("checkbox", { name: /Переказ 3/ }));
    action("Не пара");
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/Буде відхилено 2/);
    expect(sent(api, "/v1/bulk-actions/preview")).toEqual([
      { action: "proposals.not-pair", selection: { kind: "ids", ids: [id(3)] }, params: {} },
    ]);
  });

  it("IMP-03@poc AC43: «Це переказ» and «Це не переказ» of the ticked rows of «Односторонні»", async () => {
    const { api } = page({ oneSided: [oneSided(5, "-300.00"), oneSided(6, "250.00")] });
    fireEvent.click(await screen.findByRole("radio", { name: /^Односторонні/ }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /^Вибрати всі/ }));
    action("Це переказ");
    await screen.findByRole("dialog");
    await waitFor(() =>
      expect(sent(api, "/v1/bulk-actions/preview")).toEqual([
        {
          action: "transactions.mark-transfer",
          selection: { kind: "ids", ids: [id(5), id(6)] },
          params: {},
        },
      ]),
    );
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Скасувати" }));
    action("Це не переказ");
    await waitFor(() =>
      expect(sent(api, "/v1/bulk-actions/preview").at(-1)).toMatchObject({
        action: "transactions.not-a-transfer",
      }),
    );
  });

  it("IMP-03@poc AC41, FR 32: «Підтвердити всі (N)» selects every unambiguous proposal of the space", async () => {
    const { api } = page({ more: true, unambiguousCount: 7 });
    fireEvent.click(await screen.findByRole("button", { name: "Підтвердити всі (7)" }));
    await screen.findByRole("dialog");
    await waitFor(() =>
      expect(sent(api, "/v1/bulk-actions/preview")).toEqual([
        {
          action: "proposals.confirm",
          selection: { kind: "filter", filter: ["unambiguous.eq:true"], excluded: [] },
          params: {},
        },
      ]),
    );
  });

  it("IMP-03@poc FR 32: no unambiguous proposal — the button is inactive, explains why and stays focusable", async () => {
    const { api } = page({ unambiguousCount: 0 });
    const button = await screen.findByRole("button", { name: "Підтвердити всі (0)" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(screen.getByText(/Немає однозначних пропозицій/)).toBeTruthy();
    fireEvent.click(button);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent(api, "/v1/bulk-actions/preview")).toEqual([]);
  });

  it("IMP-03@poc AC44: more than 500 — the message says the limit and what to do", async () => {
    page({
      unambiguousCount: 501,
      extra: {
        "POST /v1/bulk-actions/preview": {
          status: 422,
          body: {
            type: "urn:willowsum:problem:limit_reached",
            title: "",
            status: 422,
            code: "LIMIT_REACHED",
            limit: 500,
          },
          headers: { "content-type": "application/problem+json" },
        },
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Підтвердити всі (501)" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/не більше 500 пропозицій.*частинами/);
  });

  it("IMP-03@poc FR 33: more than 50 run in the background with the progress; the lists are read when done", async () => {
    let done = false;
    const running = report({ status: "running", background: true, count: 60, processed: 0, changed: 0 });
    const { api } = page({
      unambiguousCount: 60,
      extra: {
        "POST /v1/bulk-actions": { status: 201, body: running },
        [`GET /v1/bulk-actions/${ACTION}`]: () =>
          ok(done ? report({ count: 60, processed: 60, changed: 59, background: true }) : running),
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Підтвердити всі (60)" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/Буде підтверджено/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Підтвердити" }));
    await screen.findByText("Оброблено 0 з 60");
    const listed = reads(api, "/v1/transfer-proposals");
    done = true;
    await screen.findByText("Підтверджено 59 з 60", undefined, { timeout: 3000 });
    await waitFor(() => expect(reads(api, "/v1/transfer-proposals")).toBe(listed + 1));
  });
});
