import { describe, expect, it } from "vitest";
import type { StatementAnalysis, StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { eventsInAccountCurrency, reviewUnderChoice } from "./account-currency.ts";
import { fileRows } from "./apply.ts";
import { filledOf } from "./fill-amount.ts";
import { carryDecisions } from "./reparse.ts";
import {
  checkDecision,
  DecisionRefused,
  dispositionsOf,
  slotOf,
  type Decided,
  type DecisionInput,
  type FilePlan,
  type FileReview,
} from "./review.ts";
import { rowFacts, type RowFields } from "./typed-fields.ts";

/**
 * IMP-05@main-flows FR 10–12: an empty amount filled from a column by the person's choice (`fill-amount`) — the check of
 * the decision, the one reading every reader takes and the carry to a new reading. Synthetic data only.
 */
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const FILE = id(1);
const ANALYSIS = { numbers: null } as unknown as StatementAnalysis;

const filler = (amount: string, over: object = {}) => ({ column: 5, header: "SUM in EUR", amount, ...over });

const event = (row: number, over: Partial<StatementEvent> = {}): StatementEvent => ({
  row,
  date: "2026-03-10",
  valueDate: null,
  currency: "UAH",
  legs: [],
  fee: null,
  balance: null,
  original: null,
  rate: null,
  description: `Синтетичний рядок ${row}`,
  counterparty: null,
  reference: null,
  currencyMark: null,
  flags: ["amount-unreadable"],
  ...over,
});

const EVENTS: readonly StatementEvent[] = [
  event(2, { legs: [{ amount: "-600.00", currency: "UAH" }], flags: [] }),
  event(3, { fillers: [filler("-5.00")] }),
  event(4, { fillers: [filler("-7.00", { unsure: true })] }),
  event(5),
  event(6, { fillers: [filler("-9.00", { printed: ["USD"] })] }),
];

const review = {
  batchFileId: FILE,
  batchId: id(9),
  accountId: "00000000-0000-4000-8000-0000000000a1",
  accountCurrency: "UAH",
  suggestedAccountId: null,
  checks: {
    currency: "UAH",
    controls: [],
    flags: [],
    clarifications: [],
    bounds: { start: null, end: null, opening: null, closing: null, currency: null },
    account: { status: "match", reasons: [] },
    signs: { rows: [], unconfirmed: [] },
  } as unknown as StatementChecks,
} as unknown as FileReview;
const FILES = new Map([[FILE, review]]);
const factsOf = (events: readonly StatementEvent[]) =>
  new Map([[FILE, new Map(events.map((e) => [e.row, rowFacts(e)]))]]);

const choose = (column: number | null = 5, currency: string | null = "EUR"): DecisionInput => ({
  kind: "fill-amount",
  fileId: FILE,
  column,
  currency,
});

function check(d: DecisionInput, events = EVENTS) {
  try {
    return checkDecision(d, FILES, 0, undefined, new Set(), new Set(), factsOf(events));
  } catch (error) {
    if (error instanceof DecisionRefused) return error.issue;
    throw error;
  }
}

const decided = (d: DecisionInput): Decided => {
  const decision = check(d);
  if (typeof decision === "string") throw new Error(decision);
  return { slot: slotOf(d), fileId: FILE, decision, decidedBy: "u", decidedAt: new Date(0) };
};
const read = (...decisions: DecisionInput[]) =>
  eventsInAccountCurrency(EVENTS, review, decisions.map(decided), ANALYSIS);
const amounts = (events: readonly StatementEvent[]) =>
  events.map((e) => (e.legs[0] ? `${e.legs[0].amount} ${e.legs[0].currency}` : null));
const typed = (row: number, fields: RowFields): DecisionInput => ({
  kind: "row-fields",
  fileId: FILE,
  row,
  fields,
});

describe("IMP-05@main-flows FR 10: the decision `fill-amount`", () => {
  it("IMP-05@main-flows FR 10: a column that is not offered and a currency that is no currency are refused", () => {
    expect(check(choose(4))).toBe("NOT_IN_CHECKS");
    expect(check(choose(5, "ZZZ"))).toBe("FIELD_CURRENCY_INVALID");
    expect(check(choose(5, null))).toBe("FIELD_CURRENCY_INVALID");
  });

  it("IMP-05@main-flows FR 10: nothing is filled without the choice, and it can be taken back", () => {
    expect(amounts(read())).toEqual(["-600.00 UAH", null, null, null, null]);
    expect(amounts(read(choose(null, null)))).toEqual(amounts(read()));
  });
});

describe("IMP-05@main-flows FR 11: which rows are filled, in which currency and with which sign", () => {
  it("IMP-05@main-flows FR 11, AC10, AC11: only empty amounts, in the chosen currency; a read one is never replaced", () => {
    const rows = read(choose());
    expect(amounts(rows)).toEqual(["-600.00 UAH", "-5.00 EUR", "-7.00 EUR", null, null]);
    expect(rows.map((e) => filledOf(e) !== undefined)).toEqual([false, true, true, false, false]);
    expect(rows[1]).toMatchObject({ currency: "EUR", flags: [], balance: null });
    const written = fileRows(rows, plan(), reviewUnderChoice(review, []));
    expect(written.issues.map((i) => i.row)).toEqual([5, 6]);
  });

  it("IMP-05@main-flows FR 11: the chosen currency equal to the account's writes the row in it", () => {
    expect(amounts(read(choose(5, "UAH")))[1]).toBe("-5.00 UAH");
  });

  it("IMP-05@main-flows FR 11: an unprinted direction is unconfirmed and can be flipped", () => {
    const under = reviewUnderChoice(review, [decided(choose())]);
    expect(under.checks.signs.unconfirmed).toEqual([4]);
    expect(reviewUnderChoice(under, [decided(choose())])).toBe(under);
    const flip: Decided = {
      slot: `row:${FILE}:4`,
      fileId: FILE,
      decision: { kind: "row", fileId: FILE, row: 4, action: "flip-sign" },
      decidedBy: "u",
      decidedAt: new Date(0),
    };
    expect(dispositionsOf(review, [decided(choose()), flip]).own(4)).toBe("flip-sign");
  });

  it("IMP-05@main-flows FR 12: a field typed by hand wins over the filled amount, which is then no longer marked", () => {
    const rows = read(choose(), typed(3, { amount: "-1" }));
    expect([amounts(rows)[1], filledOf(rows[1]!)]).toEqual(["-1 EUR", undefined]);
  });
});

describe("IMP-05@main-flows FR 12: the choice after a new reading", () => {
  const carry = (events: readonly StatementEvent[]) =>
    carryDecisions([decided(choose())], review, new Map(), FILES, events);

  it("IMP-05@main-flows FR 12: kept while the column with its header is there", () => {
    expect(carry(EVENTS).carried.map((d) => d.decision)).toEqual([decided(choose()).decision]);
    expect(carry(EVENTS).lost).toEqual([]);
  });

  it("IMP-05@main-flows FR 12: lost, and named, when the column is another one or gone", () => {
    for (const events of [[event(3, { fillers: [filler("-5.00", { header: "Інше" })] })], [event(3)]])
      expect(carry(events).lost).toEqual([{ kind: "fill-amount", count: 1, accounts: [] }]);
  });
});

function plan(): FilePlan {
  return {
    fileId: FILE,
    balance: null,
    excluded: [],
    flipped: [],
    forced: [],
    readings: [],
    dateOrder: null,
    system: { reading: 0, "date-order": 0, sign: 0, flag: 0 },
    openFlags: [],
  };
}
