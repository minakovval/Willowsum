import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { createAuthClient } from "../auth/api.ts";
import { plain, problem, renderAt, resetAuthState, type Reply, withTestSpace } from "../auth/testing.tsx";
import type { AccountDetail } from "./card.ts";

/**
 * FIN-01@main-flows FR 2 (web): an account created from a file shows «Вказати залишок» instead of the balance; the
 * dialog sends `POST …/opening-balance`, the card reads the account again, the API's error is shown. Synthetic data.
 */
const ID = "00000000-0000-4000-8000-000000000001";
const TODAY = "2026-11-02";
const at = `#/money/accounts/${ID}`;
const uah = (amount: string) => ({ amount, currency: "UAH" });

function detail(over: Partial<AccountDetail> = {}, set = false): AccountDetail {
  return {
    id: ID,
    kind: "current",
    group: "cash",
    name: "Моно чорна",
    institution: { name: "monobank", country: "UA" },
    number: null,
    note: null,
    status: "active",
    closedOn: null,
    source: "import",
    openedOn: "2023-01-03",
    owners: [],
    currencies: [
      { currency: "UAH", balance: set ? uah("12480.15") : uah("0.00"), balanceDate: TODAY, balanceSet: set },
    ],
    adjustments: [],
    savings: null,
    deposit: null,
    creditCard: null,
    loan: null,
    ...over,
  } as AccountDetail;
}

function api(over: Record<string, Reply | ((body: unknown) => Reply)> = {}) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  let set = false;
  const handlers: Record<string, Reply | ((body: unknown) => Reply)> = {
    [`GET /v1/accounts/${ID}`]: () => ({ status: 200, body: detail({}, set) }),
    "GET /v1/transactions": {
      status: 200,
      body: { items: [], page: 1, pageSize: 25, count: 0, from: 0, to: 0, summary: null },
    },
    "GET /v1/recurring/payments": { status: 200, body: { items: [] } },
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    [`POST /v1/accounts/${ID}/opening-balance`]: () => {
      set = true;
      return { status: 200, body: detail({}, true) };
    },
    ...over,
  } as never;
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const text = request.method === "GET" ? "" : await request.text();
    const body: unknown = text ? JSON.parse(text) : undefined;
    sent.push({ method: request.method, path: url.pathname, body });
    const h = handlers[`${request.method} ${url.pathname}`];
    const reply = typeof h === "function" ? h(body) : h;
    if (reply === "network") throw new TypeError("Failed to fetch");
    if (reply === undefined) return new Response(null, { status: 599 });
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return { client: createAuthClient(withTestSpace(fetchImpl as typeof fetch)), sent };
}

