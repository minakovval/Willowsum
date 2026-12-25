import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import {
  buildLedger,
  checkBalanceChain,
  columnFacts,
  compareFigures,
  ENGINE_VERSION,
  fileFacts,
  isPassed,
  makeRule,
  NothingToImportError,
  OPERATION_FIELDS,
  operationFactsBuilder,
  ruleAt,
  type Check,
  type ColumnRole,
  type FigureComparison,
  type LedgerRecord,
  type OperationField,
  type RecordLedger,
  type Rule,
  type TableLayout,
} from "../index.ts";

const d = (value: string | number) => new Decimal(value);

// Columns: date, description, amount, balance. Record 0 is the header.
function layout(records: readonly unknown[]): TableLayout {
  const read = <T>(cell: string, shape: RegExp, value: (text: string) => T) => {
    if (cell === "") return { kind: "empty" } as const;
    return shape.test(cell)
      ? ({ kind: "value", value: value(cell) } as const)
      : ({ kind: "unreadable" } as const);
  };
  return {
    headerRecords: new Set([0]),
    firstRecord: 1,
    lastRecord: records.length - 1,
    columns: 4,
    dateColumn: 0,
    amountColumns: [2],
    balanceColumn: 3,
    stateColumn: null,
    descriptionColumns: [1],
    balanceRecords: new Set(),
    totalRecords: new Set(),
    readDate: (cell) => read(cell, /^\d{4}-\d{2}-\d{2}$/, (text) => text),
    readFigure: (cell) => read(cell, /^-?\d+$/, d),
    readState: () => ({ pending: false, open: false }),
  };
}
const ledgerOf = (body: string[][]): RecordLedger => {
  const records = [["Date", "Description", "Amount", "Balance"], ...body];
  return buildLedger(records, layout(records));
};
/** Every record on its own line, the header on line 1. */
const linesOf = (ledger: RecordLedger) => ledger.records.map((_, index) => ({ line: index + 1 }));
const rows = (...figures: [amount: string, balance: string][]) =>
  ledgerOf(figures.map(([amount, balance], day) => [`2026-03-0${day + 1}`, "x", amount, balance]));

const rule = (field: string, value: string | null = "v"): Rule =>
  value === null
    ? makeRule({ field, value, basis: "open", because: "no-proof", alive: ["a"] })
    : makeRule({ field, value, basis: "strong", because: "header-word" });

describe("rules", () => {
  it("ENG-06@engine FR 7: a decision keeps its basis, its rejected variants and the living ones", () => {
    const kept = makeRule({
      field: "role",
      value: "amount",
      basis: "proof",
      because: "balance-chain",
      rejected: [{ value: "balance", because: "chain-breaks" }],
    });
    expect(kept).toMatchObject({ value: "amount", basis: "proof", alive: [] });
    expect(kept.rejected).toEqual([{ value: "balance", because: "chain-breaks" }]);
    expect(Object.isFrozen(kept.rejected)).toBe(true);
    // ENG-06 FR 11: a single unproven candidate stays open.
    expect(rule("role", null)).toMatchObject({ value: null, basis: "open", alive: ["a"] });
  });

  it.each([
    ["an open field with a value", { value: "a", basis: "open", alive: ["b"] }],
    ["an open field without a living variant", { value: null, basis: "open" }],
    ["a decided field without a value", { value: null, basis: "proof" }],
    ["a proof that leaves a variant alive", { value: "a", basis: "proof", alive: ["b"] }],
    ["the chosen value among the rejected", { value: "a", basis: "person", rejected: ["a"] }],
    ["a variant rejected twice", { value: "a", basis: "person", rejected: ["b", "b"] }],
    ["a variant both alive and rejected", { value: null, basis: "open", alive: ["b"], rejected: ["b"] }],
    ["free text instead of a code", { value: "a", basis: "proof", because: "Coffee 12,50" }],
    ["an unknown basis", { value: "a", basis: "guess" }],
  ])("ENG-06@engine FR 7: refuses %s", (_, over) => {
    const { rejected = [], ...rest } = over as { rejected?: string[] };
    const input = { field: "date", because: "no-proof", ...rest };
    const full = { ...input, rejected: rejected.map((value) => ({ value, because: "no-proof" })) };
    expect(() => makeRule(full as never)).toThrow(expect.objectContaining({ code: "RULE_INVALID" }));
  });
});

