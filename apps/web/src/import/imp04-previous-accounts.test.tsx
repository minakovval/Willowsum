import { cleanup, screen, waitFor } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, renderAt, resetAuthState, type Call } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import type { AccountRow } from "./accountsApi.ts";
import { defaultChoice } from "./accountsModel.ts";

/**
 * IMP-04@main-flows FR 3 (acceptance scenario 5, #1761): a table imported before is uploaded again — each account
 * column whose rows went to an account last time is «Це мій наявний» with that account, while it is open. Synthetic
 * batches only; every request of the page is answered.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b4";
const F1 = "00000000-0000-4000-8000-0000000000f4";
const CARD = "00000000-0000-4000-8000-0000000000c1";
const CASH = "00000000-0000-4000-8000-0000000000c2";
const GONE = "00000000-0000-4000-8000-0000000000c3";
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

const row = (key: string, name: string, over: Record<string, unknown> = {}) => ({
  parts: [{ fileId: F1, key }],
  name,
  source: "column",
  currency: "UAH",
  currencies: ["UAH"],
  period: { from: "2025-03-01", to: "2025-05-29" },
  rowCount: 4,
  decision: null,
  accountId: null,
  into: null,
  awaitsConfirmation: false,
  balances: [],
  addCurrencies: [],
  suggestedBalance: null,
  mergedRows: 0,
  mergedFrom: [],
  reissuedOf: [],
  balanceMissing: false,
  balanceAbsent: false,
  previousAccountId: null,
  ...over,
});
const account = (id: string, name: string, status = "active") => ({
  id,
  kind: "current",
  name,
  status,
  number: null,
  currencies: [{ currency: "UAH" }],
});

function api(rows: unknown[], accounts: unknown[]) {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: batch }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: rows } }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: () => ({ status: 200, body: { version: 4 } }),
    "GET /v1/accounts": () => ({ status: 200, body: { items: accounts, nextCursor: null } }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({ status: 200, body: { files: [] } }),
    "GET /v1/me/permissions": () => ({ status: 200, body: { permissions: ["accounts.create"] } }),
  });
}
const decisions = (calls: Call[]) =>
  calls
    .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
    .flatMap((c) => (c.body as { decisions: Record<string, unknown>[] }).decisions);

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(cleanup);

describe("IMP-04@main-flows FR 3: the accounts of a table imported before", () => {
  it("IMP-04@main-flows FR 3: each column goes to the account its rows went to last time, and the choice is saved", async () => {
    const { client, calls } = api(
      [row("a0", "Картка", { previousAccountId: CARD }), row("a1", "Готівка", { previousAccountId: CASH })],
      [account(CASH, "Готівка"), account(CARD, "Картка")],
    );
    renderAt(at, client);
    await waitFor(() => expect(decisions(calls)).toHaveLength(2));
    expect(decisions(calls)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "file-account",
          fileId: F1,
          account: "a0",
          action: "existing",
          accountId: CARD,
        }),
        expect.objectContaining({
          kind: "file-account",
          fileId: F1,
          account: "a1",
          action: "existing",
          accountId: CASH,
        }),
      ]),
    );
    expect(screen.queryByText(/^Буде створено рахунків/)).toBeNull();
  });

  it("IMP-04@main-flows FR 3: an account of the last import that is no longer open is not offered — the row falls back to the usual default", () => {
    const r = row("a0", "Картка", { previousAccountId: GONE }) as unknown as AccountRow;
    const items = [account(CARD, "Картка"), account(GONE, "Стара", "closed")].filter(
      (a) => a.status === "active",
    );
    expect(defaultChoice(r, items as never)).toMatchObject({ action: "create" });
    // No earlier import: the usual default.
    expect(defaultChoice(row("a1", "Готівка") as unknown as AccountRow, items as never)).toMatchObject({
      action: "create",
    });
  });
});
