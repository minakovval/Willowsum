import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { createdAccountId } from "./account-ids.ts";
import {
  checkDecision,
  ownAccountOf,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
  type StoredDecision,
} from "./review.ts";

/** IMP-08@main-flows FR 21 (AC51, AC52, AC55): the decision for files of one account. Synthetic checks. */
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const BATCH = id(9);
const MINE = "00000000-0000-4000-8000-0000000000a1";

const review = (
  n: number,
  [start, end]: [string, string],
  [opening, closing]: [string | null, string | null],
  accountId: string | null = null,
): FileReview =>
  ({
    batchFileId: id(n),
    batchId: BATCH,
    accountId,
    accountCurrency: null,
    suggestedAccountId: null,
    checks: {
      currency: "EUR",
      currencies: ["EUR"],
      controls: [],
      bounds: { start, end, opening, closing, currency: "EUR" },
      account: { status: "match", reasons: [] },
      detected: { bank: "Приклад Банк", mask: "…4417", currency: "EUR", bankInDirectory: false },
    } as unknown as StatementChecks,
  }) as unknown as FileReview;

const jan = review(1, ["2026-01-01", "2026-01-31"], ["100.00", "250.00"]);
const feb = review(2, ["2026-02-01", "2026-02-28"], ["250.00", "180.00"]);
const files = new Map([jan, feb].map((f) => [f.batchFileId, f]));

const stored = (d: DecisionInput): Decided => ({
  slot: slotOf(d),
  fileId: d.fileId,
  decision: d as StoredDecision,
  decidedBy: id(8),
  decidedAt: new Date(0),
});
const own = (n: number, more: object): Decided =>
  stored({ kind: "file-account", fileId: id(n), account: "own", ...more } as DecisionInput);
const into = (n: number, target: number) => own(n, { action: "merge", intoFile: id(target) });
const create = (n: number) => own(n, { action: "create", name: "Рахунок", currency: "EUR" });

describe("IMP-08@main-flows FR 21: the decision `intoFile`", () => {
  const input = (more: object) =>
    ({ kind: "file-account", fileId: id(2), account: "own", action: "merge", ...more }) as DecisionInput;

  it("IMP-08@main-flows FR 21: kept for two files with one account each", () => {
    expect(checkDecision(input({ intoFile: id(1) }), files, 0)).toEqual({
      kind: "file-account",
      fileId: id(2),
      account: "own",
      action: "merge",
      intoFile: id(1),
    });
  });

  it("IMP-08@main-flows FR 21: a file of another batch or space is unknown", () => {
    expect(() => checkDecision(input({ intoFile: id(7) }), files, 0)).toThrow(
      expect.objectContaining({ issue: "UNKNOWN_FILE" }),
    );
  });

  it("IMP-08@main-flows FR 21: refused for itself, a bound file, a file with several accounts or another action", () => {
    const several = {
      ...jan,
      checks: { ...jan.checks, accounts: { source: "column", accounts: [], unassigned: 0 } },
    } as FileReview;
    const cases: [DecisionInput, ReadonlyMap<string, FileReview>][] = [
      [input({ intoFile: id(2) }), files],
      [input({ intoFile: id(1), action: "skip" }), files],
      [input({ intoFile: id(1) }), new Map([...files, [id(1), several]])],
      [input({ intoFile: id(1) }), new Map([...files, [id(2), { ...feb, accountId: MINE }]])],
    ];
    for (const [d, known] of cases)
      expect(() => checkDecision(d, known, 0)).toThrow(expect.objectContaining({ issue: "NOT_IN_CHECKS" }));
  });

  it("IMP-08@main-flows FR 21: the merged file goes to the account made for the target; otherwise it is undecided", () => {
    const at = (...all: Decided[]) => new Map(all.map((d) => [d.slot, d.decision]));
    expect(ownAccountOf(feb, at(create(1), into(2, 1)))).toBe(
      createdAccountId(BATCH, id(1), "own", undefined),
    );
    expect(ownAccountOf(feb, at(into(2, 1)))).toBeNull();
    expect(ownAccountOf(feb, at(own(1, { action: "skip" }), into(2, 1)))).toBeNull();
    expect(ownAccountOf(feb, at(own(1, { action: "existing", accountId: MINE }), into(2, 1)))).toBeNull();
  });
});
