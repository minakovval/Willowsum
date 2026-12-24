import { describe, expect, it } from "vitest";
import type { StatementAnalysis, StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { fileRows } from "./apply.ts";
import { reviewRows, summaryOf } from "./review-rows.ts";
import { readiness, type Decided, type FileReview } from "./review.ts";

/**
 * #2392 (IMP-05@poc FR 7, IMP-05@main-flows FR 6): a row may have both a sign question and an amount question; a group
 * decision closes only its own group's one. Synthetic rows.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const AT = new Date("2026-11-20T10:00:00Z");
const ROWS = [2, 3, 4];

const event = (row: number): StatementEvent => ({
  row,
  date: "2026-03-15",
  valueDate: null,
  currency: "EUR",
  legs: [{ amount: "-13300", currency: "EUR" }],
  fee: null,
  balance: null,
  original: null,
  rate: null,
  description: `Синтетичний рядок ${row}`,
  counterparty: null,
  reference: null,
  currencyMark: null,
  flags: [],
});

const review: FileReview = {
  batchFileId: FILE,
  batchId: "00000000-0000-4000-8000-0000000000b1",
  accountId: "00000000-0000-4000-8000-0000000000a1",
  accountCurrency: "EUR",
  suggestedAccountId: null,
  checks: {
    currency: "EUR",
    figures: {
      opening: null,
      closing: null,
      debitTotal: null,
      creditTotal: null,
      operations: null,
      period: null,
      currency: null,
      rows: [],
    },
    controls: [],
    bounds: { start: null, end: null, opening: null, closing: null, currency: "EUR" },
    account: { status: "match", reasons: [] },
    signs: {
      rows: ROWS.map((row) => ({ row, basis: "majority" as const, confidence: 0.4, confirmed: false })),
      unconfirmed: ROWS,
      card: null,
    },
    clarifications: ROWS.map((row) => ({
      kind: "amount" as const,
      row,
      cell: "-13.300",
      readings: [
        { decimal: "," as const, value: "-13300" },
        { decimal: "." as const, value: "-13.30" },
      ],
    })),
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

const analysis: StatementAnalysis = {
  table: { headerRow: 1, dataRows: 0, evidence: [] },
  columns: [],
  dates: null,
  numbers: null,
  sign: null,
  currency: { mode: "unknown", code: null, evidence: [] },
};

const stored = (slot: string, decision: Decided["decision"]): Decided => ({
  slot,
  fileId: decision.fileId,
  decision,
  decidedBy: FILE,
  decidedAt: AT,
});
const group = (
  g: "review" | "clarify",
  action: "accept" | "exclude" | "flip-sign",
  fileId: string | null = FILE,
): Decided => stored(`group:${fileId ?? "batch"}:${g}`, { kind: "group", fileId, group: g, action });
const row = (n: number, action: "accept" | "exclude" | "include"): Decided =>
  stored(`row:${FILE}:${n}`, { kind: "row", fileId: FILE, row: n, action });
const fileReading = stored(`reading:${FILE}:file`, {
  kind: "reading",
  fileId: FILE,
  row: 2,
  value: "-13.30",
  decimal: ".",
  applyToFile: true,
});

function look(decisions: readonly Decided[]) {
  const plan = readiness([review], decisions).files[0]!;
  const rows = reviewRows(ROWS.map(event), analysis, review, decisions, plan);
  return {
    plan,
    rows,
    system: [plan.system!.reading, plan.system!.sign],
    states: rows.map((r) => r.state),
    counts: summaryOf(rows, review, decisions).states,
  };
}

describe("IMP-05@poc FR 7, IMP-05@main-flows FR 6: a group decision closes its own question only (#2392)", () => {
  it.each([
    ["file", FILE],
    ["batch", null],
  ] as const)(
    "IMP-05@main-flows FR 6: «прийняти» of the review group of the %s keeps the three amount questions",
    (_, fileId) => {
      const v = look([group("review", "accept", fileId)]);
      expect(v.system).toEqual([3, 0]);
      expect(v.states).toEqual(ROWS.map(() => "needs-clarification"));
      expect(v.counts["needs-clarification"]).toBe(3);
      expect(v.counts["needs-review"]).toBe(0);
    },
  );

  it.each([
    ["file", FILE],
    ["batch", null],
  ] as const)(
    "IMP-05@poc FR 7: «прийняти» of the clarify group of the %s keeps the three sign questions",
    (_, fileId) => {
      const v = look([group("clarify", "accept", fileId)]);
      expect(v.system).toEqual([0, 3]);
      expect(v.states).toEqual(ROWS.map(() => "needs-review"));
      expect(v.counts["needs-review"]).toBe(3);
      expect(v.counts["needs-clarification"]).toBe(0);
    },
  );

  it("IMP-05@poc FR 7: both groups accepted close both", () => {
    const v = look([group("review", "accept"), group("clarify", "accept")]);
    expect(v.system).toEqual([0, 0]);
    expect(v.states).toEqual(ROWS.map(() => "ok"));
  });

  it("IMP-05@poc FR 7: an amount answer for the file leaves the sign questions", () => {
    const v = look([fileReading]);
    expect(v.system).toEqual([0, 3]);
    expect(v.states).toEqual(ROWS.map(() => "needs-review"));
  });

  it("IMP-05@main-flows FR 6: «перевернути знак» of the review group closes the sign, not the amount", () => {
    const v = look([group("review", "flip-sign")]);
    expect(v.system).toEqual([3, 0]);
    expect(v.plan.flipped).toEqual(ROWS);
    expect(v.states).toEqual(ROWS.map(() => "needs-clarification"));
  });

  it.each(["review", "clarify"] as const)(
    "IMP-05@poc FR 7: «виключити» of the %s group leaves the rows out and closes both",
    (g) => {
      const v = look([group(g, "exclude")]);
      expect(v.system).toEqual([0, 0]);
      expect(v.plan.excluded).toEqual(ROWS);
      expect(v.states).toEqual(ROWS.map(() => "excluded"));
    },
  );

  it("IMP-05@poc FR 7: a row's own decision closes both questions of that row only", () => {
    const v = look([row(2, "accept")]);
    expect(v.system).toEqual([2, 2]);
    expect(v.states).toEqual(["ok", "needs-clarification", "needs-clarification"]);
  });

  it("IMP-05@poc FR 7: «повернути» answers no question, the decision of each group still answers its own", () => {
    expect(look([row(2, "include")]).system).toEqual([3, 3]);
    const back = look([group("clarify", "exclude"), row(2, "include")]);
    expect(back.plan.excluded).toEqual([3, 4]);
    expect(back.system).toEqual([1, 1]);
    expect(back.states).toEqual(["needs-clarification", "excluded", "excluded"]);
    const accepted = look([group("clarify", "accept"), row(2, "include")]);
    expect(accepted.system).toEqual([0, 3]);
    expect(accepted.states).toEqual(ROWS.map(() => "needs-review"));
  });

  it("IMP-05@poc FR 7: a flipped row with a chosen reading is written with that amount and the other sign", () => {
    const v = look([group("review", "flip-sign"), fileReading]);
    const written = fileRows(ROWS.map(event), v.plan, review).rows;
    expect(written.map((r) => r.amount.amount.toString())).toEqual(["13.3", "13.3", "13.3"]);
  });
});

describe("IMP-05@poc FR 6, FR 7: the flip of a card's file and the rows it covers (security review of #2392)", () => {
  // The balance chain holds the signs as printed: no row is unconfirmed, the file has the flag «знак картки».
  const card = {
    ...review,
    checks: {
      ...review.checks,
      signs: { ...review.checks.signs, unconfirmed: [] },
      flags: [{ code: "card-sign" }],
    },
  } as unknown as FileReview;
  const lookCard = (decisions: readonly Decided[], events = ROWS.map(event), of = card) => {
    const plan = readiness([of], decisions).files[0]!;
    return { plan, states: reviewRows(events, analysis, of, decisions, plan).map((r) => r.state) };
  };

  it("IMP-05@poc FR 6, FR 7: «перевернути знак» for the file flips every row and leaves the amount questions", () => {
    const v = lookCard([group("review", "flip-sign")]);
    expect(v.plan.flipped).toEqual(ROWS);
    expect(v.plan.system!.reading).toBe(3);
    expect(v.states).toEqual(ROWS.map(() => "needs-clarification"));
  });

  it("IMP-05@poc FR 6, FR 7: «виключити» of the review group leaves out every row and no question of it", () => {
    const v = lookCard([group("review", "exclude")]);
    expect(v.plan.excluded).toEqual(ROWS);
    expect(v.plan.system!.reading).toBe(0);
    expect(v.states).toEqual(ROWS.map(() => "excluded"));
  });

  it("IMP-05@poc FR 7: a row waiting for its account and accepted by its amount group is not «потребує перегляду»", () => {
    const wide = {
      ...card,
      accountId: null,
      checks: {
        ...card.checks,
        flags: [],
        accounts: { source: "wide", accounts: [{ key: "a0", name: "Рахунок", currency: "EUR" }] },
      },
    } as unknown as FileReview;
    const events = ROWS.map((r) => ({ ...event(r), account: "a0" }));
    expect(lookCard([], events, wide).states).toEqual(ROWS.map(() => "needs-clarification"));
    expect(lookCard([fileReading], events, wide).states).toEqual(ROWS.map(() => "needs-review"));
    const accepted = lookCard([group("clarify", "accept")], events, wide);
    expect(accepted.states).not.toContain("needs-review");
    expect(readiness([wide], [group("clarify", "accept")]).refusals.map((r) => r.code)).toContain(
      "file-accounts",
    );
  });
});