const posts = (sent: { method: string; path: string; body: unknown }[]) =>
  sent.filter((s) => s.method === "POST" && s.path.endsWith("/opening-balance"));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T10:00:00Z`));
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(() => vi.useRealTimers());

describe("FIN-01@main-flows FR 2 (web): «Вказати залишок»", () => {
  it("FIN-01@main-flows FR 2: while the balance is not set the card shows «Залишок не вказано» and the action instead of the balance", async () => {
    renderAt(at, api().client);
    const button = await screen.findByRole("button", { name: "Вказати залишок UAH" });
    expect(plain(button.closest(".acard-balance")?.textContent)).toContain("Залишок не вказано (UAH)");
    expect(button.closest(".acard-balance")?.querySelector(".accounts-total:not(.ws-muted)")).toBeNull();
  });

  it("FIN-01@main-flows FR 2: an account with the balance set shows the balance and no action", async () => {
    const set = api({ [`GET /v1/accounts/${ID}`]: { status: 200, body: detail({}, true) } });
    renderAt(at, set.client);
    expect(await screen.findByText(/12\s480,15/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Вказати залишок/ })).toBeNull();
  });

  it("FIN-01@main-flows FR 2: a closed account has no «Вказати залишок»", async () => {
    renderAt(
      at,
      api({ [`GET /v1/accounts/${ID}`]: { status: 200, body: detail({ status: "closed" }) } }).client,
    );
    expect(await screen.findByText(/Залишок не вказано/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Вказати залишок/ })).toBeNull();
  });

  it("FIN-01@main-flows AC1 (screen): 12 480,15 ₴ today — one request with the amount, the dialog closes, the card reads the account again and shows the balance", async () => {
    const fake = api();
    renderAt(at, fake.client);
    fireEvent.click(await screen.findByRole("button", { name: "Вказати залишок UAH" }));
    const dialog = screen.getByRole("dialog", { name: "Вказати залишок" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(plain(dialog.textContent)).toContain("2 листопада 2026");
    const field = within(dialog).getByRole("textbox", { name: /Залишок на сьогодні/ });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "12480.15" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Вказати залишок" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(fake.sent).map((s) => s.body)).toEqual([{ balance: uah("12480.15") }]);
    expect(await screen.findByText(/12\s480,15/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Вказати залишок/ })).toBeNull();
  });

  it("FIN-01@main-flows FR 2: an empty amount is refused in the dialog, nothing is sent; Escape closes it", async () => {
    const fake = api();
    renderAt(at, fake.client);
    fireEvent.click(await screen.findByRole("button", { name: "Вказати залишок UAH" }));
    const dialog = screen.getByRole("dialog", { name: "Вказати залишок" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Вказати залишок" }));
    expect(plain(dialog.textContent)).toContain("Введіть залишок на сьогодні.");
    expect(posts(fake.sent)).toHaveLength(0);
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("FIN-01@main-flows FR 2: the error of the API is shown in the dialog with its code, the dialog stays open", async () => {
    const reply = problem(409, "ACCOUNT_POSTINGS_PENDING");
    Object.assign((reply as { body: object }).body, { detail: "Transactions are still being posted." });
    renderAt(at, api({ [`POST /v1/accounts/${ID}/opening-balance`]: reply }).client);
    fireEvent.click(await screen.findByRole("button", { name: "Вказати залишок UAH" }));
    const dialog = screen.getByRole("dialog", { name: "Вказати залишок" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Залишок на сьогодні/ }), {
      target: { value: "100" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Вказати залишок" }));
    await waitFor(() => expect(plain(dialog.textContent)).toContain("Transactions are still being posted."));
    expect(plain(dialog.textContent)).toContain("Код:");
    expect(screen.getByRole("dialog", { name: "Вказати залишок" })).toBeTruthy();
  });

  async function submitWith(fake: ReturnType<typeof api>, amount: string) {
    renderAt(at, fake.client);
    fireEvent.click(await screen.findByRole("button", { name: "Вказати залишок UAH" }));
    const dialog = screen.getByRole("dialog", { name: "Вказати залишок" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Залишок на сьогодні/ }), {
      target: { value: amount },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Вказати залишок" }));
    return dialog;
  }

  it("FIN-01@main-flows FR 2: a network failure is shown in the dialog (no code), the dialog stays open", async () => {
    const fake = api({ [`POST /v1/accounts/${ID}/opening-balance`]: "network" as never });
    const dialog = await submitWith(fake, "100");
    await waitFor(() =>
      expect(plain(dialog.textContent)).toContain("перевірте з’єднання і спробуйте ще раз."),
    );
    expect(plain(dialog.textContent)).not.toContain("Код:");
    expect(screen.getByRole("dialog", { name: "Вказати залишок" })).toBeTruthy();
  });

  it("FIN-01@main-flows FR 2: NOT_FOUND and ACCOUNT_CLOSED close the dialog and the card reads the account again", async () => {
    for (const code of ["NOT_FOUND", "ACCOUNT_CLOSED"]) {
      const status = code === "NOT_FOUND" ? 404 : 409;
      const fake = api({ [`POST /v1/accounts/${ID}/opening-balance`]: problem(status, code) });
      await submitWith(fake, "100");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const reads = fake.sent.filter((s) => s.method === "GET" && s.path === `/v1/accounts/${ID}`);
      expect(reads.length).toBeGreaterThanOrEqual(2);
      cleanup();
      resetAuthState();
    }
  });

  it("FIN-01@main-flows FR 2: a 400 on balance.amount marks the field and keeps the dialog; typing clears the mark", async () => {
    const reply = problem(400, "VALIDATION_FAILED");
    Object.assign((reply as { body: object }).body, {
      errors: [{ path: "balance.amount", issue: "invalid" }],
    });
    const fake = api({ [`POST /v1/accounts/${ID}/opening-balance`]: reply });
    const dialog = await submitWith(fake, "100");
    await waitFor(() => expect(plain(dialog.textContent)).toContain("Помилка. Перевірте суму залишку."));
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Залишок на сьогодні/ }), {
      target: { value: "101" },
    });
    expect(plain(dialog.textContent)).not.toContain("Помилка. Перевірте суму залишку.");
  });

  it("FIN-01@main-flows FR 2: a decimal comma and kopiyky are sent as a decimal string with a point", async () => {
    const fake = api();
    await submitWith(fake, "12 480,15");
    await waitFor(() => expect(posts(fake.sent)).toHaveLength(1));
    expect(posts(fake.sent)[0]!.body).toEqual({ balance: uah("12480.15") });
  });
});
