import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { statementBalances, type ReadyFile } from "./apply.ts";
import { reconcileStatementBalances, type StatementBalance } from "./statements.ts";

/**
 * IMP-17@poc FR 3, FR 4: what the apply hands to the accounts after its commit — each file's closing balance with the
 * statement's end and the user's balance choice; money as decimal strings. Pure: the accounts are a recording port.
 */
const ACCOUNT = "00000000-0000-4000-8000-0000000000a1";
const HOUSEHOLD = "00000000-0000-4000-8000-0000000000b1";
const USER = "00000000-0000-4000-8000-0000000000c1";

const FILE = "00000000-0000-4000-8000-0000000000d1";
const file = (over: { end?: string | null; closing?: string | null; balance?: "update" | "keep" | null }) =>
  ({
    review: {
      batchFileId: FILE,
      accountId: ACCOUNT,
      accountCurrency: "EUR",
      checks: {
        currency: "EUR",
        bounds: {
          start: "2026-10-01",
          end: "end" in over ? over.end : "2026-10-16",
          opening: "1000.00",
          closing: "closing" in over ? over.closing : "640.00",
          currency: "EUR",
        },
      },
    },
    plan: { balance: over.balance ?? null },
  }) as unknown as ReadyFile;

describe("IMP-17@poc FR 3, FR 4: the closing balance after the apply", () => {
  it("IMP-17@poc FR 3: a file with a closing balance carries its end, amount and the user's choice; a file without one carries nothing (FR 6)", () => {
    expect(
      statementBalances([file({ balance: "update" }), file({ closing: null }), file({ end: null })]),
    ).toEqual([
      {
        batchFileId: FILE,
        accountId: ACCOUNT,
        end: "2026-10-16",
        closing: "640.00",
        currency: "EUR",
        choice: "update",
      },
    ]);
  });

  it("IMP-17@poc FR 3: a closing balance of unknown meaning goes to no account unless the person chose what to do with it (#2492)", () => {
    const unclear = (balance: "update" | null) => {
      const f = file({ balance });
      return {
        ...f,
        review: {
          ...f.review,
          checks: { ...f.review.checks, bounds: { ...f.review.checks.bounds, balanceUnclear: true } },
        },
      } as ReadyFile;
    };
    expect(statementBalances([unclear(null)])).toEqual([]);
    expect(statementBalances([unclear("update")])).toMatchObject([{ closing: "640.00", choice: "update" }]);
  });

  it("IMP-17@poc FR 3: each file goes to the accounts as Money with the user's choice; a failed one is reported and the next still goes", async () => {
    const seen: unknown[] = [];
    const failures: unknown[] = [];
    const statements: StatementBalance[] = [
      {
        batchFileId: FILE,
        accountId: ACCOUNT,
        end: "2026-10-16",
        closing: "640.00",
        currency: "EUR",
        choice: "keep",
      },
      {
        batchFileId: FILE,
        accountId: ACCOUNT,
        end: "2026-10-17",
        closing: "650.00",
        currency: "EUR",
        choice: null,
      },
    ];
    let first = true;
    await reconcileStatementBalances(
      {
        reconcile: async (household, s) => {
          seen.push([household, s]);
          if (first) {
            first = false;
            throw new Error("boom");
          }
        },
      },
      HOUSEHOLD,
      USER,
      statements,
      (e) => failures.push(e),
    );
    expect(failures).toHaveLength(1);
    expect(seen).toEqual([
      [
        HOUSEHOLD,
        {
          accountId: ACCOUNT,
          statementEnd: "2026-10-16",
          closingBalance: Money.of("640.00", "EUR"),
          choice: "keep",
          actorId: USER,
        },
      ],
      [
        HOUSEHOLD,
        { accountId: ACCOUNT, statementEnd: "2026-10-17", closingBalance: Money.of("650.00", "EUR") },
      ],
    ]);
  });
});