describe("column facts", () => {
  const role = (value: ColumnRole) =>
    makeRule({ field: "role", value, basis: "strong", because: "header-word" });

  it("ENG-06@engine FR 7: every column has a role or «unused», with the basis and the rejected roles", () => {
    const facts = columnFacts(3, [
      { column: 2, rule: role("unused") },
      { column: 0, rule: role("date") },
      {
        column: 1,
        rule: makeRule<ColumnRole>({
          field: "role",
          value: null,
          basis: "open",
          because: "several-readings",
          alive: ["amount", "balance"],
        }),
      },
    ]);
    expect(facts.map((fact) => fact.value)).toEqual(["date", null, "unused"]);
    expect(facts[1]!.alive).toEqual(["amount", "balance"]);
  });

  it.each([
    ["a missing column", 3, [0, 1]],
    ["a column twice", 2, [0, 0]],
    ["a column outside the table", 2, [0, 2]],
    ["no column", 0, []],
  ])("ENG-06@engine FR 7: refuses %s", (_, columns, given) => {
    const facts = given.map((column) => ({ column, rule: role("unused") }));
    expect(() => columnFacts(columns, facts)).toThrow(
      expect.objectContaining({ code: "COLUMNS_INCOMPLETE" }),
    );
  });

  it("ENG-06@engine FR 7: refuses a rule of another field or an unknown role", () => {
    for (const bad of [rule("date"), rule("role", "cell text")]) {
      expect(() => columnFacts(1, [{ column: 0, rule: bad as Rule<ColumnRole> }])).toThrow(
        expect.objectContaining({ code: "RULE_INVALID" }),
      );
    }
  });
});

