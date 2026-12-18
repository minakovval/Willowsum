import { cleanup, screen, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { POLLING } from "./useImportStep.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });

/**
 * IMP-05@main-flows FR 4, AC3, EC1: the marks of the parse are facts on the file card of «Файли». Synthetic files only;
 * every request of the page is answered.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const NAME = "privat-oct-2026-with-a-very-long-name-of-the-statement.xlsx";

function page(over: { checks: unknown; table?: boolean }) {
  const handlers: Record<string, () => Reply> = {
    "GET /v1/accounts": () => ({
      status: 200,
      body: {
        items: [
          {
            id: ACCOUNT,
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
            inProfileCurrency: null,
            currencies: [],
            creditCard: null,
            loan: null,
          },
        ],
        nextCursor: null,
      },
    }),
    [`GET /v1/import/batches/${BATCH}`]: () => ({
      status: 200,
      body: {
        id: BATCH,
        name: null,
        state: "parsed",
        version: 1,
        createdAt: "2026-11-02T10:00:00Z",
        lastActionAt: "2026-11-02T10:00:00Z",
        applying: false,
        files: { accepted: 1, rejected: 0 },
        fileList: [
          {
            id: F1,
            position: 1,
            fileName: NAME,
            status: "accepted",
            format: "xlsx",
            sizeBytes: 1000,
            rejectionCode: null,
            createdAt: "2026-11-02T10:00:00Z",
            rejection: null,
          },
        ],
      },
    }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({
      status: 200,
      body: {
        batch: { id: BATCH, state: "parsed" },
        progress: { pending: 0, parsed: 1, failed: 0 },
        files: [
          {
            fileId: F1,
            position: 1,
            state: "parsed",
            refusal: null,
            recipe: null,
            accountId: ACCOUNT,
            engineVersion: "1",
            rowCount: 40,
            checks: over.checks,
            detected: over.table
              ? undefined
              : { bank: "ПриватБанк", currency: "EUR", mask: "…4417", accountMatch: "picked" },
            historyFile: over.table ? { looksLikeHistory: true, columns: [], asStatement: false } : undefined,
            history: null,
            previousFileId: null,
          },
        ],
      },
    }),
    [`GET /v1/import/batches/${BATCH}/readiness`]: () => ({
      status: 200,
      body: { ready: true, refusals: [], codes: [], files: [] },
    }),
  };
  const { client } = fakeApi(handlers);
  renderAt(`#/import/${BATCH}`, client);
}
const flag = (code: string) => ({ code, severity: "review" });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  POLLING.ms = 5;
});
afterEach(cleanup);

describe("IMP-05@main-flows FR 4 — the marks on the file card", () => {
  it("IMP-05@main-flows FR 4, IMP-17@main-flows FR 3: «клітинки з формулами» and «приховані аркуші» stand on the card of a statement as facts, with «залишок не перевірявся»", async () => {
    page({
      checks: {
        currency: "EUR",
        flags: [flag("formula-cells"), flag("hidden-sheets"), flag("balance-not-checked")],
      },
    });
    const card = within((await screen.findByText(NAME)).closest("li")!);
    expect(card.getByText("Клітинки з формулами.")).toBeTruthy();
    expect(card.getByText("Приховані аркуші.")).toBeTruthy();
    expect(card.getByText("Залишок не перевірявся.")).toBeTruthy();
    expect(card.queryByText("Підсумки виписки збігаються")).toBeNull();
  });

  it("IMP-05@main-flows FR 4: a statement whose checks all passed says «Підсумки виписки збігаються» on its card", async () => {
    page({ checks: { currency: "EUR", flags: [] } });
    const card = within((await screen.findByText(NAME)).closest("li")!);
    expect(card.getByText("Підсумки виписки збігаються")).toBeTruthy();
  });

  it("IMP-05@main-flows AC3, IMP-17@main-flows FR 3: a table of the user's own with no balance shows «залишок не перевірявся» neither on the card nor as a question", async () => {
    page({ checks: { currency: null, flags: [flag("balance-not-checked")] }, table: true });
    const card = within((await screen.findByText(NAME)).closest("li")!);
    expect(card.queryByText("Залишок не перевірявся.")).toBeNull();
    expect(card.queryByText("Підсумки виписки збігаються")).toBeNull();
  });
});
