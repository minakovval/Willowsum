import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { accountRows } from "./account-rows.ts";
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

/** IMP-08@main-flows FR 21 (AC51–56): the rows of «Рахунки» and the decision for files of one account. Synthetic checks. */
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
const mar = review(3, ["2026-03-01", "2026-03-31"], ["180.00", "90.00"]);
const forms = new Map([1, 2, 3].map((n) => [id(n), "form"]));
const files = new Map([jan, feb, mar].map((f) => [f.batchFileId, f]));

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

describe("IMP-08@main-flows FR 21: the rows of files of one account", () => {
  it("IMP-08@main-flows AC51: a proven group is one row of all parts, the whole period, the last file's balance and a name", () => {
    const rows = accountRows([mar, jan, feb], [], forms);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      parts: [1, 2, 3].map((n) => ({ fileId: id(n), key: null })),
      period: { from: "2026-01-01", to: "2026-03-31" },
      currencies: ["EUR"],
      decision: null,
      suggestedBalance: { amount: "90.00", date: "2026-03-31" },
      joined: { status: "proven", reasons: [], gaps: [] },
      offer: null,
      suggestedName: "Приклад Банк ··4417 EUR",
    });
  });

  it("IMP-08@main-flows AC53: an offered group keeps separate rows, each with the offer and its reason", () => {
    const other = review(2, ["2026-02-01", "2026-02-28"], ["251.00", "180.00"]);
    const rows = accountRows([jan, other], [], forms);
    expect(rows.map((r) => r.joined)).toEqual([null, null]);
    expect(rows.map((r) => r.offer)).toEqual(
      [1, 2].map(() => ({ fileIds: [id(1), id(2)], reasons: ["balance-mismatch"] })),
    );
  });

  it("IMP-08@main-flows AC55: «Розділити» — each file with a decision of its own has a row of its own", () => {
    const rows = accountRows([jan, feb, mar], [create(1), create(2), create(3)], forms);
    expect(rows.map((r) => [r.parts.length, r.joined, r.offer])).toEqual(
      [1, 2, 3].map(() => [1, null, null]),
    );
  });

  it("IMP-08@main-flows FR 21: files put into another are its row, the target first, with its decision", () => {
    const rows = accountRows([jan, feb, mar], [create(2), into(1, 2), into(3, 2)], forms);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      parts: [2, 1, 3].map((n) => ({ fileId: id(n), key: null })),
      decision: "create",
      name: "Рахунок",
      balanceMissing: true,
      joined: { status: "proven", reasons: [] },
      suggestedBalance: { amount: "90.00" },
    });
  });

  it("IMP-08@main-flows FR 21: a target that became the space's account leaves the merged file undecided on its own row", () => {
    const rows = accountRows(
      [jan, feb],
      [own(1, { action: "existing", accountId: MINE }), into(2, 1)],
      forms,
    );
    expect(rows.map((r) => r.decision)).toEqual(["existing", null]);
  });

  it("IMP-08@main-flows FR 21: the same space account from several files offers the latest file's balance, or none", () => {
    const bound = (f: FileReview): FileReview => ({ ...f, accountId: MINE });
    expect(accountRows([bound(feb), bound(mar), bound(jan)], [], forms)[0]!.suggestedBalance).toMatchObject({
      amount: "90.00",
      date: "2026-03-31",
    });
    const silent = bound(review(3, ["2026-03-01", "2026-03-31"], ["180.00", null]));
    expect(accountRows([bound(jan), silent], [], forms)[0]!.suggestedBalance).toBeNull();
  });
});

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
    expect(ownAccountOf(feb, at(create(1), into(2, 1)))).toBe(createdAccountId(BATCH, id(1), "own"));
    expect(ownAccountOf(feb, at(into(2, 1)))).toBeNull();
    expect(ownAccountOf(feb, at(own(1, { action: "skip" }), into(2, 1)))).toBeNull();
    expect(ownAccountOf(feb, at(own(1, { action: "existing", accountId: MINE }), into(2, 1)))).toBeNull();
  });
});
