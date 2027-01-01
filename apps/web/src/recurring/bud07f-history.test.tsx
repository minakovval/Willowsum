import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, plain, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";

/**
 * BUD-07@poc: the proposals found in old history on S-141 and the empty state. Today is 2026-12-22 in Kyiv.
 * Synthetic data.
 */
const PAGE = "#/planning/recurring";

const proposal = (n: number, over: Record<string, unknown> = {}) => ({
  key: `h${n}`,
  merchant: { id: `m0000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, name: `Сервіс ${n}` },
  type: "expense",
  frequency: "month",
  variable: false,
  expectedAmount: { amount: "5.99", currency: "EUR" },
  nextDate: "2027-01-14",
  anchorDate: "2025-12-14",
  lastDate: "2025-12-14",
  accountId: "9b0e7a6e-0000-4000-8000-000000000001",
  transactionIds: ["t1", "t2", "t3"],
  origin: "history",
  dataEndsOn: "2025-12-31",
  ...over,
});

const CURRENT = proposal(90, {
  key: "c1",
  origin: "current",
  dataEndsOn: null,
  nextDate: "2026-12-28",
  anchorDate: "2026-11-28",
  lastDate: "2026-11-28",
});

type Handler = Reply | ((call: Call) => Reply);
const proposals = (items: unknown[], noCounterparty = false): Reply => ({
  status: 200,
  body: { items, more: false, noCounterparty },
});
function api(over: Record<string, Handler> = {}) {
  return fakeApi({
    "GET /v1/recurring/payments": { status: 200, body: { items: [] } },
    "GET /v1/recurring/proposals": proposals([proposal(1)]),
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
    ...over,
  });
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T10:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const history = () => screen.findByRole("list", { name: "Знайдено в історії" });
const emptyState = () => screen.findByRole("region", { name: "Регулярних платежів ще немає" });

describe("BUD-07@poc EC6: series found in history are a list of their own", () => {
  it("BUD-07@poc EC6, FR 4: says where the data ends and when each was last charged, never a forecast date; «Ще діє», «Вже ні»", async () => {
    renderAt(PAGE, api({ "GET /v1/recurring/proposals": proposals([CURRENT, proposal(1)]) }).client);
    const list = await history();
    expect(plain(screen.getByText(/Транзакції на рахунках цих платежів/).textContent)).toBe(
      "Транзакції на рахунках цих платежів обриваються в грудні 2025. Чи платежі ще діють?",
    );
    const [row] = within(list).getAllByRole("listitem");
    expect(plain(row!.textContent)).toContain("щомісяця · останній 14 грудня 2025 · 3 витрати");
    expect(row!.textContent).not.toMatch(/наступне|2027/);
    expect(within(row!).getByRole("button", { name: "Ще діє: Сервіс 1" }).textContent).toContain("Ще діє");
    expect(within(row!).getByRole("button", { name: "Вже ні: Сервіс 1" }).textContent).toContain("Вже ні");
    // The recent series stays where it was.
    const current = screen.getByRole("list", { name: "Знайдено в транзакціях" });
    expect(within(current).getAllByRole("listitem")).toHaveLength(1);
    expect(plain(current.textContent)).toContain("наступне 28 груд.");
  });

  it("BUD-07@poc EC6, FR 4: «Ще діє» confirms and «Вже ні» rejects through the routes of the proposals", async () => {
    const { client, calls } = api({
      "GET /v1/recurring/proposals": proposals([proposal(1), proposal(2)]),
      "POST /v1/recurring/proposals/confirm": { status: 201, body: {} },
      "POST /v1/recurring/proposals/reject": { status: 201, body: {} },
    });
    renderAt(PAGE, client);
    fireEvent.click(await screen.findByRole("button", { name: "Ще діє: Сервіс 1" }));
    expect(await screen.findByText("«Сервіс 1» додано до регулярних платежів.")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Вже ні: Сервіс 2" }));
    expect(await screen.findByText("«Сервіс 2» більше не пропонуватиметься.")).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST").map((c) => [c.path, c.body])).toEqual([
      ["/v1/recurring/proposals/confirm", { key: "h1" }],
      ["/v1/recurring/proposals/reject", { key: "h2" }],
    ]);
  });

  it("BUD-07@poc EC6: a long list shows 10 and «Показати всі», which stays open after a decision", async () => {
    const many = Array.from({ length: 12 }, (_, i) => proposal(i + 1));
    const { client } = api({
      "GET /v1/recurring/proposals": proposals(many),
      "POST /v1/recurring/proposals/reject": { status: 201, body: {} },
    });
    renderAt(PAGE, client);
    expect(within(await history()).getAllByRole("listitem")).toHaveLength(10);
    fireEvent.click(screen.getByRole("button", { name: "Показати всі" }));
    expect(within(await history()).getAllByRole("listitem")).toHaveLength(12);
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Вже ні: Сервіс 11"));
    expect(screen.queryByRole("button", { name: "Показати всі" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Вже ні: Сервіс 11" }));
    expect(await screen.findByText("«Сервіс 11» більше не пропонуватиметься.")).toBeTruthy();
    await waitFor(async () => expect(within(await history()).getAllByRole("listitem")).toHaveLength(12));
  });
});

describe("BUD-07@poc «Стани інтерфейсу»: the empty state does not contradict what was found", () => {
  it("BUD-07@poc «Стани інтерфейсу» empty, nothing found: how the search works", async () => {
    renderAt(PAGE, api({ "GET /v1/recurring/proposals": proposals([]) }).client);
    expect(plain((await emptyState()).textContent)).toContain(
      "Додайте платіж вручну. Повторювані витрати застосунок знайде сам, щойно побачить щонайменше три схожі.",
    );
  });

  it("BUD-07@poc «Стани інтерфейсу» empty with proposals: points at them", async () => {
    renderAt(PAGE, api().client);
    const text = plain((await emptyState()).textContent);
    expect(text).toContain("Додайте платіж вручну або перегляньте знайдені нижче.");
    expect(text).not.toContain("щойно побачить");
  });

  it("BUD-07@poc FR 5: transactions without a counterparty — said plainly", async () => {
    renderAt(PAGE, api({ "GET /v1/recurring/proposals": proposals([], true) }).client);
    expect(plain((await emptyState()).textContent)).toContain(
      "Додайте платіж вручну. У ваших транзакціях не вказано отримувача, тож знайти повторювані витрати застосунок не може.",
    );
  });
});
