import { describe, expect, it } from "vitest";
import type { StatementAnalysis, StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { carryDecisions, REPARSE_CHANGES_LISTED, reparseDiff } from "./reparse.ts";
import type { Decided, FileReview } from "./review.ts";

/**
 * IMP-07@PoC FR 8, FR 10 (pure part): the old reading of a file against the new — the counts, the row changes and the
 * person's decisions carried by row identity (date, amount, currency, description). Synthetic rows and checks of the
 * shape the parse gives.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const AT = new Date("2026-11-29T10:00:00Z");

const event = (row: number, over: Partial<StatementEvent> = {}): StatementEvent => ({
  row,
  date: "2026-03-15",
  valueDate: null,
  currency: "EUR",
  legs: [{ amount: `-${row}.00`, currency: "EUR" }],
  fee: null,
  balance: null,
  original: null,
  rate: null,
  description: `Синтетична покупка ${row}`,
  counterparty: null,
  reference: null,
  currencyMark: null,
  flags: [],
  ...over,
});

const analysis: StatementAnalysis = {
  table: { headerRow: 1, dataRows: 0, evidence: [] },
  columns: [],
  dates: null,
  numbers: null,
  sign: null,
  currency: { mode: "unknown", code: null, evidence: [] },
};

function review(rows: readonly number[], fileId = FILE): FileReview {
  return {
    batchFileId: fileId,
    batchId: "00000000-0000-4000-8000-0000000000b1",
    accountId: "00000000-0000-4000-8000-0000000000a1",
    accountCurrency: "EUR",
    suggestedAccountId: null,
    checks: {
      currency: "EUR",
      bounds: { start: null, end: null, opening: null, closing: null, currency: "EUR" },
      account: { status: "match", reasons: [] },
      signs: {
        rows: rows.map((row) => ({
          row,
          basis: "balance-chain" as const,
          confidence: 0.95,
          confirmed: true,
        })),
        unconfirmed: [],
        card: null,
      },
      clarifications: [],
      flags: [],
    } as unknown as StatementChecks,
    history: {
      status: "unknown",
      range: null,
      previousClosing: null,
      newOpening: null,
      difference: null,
      currency: "EUR",
    },
    previousFileId: null,
    recordedAt: AT,
  };
}

const excluded = (row: number, fileId = FILE): Decided => ({
  slot: `row:${fileId}:${row}`,
  fileId,
  decision: { kind: "row", fileId, row, action: "exclude" },
  decidedBy: FILE,
  decidedAt: AT,
});

const rowsOf = (events: readonly StatementEvent[]) => events.map((e) => e.row);

describe("IMP-07@PoC FR 8: the preview's counts and row changes", () => {
  it("IMP-07@PoC AC3: 120 rows read again — the counts of changed, added and removed rows and each row's change (date, amount, currency, description, counterparty, state)", () => {
    const old = Array.from({ length: 120 }, (_, i) => event(i + 2));
    // The new reading: rows 2–11 have another counterparty (changed), 12–13 are gone, a header row less moves every
    // row up by one (the row number sets no identity), and one new row at the end.
    const fresh = old
      .filter((e) => e.row !== 12 && e.row !== 13)
      .map((e) => ({ ...e, row: e.row - 1, ...(e.row <= 11 ? { counterparty: "ТОВ «Вигадка»" } : {}) }))
      .concat([event(200, { description: "Нова синтетична" })]);
    const diff = reparseDiff(
      { events: old, analysis, review: review(rowsOf(old)), decisions: [] },
      { events: fresh, analysis, review: review(rowsOf(fresh)) },
      new Map([[FILE, review(rowsOf(fresh))]]),
    );
    expect(diff).toMatchObject({
      rowsBefore: 120,
      rowsAfter: 119,
      changed: 10,
      added: 1,
      removed: 2,
      more: false,
    });
    expect(diff.changes).toHaveLength(13);
    expect(diff.changes[0]).toEqual({
      change: "changed",
      before: {
        row: 2,
        date: "2026-03-15",
        amount: "-2.00",
        currency: "EUR",
        description: "Синтетична покупка 2",
        counterparty: null,
        state: "ok",
      },
      after: {
        row: 1,
        date: "2026-03-15",
        amount: "-2.00",
        currency: "EUR",
        description: "Синтетична покупка 2",
        counterparty: "ТОВ «Вигадка»",
        state: "ok",
      },
    });
    expect(diff.changes.filter((c) => c.change === "removed").map((c) => c.before!.row)).toEqual([12, 13]);
    expect(diff.changes.filter((c) => c.change === "added").map((c) => c.after!.row)).toEqual([200]);
  });

  it(`IMP-07@PoC FR 8: at most ${REPARSE_CHANGES_LISTED} row changes are listed; the counts stay whole`, () => {
    const old = Array.from({ length: 300 }, (_, i) => event(i + 2));
    const fresh = old.map((e) => ({ ...e, currency: "USD" }));
    const diff = reparseDiff(
      { events: old, analysis, review: review(rowsOf(old)), decisions: [] },
      { events: fresh, analysis, review: review(rowsOf(fresh)) },
      new Map([[FILE, review(rowsOf(fresh))]]),
    );
    expect([diff.added, diff.removed, diff.changes.length, diff.more]).toEqual([300, 300, 200, true]);
  });

  it("IMP-07@PoC FR 8: a decision whose row is not in the new reading is «під загрозою»; a row's IBAN in a text keeps its last 4 characters", () => {
    const iban = ["UA", "00", "111111", "0000000", "222222", "334821"].join("");
    const old = [event(2), event(3, { description: `Платіж ${iban}` })];
    const fresh = [event(2)];
    const diff = reparseDiff(
      { events: old, analysis, review: review([2, 3]), decisions: [excluded(2), excluded(3)] },
      { events: fresh, analysis, review: review([2]) },
      new Map([[FILE, review([2])]]),
    );
    expect([diff.decisionsCarried, diff.decisionsAtRisk]).toEqual([1, 1]);
    expect(JSON.stringify(diff.changes)).not.toContain(iban);
    expect(diff.changes[0]!.before!.description).toBe("Платіж …4821");
  });
});

describe("IMP-07@PoC FR 10: the person's decisions carried to the new reading", () => {
  it("IMP-07@PoC AC4 (pure part): 3 rows excluded and present in the new reading under other numbers stay excluded there", () => {
    const pairs = new Map([
      [4, 3],
      [5, 4],
      [9, 8],
    ]);
    const { carried, dropped } = carryDecisions(
      [excluded(4), excluded(5), excluded(9)],
      FILE,
      pairs,
      new Map([[FILE, review([3, 4, 8])]]),
    );
    expect(dropped).toBe(0);
    expect(carried.map((d) => [d.slot, d.decision])).toEqual([
      [`row:${FILE}:3`, { kind: "row", fileId: FILE, row: 3, action: "exclude" }],
      [`row:${FILE}:4`, { kind: "row", fileId: FILE, row: 4, action: "exclude" }],
      [`row:${FILE}:8`, { kind: "row", fileId: FILE, row: 8, action: "exclude" }],
    ]);
    // Who decided and when is the person's, not the re-parse's.
    expect(carried.every((d) => d.decidedBy === FILE && d.decidedAt === AT)).toBe(true);
  });

  it("IMP-07@PoC FR 10: accepted, flipped and «імпортувати все одно» rows are carried; another file's decisions are not this file's to carry", () => {
    const of = (row: number, action: "accept" | "flip-sign" | "import-anyway"): Decided => ({
      ...excluded(row),
      decision: { kind: "row", fileId: FILE, row, action },
    });
    const { carried } = carryDecisions(
      [of(2, "accept"), of(3, "flip-sign"), of(4, "import-anyway"), excluded(2, OTHER)],
      FILE,
      new Map([
        [2, 2],
        [3, 3],
        [4, 4],
      ]),
      new Map([
        [FILE, review([2, 3, 4])],
        [OTHER, review([2], OTHER)],
      ]),
    );
    expect(carried.map((d) => (d.decision.kind === "row" ? d.decision.action : null))).toEqual([
      "accept",
      "flip-sign",
      "import-anyway",
    ]);
  });

  it("IMP-07@PoC FR 10: a decision the new reading has nothing to decide on (the row is not in its checks) is not carried", () => {
    const { carried, dropped } = carryDecisions(
      [excluded(2)],
      FILE,
      new Map([[2, 2]]),
      new Map([[FILE, review([])]]),
    );
    expect([carried.length, dropped]).toEqual([0, 1]);
  });
});
