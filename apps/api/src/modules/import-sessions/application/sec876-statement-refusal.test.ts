import { describe, expect, it } from "vitest";
import { reconcileStatementBalances, type StatementBalance } from "./statements.ts";

const ACCOUNT = "00000000-0000-4000-8000-0000000000a1";
const HOUSEHOLD = "00000000-0000-4000-8000-0000000000b1";
const FILE = "00000000-0000-4000-8000-0000000000d1";
const USER = "00000000-0000-4000-8000-0000000000c1";
const statement = (over: Partial<StatementBalance> = {}): StatementBalance => ({
  batchFileId: FILE,
  accountId: ACCOUNT,
  end: "2026-10-16",
  closing: "640.00",
  currency: "EUR",
  choice: "update",
  ...over,
});

describe("SEC-876: a refused statement step is never silent", () => {
  for (const kind of ["postings-pending", "not-found", "closed", "bad-date", "permanent"])
    it(`a user's balance choice answered «${kind}» is reported to the failure hook`, async () => {
      const failures: unknown[] = [];
      await reconcileStatementBalances(
        { reconcile: async () => ({ kind }) },
        HOUSEHOLD,
        USER,
        [statement()],
        (e) => failures.push(e),
      );
      expect(failures).toHaveLength(1);
    });
  it("a malformed closing amount fails one file, not the rest", async () => {
    const failures: unknown[] = [];
    const seen: string[] = [];
    await reconcileStatementBalances(
      {
        reconcile: async (_h, s) => {
          seen.push(s.statementEnd);
          return { kind: "none" };
        },
      },
      HOUSEHOLD,
      USER,
      [statement({ closing: "not-a-number" }), statement({ end: "2026-10-17" })],
      (e) => failures.push(e),
    );
    expect(failures).toHaveLength(1);
    expect(seen).toEqual(["2026-10-17"]);
  });
  it("a changed or unchanged result is not a failure", async () => {
    const failures: unknown[] = [];
    for (const kind of ["none", "changed", "deleted"])
      await reconcileStatementBalances(
        { reconcile: async () => ({ kind }) },
        HOUSEHOLD,
        USER,
        [statement()],
        (e) => failures.push(e),
      );
    expect(failures).toHaveLength(0);
  });
});
