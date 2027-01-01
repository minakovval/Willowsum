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
  readiness,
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

  it("IMP-05@main-flows FR 12: an amount typed by hand wins over the filled one, which is then no longer marked", () => {
    const rows = read(choose(), typed(3, { amount: "-1", currency: "EUR" }));
    expect([amounts(rows)[1], filledOf(rows[1]!)]).toEqual(["-1 EUR", undefined]);
    expect(amounts(read(choose(5, "UAH"), typed(3, { amount: "-1" })))[1]).toBe("-1 UAH");
  });

  it("IMP-05@main-flows FR 11, FR 12: an amount or a fee typed without a currency is asked for it, never taken in the chosen one", () => {
    for (const fields of [{ amount: "-215" }, { fee: "10" }]) {
      const rows = read(typed(3, fields), choose());
      const { rows: written, issues } = fileRows(rows, plan(), reviewUnderChoice(review, []));
      expect(written.map((r) => r.row)).not.toContain(3);
      expect(issues).toContainEqual(expect.objectContaining({ row: 3, issue: "currency" }));
    }
  });

  it("IMP-05@main-flows FR 11, FR 12: a currency typed by hand never relabels the converted figure", () => {
    const rows = read(choose(), typed(3, { currency: "UAH" }));
    expect([amounts(rows)[1], filledOf(rows[1]!)]).toEqual([null, undefined]);
    expect(amounts(read(choose(), typed(3, { currency: "UAH", amount: "-215" })))[1]).toBe("-215 UAH");
  });

  it("IMP-05@main-flows FR 11: a fee of no known currency is not taken in the chosen one — the row is refused", () => {
    const fee = { amount: "2.00", currency: null };
    const events = [event(3, { currency: null, fee, feeIncluded: false, fillers: [filler("7.00")] })];
    const rows = eventsInAccountCurrency(events, review, [decided(choose())], ANALYSIS);
    const out = fileRows(rows, plan(), reviewUnderChoice(review, []));
    expect([out.rows, out.issues.map((i) => i.issue)]).toEqual([[], ["fee"]]);
  });

  it("IMP-05@main-flows FR 11: a fee whose column names another currency than the filled amount's is refused (#2464)", () => {
    const fee = { amount: "2.00", currency: "EUR" };
    const events = [event(3, { currency: "EUR", fee, feeIncluded: false, fillers: [filler("7.00")] })];
    const under = (header: string) => {
      const columns = [{ header, role: { chosen: { value: "fee" } } }];
      const analysis = { numbers: null, columns } as unknown as StatementAnalysis;
      const rows = eventsInAccountCurrency(events, review, [decided(choose())], analysis);
      const out = fileRows(rows, plan(), reviewUnderChoice(review, []));
      return [filledOf(rows[0]!) !== undefined, out.issues.map((i) => i.issue)];
    };
    expect(under("Fee (UAH)")).toEqual([true, ["fee"]]);
    expect((under("Fee (EUR)")[1] as string[]).includes("fee")).toBe(false);
  });

  it("IMP-05@main-flows FR 11: «перевернути знак» of a card file flips a filled row with the others", () => {
    const flags = [{ code: "card-sign" }];
    const signs = { rows: [{ row: 2 }], unconfirmed: [2] };
    const card = { ...review, checks: { ...review.checks, flags, signs } } as unknown as FileReview;
    const d = choose();
    const facts = factsOf(EVENTS);
    const decision = checkDecision(d, new Map([[FILE, card]]), 0, undefined, new Set(), new Set(), facts);
    const at = { fileId: FILE, decidedBy: "u", decidedAt: new Date(0) };
    const flip: DecisionInput = { kind: "group", fileId: FILE, group: "review", action: "flip-sign" };
    const all: Decided[] = [
      { ...at, slot: slotOf(d), decision },
      { ...at, slot: slotOf(flip), decision: flip },
    ];
    expect(readiness([card], all).files[0]!.flipped).toEqual([2, 3, 4]);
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

describe("IMP-05@main-flows (sec2482): what a filled amount may not do", () => {
  const CARD = ["4111", "1111", "1111", "1111"].join(" ");
  const withHeader = (header: string) => [event(3, { fillers: [filler("-5.00", { header })] })];
  const stored = (header: string) => check(choose(), withHeader(header)) as Decided["decision"];

  it("IMP-05@main-flows FR 10 (sec2482, NFR-01 FR 5): the decision, stored unsealed, keeps a number of the header masked, and still holds after a new reading", () => {
    const decision = stored(`Сума ${CARD}`);
    expect(decision).toMatchObject({ kind: "fill-amount", header: "Сума …1111" });
    const d: Decided = { ...decided(choose()), decision };
    const carry = (header: string) =>
      carryDecisions([d], review, new Map(), FILES, withHeader(header)).carried.length;
    expect([carry(`Сума ${CARD}`), carry("Інше")]).toEqual([1, 0]);
  });

  it("ENG-05@engine AC 15: the header kept masks a number it calls an account; a choice saved before holds", () => {
    const header = "Сума з рахунку 26001234567";
    const decision = stored(header);
    expect(decision).toMatchObject({ header: "Сума з рахунку …4567" });
    // As it was kept before: only `maskNumbers`, which leaves 11 digits.
    const before: Decided = {
      ...decided(choose()),
      decision: { ...decision, header } as Decided["decision"],
    };
    expect(carryDecisions([before], review, new Map(), FILES, withHeader(header)).carried).toHaveLength(1);
  });

  it("IMP-05@main-flows FR 10 (sec2482): a header with characters the database refuses is stored without them", () => {
    expect(stored(`Сума${String.fromCharCode(0)}EUR`)).toMatchObject({ header: "Сума EUR" });
    expect(stored(`Сума ${String.fromCharCode(0xd83d)}`)).toMatchObject({ header: "Сума \uFFFD" });
  });

  it("IMP-05@main-flows FR 11 (sec2482): a zero never fills a row, which stays shown without an amount", () => {
    const zero = [event(3, { fillers: [filler("0.00")] })];
    expect(check(choose(), zero)).toBe("NOT_IN_CHECKS");
    const events = [...zero, event(4, { fillers: [filler("-7.00")] })];
    const rows = eventsInAccountCurrency(events, review, [decided(choose())], ANALYSIS);
    const out = fileRows(rows, plan(), reviewUnderChoice(review, []));
    expect([out.zero, out.issues.map((i) => i.row)]).toEqual([0, [3]]);
  });

  it("IMP-05@main-flows FR 11 (sec2482): a read amount stays also on a row that carries values of other columns", () => {
    const row = event(3, {
      legs: [{ amount: "-600.00", currency: "UAH" }],
      flags: [],
      fillers: [filler("-5.00")],
    });
    expect(amounts(eventsInAccountCurrency([row], review, [decided(choose())], ANALYSIS))).toEqual([
      "-600.00 UAH",
    ]);
  });

  it("IMP-05@main-flows FR 10 (sec2482): a code that is no currency is refused also where no row has a date", () => {
    expect(check(choose(5, "ZZZ"), [event(3, { date: null, fillers: [filler("-5.00")] })])).toBe(
      "FIELD_CURRENCY_INVALID",
    );
  });

  it("IMP-05@main-flows FR 11 (sec2482): a card or account number is never an amount", () => {
    expect(check(choose(), [event(3, { fillers: [filler(CARD.replaceAll(" ", ""))] })])).toBe(
      "NOT_IN_CHECKS",
    );
  });

  it("IMP-05@main-flows FR 11 (sec2482): a fee whose currency nobody read is not taken in the chosen currency", () => {
    const issues = (fee: string) => {
      const row = event(3, {
        currency: null,
        fee: { amount: fee, currency: null },
        feeIncluded: false,
        fillers: [filler("-5.00")],
      });
      const rows = eventsInAccountCurrency([row], review, [decided(choose())], ANALYSIS);
      return fileRows(rows, plan(), reviewUnderChoice(review, [])).issues.map((i) => i.row);
    };
    expect([issues("10.00"), issues("0.00")]).toEqual([[3], []]);
  });

  it("IMP-05@main-flows FR 11 (sec2482): a group's «перевернути знак» made before the choice does not turn the rows it fills", () => {
    const listed = {
      ...review,
      checks: { ...review.checks, signs: { rows: [], unconfirmed: [2] } },
    } as unknown as FileReview;
    const flip = (at: number): Decided => ({
      slot: `group:${FILE}:review`,
      fileId: FILE,
      decision: { kind: "group", fileId: FILE, group: "review", action: "flip-sign" } as Decided["decision"],
      decidedBy: "u",
      decidedAt: new Date(at),
    });
    const at = (group: number) =>
      dispositionsOf(listed, [flip(group), { ...decided(choose()), decidedAt: new Date(5) }]);
    const of = (group: number) =>
      [2, 4].map((row) => [at(group).disposition(row), at(group).answer(row, "review")]);
    expect(of(1)).toEqual([
      ["flip-sign", "flip-sign"],
      [null, null],
    ]);
    expect(of(9)).toEqual([
      ["flip-sign", "flip-sign"],
      ["flip-sign", "flip-sign"],
    ]);
  });

  it("IMP-05@main-flows FR 11 (sec2482): the unconfirmed directions of a file at the row limit take bounded work", () => {
    const rows = Array.from({ length: 100_000 }, (_, i) => i + 2);
    const big = {
      ...review,
      checks: {
        ...review.checks,
        signs: {
          rows: rows.map((row) => ({ row, basis: "chain", confidence: 1, confirmed: true })),
          unconfirmed: [],
        },
      },
    } as unknown as FileReview;
    const d = decided(choose());
    const choice = { ...d, decision: { ...d.decision, unsure: rows } } as Decided;
    const started = performance.now();
    expect(reviewUnderChoice(big, [choice]).checks.signs.unconfirmed).toHaveLength(rows.length);
    expect(performance.now() - started).toBeLessThan(2_000);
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