describe("operation facts", () => {
  const ledger = ledgerOf([
    ["2026-03-01", "Rent", "-5", ""],
    ["", "second line", "", ""],
    ["2026-03-02", "Shop", "-7", ""],
  ]);
  const everyField = () => {
    const builder = operationFactsBuilder(ledger, linesOf(ledger));
    for (const field of OPERATION_FIELDS) builder.apply(rule(field));
    return builder;
  };

  it("ENG-07@engine FR 6: each operation keeps its record and its file line, which it cannot lack", () => {
    const facts = everyField().build();
    expect([...facts.records]).toEqual([1, 3]);
    expect([...facts.lines]).toEqual([2, 4]);
    expect(() => operationFactsBuilder(ledger, [])).toThrow(
      expect.objectContaining({ code: "LINE_MISSING", at: 1 }),
    );
  });

  it("ENG-06@engine FR 7: a field has one shared rule, and a record may have its own", () => {
    const builder = everyField();
    const answer = makeRule({ field: "currency", value: "CHF", basis: "person", because: "person-answer" });
    builder.apply(answer, [3]);
    // An equal rule is kept once.
    builder.apply(rule("date"), [1]);
    const facts = builder.build();
    expect(ruleAt(facts, 0, "currency")).toMatchObject({ value: "v", basis: "strong" });
    expect(ruleAt(facts, 1, "currency")).toEqual(answer);
    expect(facts.rules).toHaveLength(OPERATION_FIELDS.length + 1);
    expect(() => ruleAt(facts, 2, "date")).toThrow(expect.objectContaining({ code: "NO_SUCH_OPERATION" }));
  });

  it("ENG-06@engine FR 7: refuses to finish while an operation lacks a rule for a field", () => {
    const builder = operationFactsBuilder(ledger, linesOf(ledger));
    for (const field of OPERATION_FIELDS) builder.apply(rule(field, null), [1]);
    expect(() => builder.build()).toThrow(expect.objectContaining({ code: "FIELD_WITHOUT_RULE", at: 3 }));
  });

  it("ENG-06@engine FR 7: a rule goes only to an operation and only to a known field", () => {
    const builder = everyField();
    for (const record of [0, 2, 99]) {
      expect(() => builder.apply(rule("date"), [record])).toThrow(
        expect.objectContaining({ code: "NOT_AN_OPERATION", at: record }),
      );
    }
    expect(() => builder.apply(rule("role"))).toThrow(expect.objectContaining({ code: "RULE_INVALID" }));
  });

  it("ENG-06@engine FR 7: thousands of random ledgers lose no operation and leave no field without a rule", () => {
    let seed = 20261225;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    let built = 0;
    for (let run = 0; run < 3000; run++) {
      const body = Array.from({ length: 1 + random(12) }, () => [
        random(4) === 0 ? "" : "2026-03-01",
        random(4) === 0 ? "" : "x",
        random(4) === 0 ? "" : `${random(50) - 25}`,
        "",
      ]);
      let ledger: RecordLedger;
      try {
        ledger = ledgerOf(body);
      } catch (error) {
        if (error instanceof NothingToImportError) continue;
        throw error;
      }
      built += 1;
      const operations = ledger.records.filter((record) => record.class === "operation");
      const builder = operationFactsBuilder(ledger, linesOf(ledger));
      const skipped = random(2) === 0 ? OPERATION_FIELDS[random(OPERATION_FIELDS.length)]! : null;
      for (const field of OPERATION_FIELDS) if (field !== skipped) builder.apply(rule(field));
      if (skipped !== null) {
        if (operations.length > 0) {
          expect(() => builder.build()).toThrow(expect.objectContaining({ code: "FIELD_WITHOUT_RULE" }));
        }
        builder.apply(rule(skipped, null));
      }
      const facts = builder.build();
      expect([...facts.records]).toEqual(operations.map((record) => record.index));
      for (const field of OPERATION_FIELDS) {
        operations.forEach((_, k) => expect(ruleAt(facts, k, field).field).toBe(field));
      }
    }
    expect(built).toBeGreaterThan(2000);
  }, 60_000);

  it("ENG-06@engine FR 7: 100 000 operations with their own rules on every tenth stay compact", () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const retained = () => {
      gc();
      const { heapUsed, arrayBuffers } = process.memoryUsage();
      return heapUsed + arrayBuffers;
    };
    const count = 100_000;
    const records = Array.from({ length: count }, (_, index): LedgerRecord => ({
      index,
      class: "operation",
      reason: "date-and-amount",
      marks: [],
      date: "2026-03-01",
      continuationOf: null,
      amount: null,
      balance: null,
    }));
    const split = records.map((_, index) => ({ line: index + 1 }));
    const before = retained();
    const builder = operationFactsBuilder({ records }, split);
    for (const field of OPERATION_FIELDS) builder.apply(rule(field));
    for (let index = 0; index < count; index += 10) {
      // The worst case: no two overrides are the same rule.
      builder.apply(rule("currency", `v${index}`), [index]);
    }
    const facts = builder.build();
    const mib = (retained() - before) / 2 ** 20;
    console.info(`facts of ${count} operations: ${mib.toFixed(1)} MiB retained (builder included)`);

    const arrays = [facts.records, facts.lines, ...OPERATION_FIELDS.map((field) => facts.ruleOf[field])];
    const bytes = arrays.reduce((sum, array) => sum + array.byteLength, 0);
    expect(bytes).toBe(count * 4 * (2 + OPERATION_FIELDS.length));
    expect(facts.rules).toHaveLength(OPERATION_FIELDS.length + count / 10);
    expect(ruleAt(facts, 10, "currency").value).toBe("v10");
    expect(ruleAt(facts, 11, "currency").value).toBe("v");
  }, 60_000);
});

