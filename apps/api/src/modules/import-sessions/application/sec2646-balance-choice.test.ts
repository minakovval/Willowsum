// Security review of #2646, IMP-17@engine FR 1, FR 2, AC1: a balance choice answers the mismatch it was made on. A
// re-read whose closing balance or difference is another one asks again. Every file and figure here is invented.
import { describe, expect, it } from "vitest";

import { statementBalances } from "./apply.ts";
import { carryDecisions } from "./reparse.ts";
import { readiness, slotOf, type Decided, type DecisionInput, type FileReview } from "./review.ts";

const FILE = "00000000-0000-4000-8000-000000000003";
const ACCOUNT = "00000000-0000-4000-8000-000000000005";

/** A file of 1000.00 − 200.00 whose typed closing balance does not agree. */
const mismatch = (closing: string, difference: string): FileReview =>
  ({
    batchFileId: FILE,
    accountId: ACCOUNT,
    accountCurrency: "EUR",
    checks: {
      currency: "EUR",
      controls: [],
      bounds: {
        start: "2026-05-13",
        end: "2026-05-14",
        opening: null,
        closing,
        currency: "EUR",
        closingEntered: true,
      },
      account: { status: "match" },
      signs: { rows: [], unconfirmed: [], card: null },
      clarifications: [],
      flags: [{ code: "checksum-mismatch", severity: "blocking", difference }],
      cardDebt: null,
      engine: { open: [], systemAnswered: 0, review: { reason: "check-failed", rows: [] } },
    },
  }) as unknown as FileReview;

const decided = (decision: DecisionInput): Decided =>
  ({
    slot: slotOf(decision),
    fileId: FILE,
    decision,
    decidedBy: "member",
    decidedAt: new Date("2026-07-01T10:00:00Z"),
  }) as Decided;
const looked = decided({ kind: "rows-reviewed", fileId: FILE });

const reread = (before: FileReview, after: FileReview, choice: "update" | "keep") =>
  carryDecisions(
    [decided({ kind: "balance", fileId: FILE, choice }), looked],
    before,
    new Map(),
    new Map([[FILE, after]]),
  );

describe("SEC-2646 IMP-17@engine FR 1: a balance choice and another mismatch", () => {
  it("«update» chosen for 799.99 does not set the account to a 79.99 typed later", () => {
    const after = mismatch("79.99", "-720.01");
    const { carried } = reread(mismatch("799.99", "-0.01"), after, "update");
    const ready = readiness([after], [...carried, looked]);
    const set = ready.ready ? statementBalances([{ review: after, plan: ready.files[0]! } as never]) : [];
    expect(set).toEqual([]);
    expect(ready.refusals.map(({ code }) => code)).toEqual(["flags"]);
  });

  it("«keep» chosen for −0.01 does not answer a difference of 170", () => {
    const after = mismatch("799.99", "170");
    const { carried, lost } = reread(mismatch("799.99", "-0.01"), after, "keep");
    expect(carried).toEqual([]);
    expect(lost).toEqual([{ kind: "balance", count: 1, accounts: [] }]);
  });

  it("the same difference from another closing balance asks again", () => {
    const { carried, lost } = reread(mismatch("799.99", "-0.01"), mismatch("649.99", "-0.01"), "update");
    expect(carried).toEqual([]);
    expect(lost).toEqual([{ kind: "balance", count: 1, accounts: [] }]);
  });

  it("a file the old engine read keeps its choice, as before", () => {
    const old = (difference: string) => {
      const file = mismatch("799.99", difference);
      return { ...file, checks: { ...file.checks, engine: undefined } } as unknown as FileReview;
    };
    expect(reread(old("-0.01"), old("170"), "keep").carried).toHaveLength(1);
  });

  it("the same mismatch read again keeps its choice", () => {
    const same = mismatch("799.99", "-0.01");
    expect(reread(same, mismatch("799.99", "-0.01"), "update").carried.map((d) => d.decision)).toEqual([
      { kind: "balance", fileId: FILE, choice: "update" },
    ]);
  });
});
