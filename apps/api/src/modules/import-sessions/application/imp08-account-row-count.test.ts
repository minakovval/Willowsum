import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { accountRows } from "./account-rows.ts";
import { slotOf, type Decided, type DecisionInput, type FileReview, type StoredDecision } from "./review.ts";

/** IMP-08@main-flows FR 6: «Транзакцій» of a file with one account is what the parse recorded. Synthetic checks. */
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const BATCH = id(9);
const MINE = "00000000-0000-4000-8000-0000000000a1";

const review = (
  n: number,
  rows: number | null,
  [start, end]: [string, string] = [`2026-0${n}-01`, `2026-0${n}-20`],
  [opening, closing]: [string | null, string | null] = [null, null],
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
      // Checks recorded before the card's facts have no `card`.
      ...(rows === null ? {} : { card: { rows: { parsed: rows, inTable: rows + 2 } } }),
    } as unknown as StatementChecks,
  }) as unknown as FileReview;

const stored = (d: DecisionInput): Decided => ({
  slot: slotOf(d),
  fileId: d.fileId,
  decision: d as StoredDecision,
  decidedBy: id(8),
  decidedAt: new Date(0),
});
const own = (n: number, more: object): Decided =>
  stored({ kind: "file-account", fileId: id(n), account: "own", ...more } as DecisionInput);

const forms = new Map([1, 2, 3].map((n) => [id(n), "form"]));
const chain = (counts: readonly (number | null)[]) =>
  counts.map((c, i) => review(i + 1, c, undefined, [`${100 + i}.00`, `${101 + i}.00`]));

describe("IMP-08@main-flows FR 6: the count of a statement's row", () => {
  it("IMP-08@main-flows FR 6: the row of a file with one account counts the rows the parse read", () => {
    expect(accountRows([review(1, 120)], []).map((r) => r.rowCount)).toEqual([120]);
  });

  it("IMP-08@main-flows FR 6: checks recorded without the card's facts leave the count unknown", () => {
    expect(accountRows([review(1, null)], []).map((r) => r.rowCount)).toEqual([null]);
  });

  it("IMP-08@main-flows FR 6: a skipped file keeps its own count and adds it to no other row", () => {
    const rows = accountRows([review(1, 5), review(2, 7)], [own(1, { action: "skip" })]);
    expect(rows.map((r) => [r.decision, r.rowCount])).toEqual([
      ["skip", 5],
      [null, 7],
    ]);
  });

  it("IMP-08@main-flows FR 6: a joined row of files sums their counts", () => {
    const rows = accountRows(chain([3, 4, 5]), [], forms);
    expect(rows.map((r) => [r.parts.length, r.rowCount])).toEqual([[3, 12]]);
  });

  it("IMP-08@main-flows FR 6: a joined row with one file of unknown count has no count", () => {
    const rows = accountRows(chain([3, null, 5]), [], forms);
    expect(rows.map((r) => [r.parts.length, r.rowCount])).toEqual([[3, null]]);
  });

  it("IMP-08@main-flows FR 6: files that go to one account of the space share a row and its summed count", () => {
    const to = { action: "existing", accountId: MINE };
    const both = (second: number | null) =>
      accountRows([review(1, 3), review(2, second)], [own(1, to), own(2, to)]);
    expect(both(4).map((r) => [r.parts.length, r.rowCount])).toEqual([[2, 7]]);
    expect(both(null).map((r) => [r.parts.length, r.rowCount])).toEqual([[2, null]]);
  });
});

describe("ENG-08@engine AC 12: rows a table's question keeps unread are still the account's rows", () => {
  const waiting = (table: number | null): FileReview => {
    const f = review(1, 0);
    return {
      ...f,
      checks: {
        ...f.checks,
        flags: [],
        card: { rows: { parsed: 0, inTable: 66 } },
        engine: { open: [{ field: table === null ? "account" : "date-order", table }] },
      } as unknown as StatementChecks,
    };
  };
  const count = (f: FileReview) => accountRows([f], [])[0]!.rowCount;

  it("ENG-08@engine AC 12: every row of the table while its question is open", () => {
    expect(count(waiting(0))).toBe(66);
  });

  it("ENG-08@engine AC 12: a question about the file leaves the recorded count", () => {
    expect(count(waiting(null))).toBe(0);
  });
});

describe("IMP-08@main-flows FR 8: whether a row's files have any balance", () => {
  const bare = (n: number, noBalances: boolean): FileReview => {
    const r = review(n, 3, undefined, [`${100 + n - 1}.00`, `${100 + n}.00`]);
    const bounds = { ...r.checks!.bounds!, ...(noBalances && { noBalances: true as const }) };
    return { ...r, checks: { ...r.checks!, bounds } };
  };

  it("IMP-08@main-flows FR 8: a file with no balances says so, one with a balance does not", () => {
    expect(accountRows([bare(1, true)], []).map((r) => r.balanceAbsent)).toEqual([true]);
    expect(accountRows([bare(1, false)], []).map((r) => r.balanceAbsent)).toEqual([false]);
  });

  it("IMP-08@main-flows FR 8: a joined row has none only when none of its files has", () => {
    const rows = (second: boolean) => accountRows([bare(1, true), bare(2, second)], [], forms);
    expect(rows(true).map((r) => [r.parts.length, r.balanceAbsent])).toEqual([[2, true]]);
    expect(rows(false).map((r) => [r.parts.length, r.balanceAbsent])).toEqual([[2, false]]);
  });
});