describe("checks", () => {
  const scope = { account: null, currency: "EUR" };
  // Record 1 is a balance line, records 2 and 3 are operations with their printed balances.
  const ledger = ledgerOf([
    ["", "Opening balance", "", "100"],
    ["2026-03-01", "Rent", "-30", "70"],
    ["2026-03-02", "Shop", "-20", "50"],
  ]);
  const compare = (over: Partial<FigureComparison> = {}) =>
    compareFigures(ledger, {
      ...scope,
      kind: "closing-balance",
      computed: d("50.00"),
      reference: { origin: "printed", record: 3, value: d("50") },
      ...over,
    });

  it("ENG-07@engine FR 1: a check is passed, failed with its difference, or impossible with its reason", () => {
    expect(compare()).toMatchObject({ state: "passed", because: "equal", difference: null, records: [] });
    const failed = compare({ computed: d("300"), records: [3] });
    expect(failed).toMatchObject({ state: "failed", because: "differs", records: [3] });
    expect(failed.difference!.toString()).toBe("-250");
    const missing = compare({ reference: { unavailable: "periods-overlap" } });
    expect(missing).toMatchObject({ state: "impossible", because: "periods-overlap", difference: null });
    expect(compare({ computed: null })).toMatchObject({ state: "impossible", because: "rows-unread" });
    expect([compare(), failed, missing].map(isPassed)).toEqual([true, false, false]);
  });

  it("ENG-07@engine FR 3: a printed line, the previous statement and the person are references", () => {
    expect(ledger.records[1]!.class).toBe("balance");
    for (const reference of [
      { origin: "printed", record: 1, value: d("50") },
      { origin: "previous-statement", value: d("50") },
      { origin: "person", value: d("50") },
    ] as const) {
      expect(compare({ kind: "opening-balance", reference })).toMatchObject({ state: "passed", reference });
    }
  });

  it("ENG-07@engine FR 3: no computed figure can make a check pass", () => {
    const sum = d("-50");
    const refused: Partial<FigureComparison>[] = [
      // Another origin, and an operation's own amount claimed as printed.
      { computed: sum, reference: { origin: "computed", value: sum } as never },
      { computed: d("-30"), reference: { origin: "printed", record: 2, value: d("-30") } },
      // A balance of a row is no turnover, a header prints nothing, and there is no record 9.
      { kind: "turnover-out", reference: { origin: "printed", record: 3, value: d("50") } },
      { reference: { origin: "printed", record: 0, value: d("50") } },
      { reference: { origin: "printed", record: 9, value: d("50") } },
    ];
    for (const over of refused) {
      expect(() => compare(over)).toThrow(expect.objectContaining({ code: "REFERENCE_NOT_PRINTED" }));
    }
    // A state passed in is ignored; a check written by hand does not type-check.
    expect(compare({ computed: d("1"), state: "passed" } as never).state).toBe("failed");
    // @ts-expect-error only the engine's constructors make a Check
    const forged: Check = { ...scope, kind: "closing-balance", state: "passed", records: [] };
    expect(forged.state).toBe("passed");
  });

  const chain = (ledger: RecordLedger, records = [1, 2, 3, 4]) =>
    checkBalanceChain(ledger, { ...scope, records });

  it("ENG-07@engine FR 1: a balance chain passes, carrying the amounts over rows without a balance", () => {
    const whole = rows(["-1", "99"], ["-2", ""], ["-3", "94"], ["10", "104"]);
    expect(chain(whole)).toMatchObject({ state: "passed", records: [], reference: null });
  });

  it("ENG-07@engine FR 1: a broken chain names the records where it breaks", () => {
    const broken = chain(rows(["-1", "99"], ["-2", "97"], ["-3", "90"], ["1", "92"]));
    expect(broken).toMatchObject({ state: "failed", records: [3, 4] });
    expect(broken.difference!.toString()).toBe("-4");
  });

  it("ENG-07@engine FR 1: a chain without a link is impossible, and takes each operation once", () => {
    const one = chain(rows(["-1", "99"], ["-2", ""]), [1, 2]);
    expect(one).toMatchObject({ state: "impossible", because: "no-printed-figure" });
    expect(isPassed(one)).toBe(false);
    // Twice the same record, a balance line, no record.
    for (const records of [[2, 2], [1], [9]]) {
      expect(() => chain(ledger, records)).toThrow(expect.objectContaining({ code: "CHAIN_RECORD_INVALID" }));
    }
  });

  it("ENG-07@engine FR 6: the reading has the engine version and every check, the impossible ones too", () => {
    const checks = [compare(), compare({ reference: { unavailable: "no-printed-figure" } })];
    const builder = operationFactsBuilder(ledger, linesOf(ledger));
    for (const field of OPERATION_FIELDS) builder.apply(rule(field satisfies OperationField));
    const facts = fileFacts({ tables: [], operations: builder.build(), checks });
    expect(facts.engineVersion).toBe(ENGINE_VERSION);
    expect(ENGINE_VERSION.length).toBeGreaterThan(0);
    expect(ENGINE_VERSION.length).toBeLessThanOrEqual(16);
    // The old reader's versions are plain integers.
    expect(ENGINE_VERSION).not.toMatch(/^\d+$/);
    expect(facts.checks.map((check) => check.state)).toEqual(["passed", "impossible"]);
    // Plain data: it can leave the parse worker.
    expect(structuredClone(facts.operations)).toEqual(facts.operations);
  });
});
