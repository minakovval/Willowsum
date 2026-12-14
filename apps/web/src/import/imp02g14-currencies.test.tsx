import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, renderAt, resetAuthState, type Call } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { missingCurrencies } from "./accountsModel.ts";

/**
 * IMP-02@main-flows G14: the currencies of an account of the step «Рахунки». Synthetic batches only; every request of
 * the page is answered. The split into separate accounts (FR 1 second choice, FR 2, AC2) and the apply of a second
 * currency on a taken account (FR 3) wait for the server (follow-ups of the PR).
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const REVOLUT = "00000000-0000-4000-8000-0000000000a1";
const at = `#${importPath(BATCH, "accounts")}`;

const batch = {
  id: BATCH,
  name: null,
  state: "needs-review",
  version: 3,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 1, rejected: 0 },
  fileList: [],
};

const row = (name: string, over: Record<string, unknown> = {}) => ({
  parts: [{ fileId: F1, key: null }],
  name,
  source: "statement",
  currency: "EUR",
  currencies: ["EUR"],
  period: { from: "2026-01-10", to: "2026-03-20" },
  rowCount: 20,
  decision: null,
  accountId: null,
  into: null,
  awaitsConfirmation: false,
  balances: [],
  suggestedBalance: null,
  mergedRows: 0,
  mergedFrom: [],
  reissuedOf: [],
  balanceMissing: false,
  ...over,
});

const account = (currencies: string[]) => ({
  id: REVOLUT,
  kind: "current",
  name: "Revolut",
  status: "active",
  number: null,
  currencies: currencies.map((currency) => ({ currency })),
});

function api(rows: unknown[], accounts: unknown[] = []) {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: batch }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: rows } }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({ status: 200, body: { files: [] } }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: () => ({ status: 200, body: { version: 4 } }),
    "GET /v1/accounts": () => ({ status: 200, body: { items: accounts, nextCursor: null } }),
  });
}
const decisions = (calls: Call[]) =>
  calls
    .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
    .flatMap((c) => (c.body as { decisions: Record<string, unknown>[] }).decisions);
const table = () => within(screen.getByRole("table"));
const ready = () => screen.findByRole("heading", { name: "Рахунки з ваших файлів" });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(cleanup);

describe("IMP-02@main-flows G14: the currencies of an account", () => {
  it("IMP-02@main-flows AC1: «Wise» with rows in EUR and PLN — the row shows «EUR, PLN» and «Один рахунок з гаманцями» is chosen", async () => {
    const { client } = api([row("Wise", { currency: null, currencies: ["EUR", "PLN"] })]);
    renderAt(at, client);
    await ready();
    expect(await screen.findByText(/виписка · EUR, PLN/)).toBeTruthy();
    expect(
      (table().getByRole("radio", { name: "Один рахунок з гаманцями" }) as HTMLInputElement).checked,
    ).toBe(true);
    const each = table().getByRole("radio", { name: /Окремий рахунок на кожну валюту/ }) as HTMLInputElement;
    expect(each.checked).toBe(false);
    expect(each.disabled).toBe(true);
  });

  it("IMP-02@main-flows FR 1: an account in one currency has no choice of wallets, and the answers carry no currency list", async () => {
    const { client, calls } = api([row("Моно", { currency: "UAH", currencies: ["UAH"] })]);
    renderAt(at, client);
    await ready();
    expect(await screen.findByText(/виписка · UAH/)).toBeTruthy();
    expect(table().queryByRole("radio")).toBeNull();
    await screen.findByText(/Буде створено рахунків: 1/);
    expect(decisions(calls)).toEqual([
      expect.objectContaining({ action: "create", name: "Моно", currency: "UAH" }),
    ]);
  });

  it("IMP-02@main-flows FR 1: an answer without the list of currencies shows the one currency of the row", async () => {
    const { client } = api([row("Моно", { currency: "UAH", currencies: undefined })]);
    renderAt(at, client);
    await ready();
    expect(await screen.findByText(/виписка · UAH/)).toBeTruthy();
  });

  it("IMP-02@main-flows AC3: «Це мій наявний: Revolut» in EUR with GBP rows in the file — the row shows «EUR + GBP» and «+ додати ще валюту», nothing is changed", async () => {
    const { client, calls } = api(
      [
        row("Revolut", {
          currency: "EUR",
          currencies: ["EUR", "GBP"],
          decision: "existing",
          accountId: REVOLUT,
        }),
      ],
      [account(["EUR"])],
    );
    renderAt(at, client);
    await ready();
    expect(await screen.findByText("EUR + GBP")).toBeTruthy();
    const link = table().getByRole("link", { name: "+ додати ще валюту" });
    expect(link.getAttribute("href")).toBe(`#/money/accounts/${REVOLUT}`);
    expect(screen.queryByText(/Помилк/)).toBeNull();
    // Before «Застосувати» the account is not touched: no write but the saved choice.
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("IMP-02@main-flows FR 3: an account that has the file's currencies already has no proposal; a multi-currency one has none either", async () => {
    const same = api(
      [row("Revolut", { currencies: ["EUR"], decision: "existing", accountId: REVOLUT })],
      [account(["EUR"])],
    );
    renderAt(at, same.client);
    await ready();
    await screen.findByText(/виписка · EUR/);
    expect(table().queryByRole("link", { name: "+ додати ще валюту" })).toBeNull();
    cleanup();
    resetAuthState();
    const multi = api(
      [row("Revolut", { currencies: ["EUR", "GBP"], decision: "existing", accountId: REVOLUT })],
      [account(["EUR", "PLN"])],
    );
    renderAt(at, multi.client);
    await ready();
    await screen.findByText(/виписка · EUR, GBP/);
    expect(table().queryByRole("link", { name: "+ додати ще валюту" })).toBeNull();
  });

  it("IMP-02@main-flows FR 3: «Створити рахунок» chosen again for a row with several currencies keeps the choice of wallets on screen", async () => {
    const { client } = api(
      [row("Revolut", { currencies: ["EUR", "GBP"], decision: "existing", accountId: REVOLUT })],
      [account(["EUR"])],
    );
    renderAt(at, client);
    await ready();
    fireEvent.change(await screen.findByRole("combobox", { name: /Що зробити з рахунком Revolut/ }), {
      target: { value: "create" },
    });
    expect(await screen.findByRole("radio", { name: "Один рахунок з гаманцями" })).toBeTruthy();
    expect(table().queryByRole("link", { name: "+ додати ще валюту" })).toBeNull();
  });

  it("IMP-02@main-flows FR 3: missingCurrencies — only a one-currency account lacks a currency", () => {
    expect(missingCurrencies(["EUR", "GBP"], ["EUR"])).toEqual(["GBP"]);
    expect(missingCurrencies(["EUR"], ["EUR"])).toEqual([]);
    expect(missingCurrencies(["EUR", "GBP"], ["EUR", "PLN"])).toEqual([]);
    expect(missingCurrencies(["EUR", "GBP"], [])).toEqual([]);
  });
});
