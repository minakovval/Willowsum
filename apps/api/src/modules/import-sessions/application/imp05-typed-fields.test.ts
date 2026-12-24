import { describe, expect, it } from "vitest";
import { Money } from "@willowsum/domain-kernel";
import {
  planBatch,
  planWindow,
  type IncomingRow,
  type KnownTransaction,
} from "../../duplicate-matching/index.ts";
import type { StatementAnalysis, StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { eventsInAccountCurrency } from "./account-currency.ts";
import { fileRows, importedRowInput, type ApplyRow } from "./apply.ts";
import { decide } from "./decisions.ts";
import { carryDecisions } from "./reparse.ts";
import { reviewRows, typedViews } from "./review-rows.ts";
import {
  checkDecision,
  DecisionRefused,
  readiness,
  slotOf,
  type Decided,
  type DecisionInput,
  type FilePlan,
  type FileReview,
} from "./review.ts";
import type { RowFields } from "./typed-fields.ts";

/**
 * IMP-05@main-flows FR 7–9: the fields of a row typed by hand before the write — the pure path every reader takes
 * (`eventsInAccountCurrency`), the decision's check, the apply's rows and the duplicate plan. Synthetic data only.
 */
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const FILE = id(1);
const OTHER = id(2);
const BATCH = id(9);
const ACCOUNT = "00000000-0000-4000-8000-0000000000a1";
// A synthetic IBAN built so no real-looking literal sits in the source.
const IBAN = ["UA", "00", "111111", "0000000", "222222", "334821"].join("");
const ANALYSIS = { numbers: null } as unknown as StatementAnalysis;

const event = (row: number, over: Partial<StatementEvent> = {}): StatementEvent => ({
  row,
  date: "2026-03-10",
  valueDate: null,
  currency: "EUR",
  legs: [{ amount: "-10.00", currency: "EUR" }],
  fee: null,
  balance: null,
  original: null,
  rate: null,
  description: `Синтетичний рядок ${row}`,
  counterparty: null,
  reference: null,
  currencyMark: null,
  flags: [],
  ...over,
});

const review = (n = 1, checks: object = {}): FileReview =>
  ({
    batchFileId: id(n),
    batchId: BATCH,
    accountId: ACCOUNT,
    accountCurrency: "EUR",
    suggestedAccountId: null,
    checks: {
      currency: null,
      controls: [],
      flags: [],
      clarifications: [],
      bounds: { start: null, end: null, opening: null, closing: null, currency: null },
      account: { status: "match", reasons: [] },
      signs: { rows: [], unconfirmed: [] },
      ...checks,
    } as unknown as StatementChecks,
  }) as unknown as FileReview;

const PLAN: FilePlan = {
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

const decided = (decision: DecisionInput): Decided =>
  ({
    slot: slotOf(decision),
    fileId: decision.fileId,
    decision,
    decidedBy: "u",
    decidedAt: new Date("2026-03-20T10:00:00Z"),
  }) as Decided;

const typed = (row: number, fields: RowFields | null, fileId = FILE): DecisionInput => ({
  kind: "row-fields",
  fileId,
  row,
  fields,
});

const read = (events: readonly StatementEvent[], ...decisions: DecisionInput[]) =>
  eventsInAccountCurrency(events, review(), decisions.map(decided), ANALYSIS);

const written = (
  events: readonly StatementEvent[],
  fields: RowFields,
  plan: Partial<FilePlan> = {},
  row = 2,
) => fileRows(read(events, typed(row, fields)), { ...PLAN, ...plan }, review());

const issueOf = (i: { issue: string; detail?: string }) => [i.issue, i.detail ?? null];
const amountOf = (r: ApplyRow | IncomingRow) => r.amount.toDecimalString();

function check(d: DecisionInput, rows = new Map([[2, { date: "2026-03-10", currency: "EUR" }]])) {
  try {
    return checkDecision(
      d,
      new Map([[FILE, review()]]),
      0,
      undefined,
      new Set(),
      new Set(),
      new Map([[FILE, rows]]),
    );
  } catch (error) {
    if (error instanceof DecisionRefused) return error.issue;
    throw error;
  }
}

describe("IMP-05@main-flows FR 7: the decision `row-fields`", () => {
  it("IMP-05@main-flows FR 7: each field alone is written in place of the read one, and the read row is kept", () => {
    const events = [event(2)];
    const cases: [RowFields, (r: ApplyRow) => unknown, unknown][] = [
      [{ date: "2026-03-01" }, (r) => r.date, "2026-03-01"],
      [{ amount: "-12.5" }, amountOf, "-12.5"],
      [{ currency: "USD" }, (r) => r.amount.currency, "USD"],
      [{ description: "Вписаний опис" }, (r) => r.description, "Вписаний опис"],
      [{ counterparty: "ТОВ «Вигадка»" }, (r) => r.counterparty, "ТОВ «Вигадка»"],
      [{ fee: "1.00" }, (r) => r.fee?.toDecimalString(), "1"],
    ];
    for (const [fields, pick, value] of cases) {
      const plan = review();
      const out = fileRows(
        read(events, typed(2, fields)),
        PLAN,
        // A typed USD goes to an account that takes it: no account currency is assumed here.
        "currency" in fields ? { ...plan, accountCurrency: null } : plan,
      );
      expect(out.issues).toEqual([]);
      expect(pick(out.rows[0]!)).toEqual(value);
    }
    expect(events[0]).toEqual(event(2));
    expect(typedViews(read(events, typed(2, { amount: "-12.5" })), PLAN, "EUR")).toEqual([
      { row: 2, fields: [{ field: "amount", value: "-12.5", original: "-10" }] },
    ]);
  });

  it("IMP-05@main-flows FR 7, AC9: a wrong value, a row the file has not and an unknown file are refused", () => {
    const refused: [RowFields, string][] = [
      [{}, "FIELD_INVALID"],
      [{ date: "2026-02-30" }, "FIELD_INVALID"],
      [{ date: "01.03.2026" }, "FIELD_INVALID"],
      [{ amount: "0.00" }, "FIELD_INVALID"],
      [{ amount: "1e5" }, "FIELD_INVALID"],
      [{ amount: "12,50" }, "FIELD_INVALID"],
      [{ amount: "100000000000000000000" + "0" }, "FIELD_INVALID"],
      [{ amount: "1.005" }, "READING_TOO_PRECISE"],
      [{ fee: "-1" }, "FIELD_INVALID"],
      [{ currency: "ZZZ" }, "FIELD_CURRENCY_INVALID"],
      [{ currency: "HRK" }, "FIELD_CURRENCY_INVALID"],
      [{ description: "  " }, "FIELD_INVALID"],
      [{ description: "а\u202eб" }, "FIELD_INVALID"],
      [{ description: "а".repeat(1001) }, "FIELD_INVALID"],
      [{ counterparty: "а\nб" }, "FIELD_INVALID"],
      [{ counterparty: "а".repeat(201) }, "FIELD_INVALID"],
    ];
    for (const [fields, issue] of refused) expect([fields, check(typed(2, fields))]).toEqual([fields, issue]);
    expect(check(typed(3, { date: "2026-03-01" }))).toBe("NOT_IN_CHECKS");
    expect(check(typed(3, null))).toBe("NOT_IN_CHECKS");
    expect(check(typed(2, { date: "2026-03-01" }, OTHER))).toBe("UNKNOWN_FILE");
  });

  it("IMP-05@main-flows FR 7: a text is stored trimmed with an IBAN and a card number masked", () => {
    const stored = check(
      typed(2, { description: `  Переказ ${IBAN}  `, counterparty: "4111 1111 1111 1111" }),
    );
    expect(JSON.stringify(stored)).not.toContain(IBAN);
    expect(JSON.stringify(stored)).not.toContain("4111 1111 1111 1111");
    expect(JSON.stringify(stored)).toContain("4821");
  });

  it("IMP-05@main-flows FR 7, AC8: sent again it replaces the fields; without fields the read values come back", async () => {
    const slots = new Map<string, Decided>();
    const tx = {
      lockBatch: async () => ({ id: BATCH, state: "parsed" }),
      files: async () => [{ id: FILE, fileId: "f", position: 1 }],
      failedParses: async () => [],
      reviews: async () => [review()],
      decisions: async () => [...slots.values()],
      upsertDecision: async (_: string, d: Decided) => void slots.set(d.slot, d),
      updateBatch: async () => undefined,
      enqueueHandOff: async () => undefined,
    };
    const deps = { now: () => new Date(0), newId: () => id(7) } as never;
    const rows = new Map([[FILE, new Map([[2, { date: "2026-03-10", currency: "EUR" }]])]]);
    const send = (fields: RowFields | null) =>
      decide(deps, tx as never, id(8), BATCH, [typed(2, fields)], undefined, undefined, undefined, rows);
    const now = () => read([event(2)], ...[...slots.values()].map((d) => d.decision as DecisionInput))[0]!;

    await send({ description: "Перший", date: "2026-03-01" });
    await send({ description: "Другий" });
    expect(slots.size).toBe(1);
    expect([now().description, now().date]).toEqual(["Другий", "2026-03-10"]);
    await send(null);
    expect(now()).toEqual(event(2));
  });
});

describe("IMP-05@main-flows FR 8: what a typed field settles", () => {
  it("IMP-05@main-flows FR 8, AC5: of two problems only the typed one is solved", () => {
    const events = [event(2, { legs: [], currency: null, currencyAbsent: true })];
    expect(fileRows(events, PLAN, review()).issues.map(issueOf)).toEqual([["unreadable", "no-amount"]]);
    expect(written(events, { amount: "-5" }).issues.map(issueOf)).toEqual([["currency", null]]);
    expect(written(events, { currency: "EUR" }).issues.map(issueOf)).toEqual([["unreadable", "no-amount"]]);
    const both = written(events, { amount: "-5", currency: "EUR" });
    expect([both.issues, both.rows.map(amountOf)]).toEqual([[], ["-5"]]);
  });

  it("IMP-05@main-flows FR 8: a typed date clears only «no date», a typed fee only the fee's refusal", () => {
    expect(written([event(2, { date: null })], { date: "2026-03-01" }).issues).toEqual([]);
    const fee = [event(2, { flags: ["fee-unreadable"] })];
    expect(written(fee, { amount: "-5" }).issues.map(issueOf)).toEqual([["fee", null]]);
    expect(written(fee, { fee: "0" }).issues).toEqual([]);
    const basis = [event(2, { flags: ["fee-basis-unknown"], fee: { amount: "1", currency: "EUR" } })];
    expect(written(basis, { fee: "1" }).issues).toEqual([]);
  });

  it("IMP-05@main-flows FR 8, AC6: a typed amount moves as typed — no fee taken off, no flip, no reading", () => {
    const apart = [event(2, { fee: { amount: "1.00", currency: "EUR" }, feeIncluded: false })];
    const plan = { flipped: [2], readings: [{ row: 2, value: "1234" }] };
    const out = written(apart, { amount: "-12.50" }, plan);
    expect(out.rows.map((r) => [amountOf(r), r.fee?.toDecimalString()])).toEqual([["-12.5", "1"]]);
  });

  it("IMP-05@main-flows FR 8: a typed fee is taken off only when the file states fees apart; one that takes it all is refused", () => {
    const apart = [event(2, { fee: { amount: "1.00", currency: "EUR" }, feeIncluded: false })];
    expect(written(apart, { fee: "2" }).rows.map(amountOf)).toEqual(["-12"]);
    const inside = [event(2, { fee: { amount: "1.00", currency: "EUR" }, feeIncluded: true })];
    expect(written(inside, { fee: "2" }).rows.map(amountOf)).toEqual(["-10"]);
    const all = written(
      [
        event(2, {
          legs: [{ amount: "10", currency: "EUR" }],
          feeIncluded: false,
          fee: { amount: "1", currency: "EUR" },
        }),
      ],
      {
        fee: "10",
      },
    );
    expect([all.rows, all.zero, all.issues.map(issueOf)]).toEqual([[], 0, [["fee", null]]]);
  });

  it("IMP-05@main-flows FR 8: a file that states fees apart takes a typed fee off a row whose own fee was empty or unreadable", () => {
    const own = { fee: { amount: "2.00", currency: "EUR" } };
    const rows = [event(3), event(4, { flags: ["fee-unreadable"] })];
    for (const [feeIncluded, amounts] of [
      [false, ["-12", "-11", "-11"]],
      [true, ["-10", "-10", "-10"]],
    ] as const) {
      const events = read(
        [event(2, { ...own, feeIncluded }), ...rows],
        typed(3, { fee: "1" }),
        typed(4, { fee: "1" }),
      );
      const out = fileRows(events, PLAN, review());
      expect([out.issues, out.rows.map(amountOf)]).toEqual([[], amounts]);
      // The bank's own movement stays the key of a repeated import.
      expect(out.rows.slice(1).map((r) => r.asRead?.amount.toDecimalString())).toEqual(["-10", "-10"]);
    }
  });

  it("IMP-05@main-flows FR 8: a row of a zero amount with another field typed is still counted as zero, not refused for its fee", () => {
    const zero = [event(2, { legs: [{ amount: "0.00", currency: "EUR" }] })];
    for (const fields of [{ description: "Інше" }, { date: "2026-03-01" }, { counterparty: "Вигадка" }]) {
      const out = written(zero, fields);
      expect([out.rows, out.zero, out.issues]).toEqual([[], 1, []]);
    }
  });

  it("IMP-05@main-flows FR 8: a typed amount answers the row's reading and sign; other rows stay questions", () => {
    const checks = {
      signs: {
        rows: [2, 3].map((row) => ({ row, basis: "majority", confidence: 0.5, confirmed: false })),
        unconfirmed: [2, 3],
      },
      clarifications: [2, 3].map((row) => ({
        kind: "amount",
        row,
        cell: "1.234",
        readings: [{ decimal: ",", value: "1234" }],
      })),
    };
    const file = review(1, checks);
    const decisions = [decided(typed(2, { amount: "-7" }))];
    const plan = readiness([file], decisions).files[0]!;
    expect([plan.system!.reading, plan.system!.sign]).toEqual([1, 1]);
    const events = eventsInAccountCurrency([event(2), event(3)], file, decisions, ANALYSIS);
    const rows = reviewRows(events, ANALYSIS, file, decisions, plan);
    expect(rows.map((r) => [r.state, r.signUnconfirmed, r.changed, r.typed !== undefined])).toEqual([
      ["ok", false, true, true],
      ["needs-clarification", true, false, false],
    ]);
  });

  it("IMP-05@main-flows FR 8: each account of one file and a file put into another keep their own rows' fields", () => {
    const events = [event(2, { account: "a0" }), event(3, { account: "a1" })];
    const typedEvents = read(events, typed(3, { amount: "-3" }), typed(2, { amount: "-99" }, OTHER));
    for (const [key, amount] of [
      ["a0", "-10"],
      ["a1", "-3"],
    ] as const) {
      const part = { ...PLAN, accounts: [{ key, accountId: ACCOUNT }] };
      expect(fileRows(typedEvents, part, review()).rows.map(amountOf)).toEqual([amount]);
    }
    const into = {
      kind: "file-account",
      fileId: OTHER,
      account: "own",
      action: "merge",
      intoFile: FILE,
    } as DecisionInput;
    const joined = eventsInAccountCurrency(
      [event(2)],
      { ...review(2), accountId: null },
      [decided(into), decided(typed(2, { amount: "-4" }, OTHER)), decided(typed(2, { amount: "-99" }))],
      ANALYSIS,
    );
    expect(joined[0]!.legs[0]!.amount).toBe("-4");
  });
});

describe("IMP-05@main-flows FR 9: what was typed stays apart from what was read", () => {
  const events = [event(2)];
  const rows = (fields: RowFields) => written(events, fields).rows;
  const fields: RowFields = { date: "2026-03-01", amount: "-12.50", description: "Вписаний опис" };
  const stored: KnownTransaction = {
    transactionId: "t-1",
    accountId: ACCOUNT,
    // What the transaction holds: the bank's side (`bank_date`, `bank_amount`, `bank_description`).
    amount: Money.of("-12.50", "EUR"),
    bankAmount: Money.of("-10", "EUR"),
    date: "2026-03-10",
    description: "Синтетичний рядок 2",
    balanceAfter: null,
    status: "posted",
    source: "imported",
    importBatchId: "before",
    hidden: false,
    transfer: false,
    matched: false,
  };
  const plan = (incoming: readonly IncomingRow[]) =>
    planBatch({
      batchId: "now",
      accountId: ACCOUNT,
      rows: incoming,
      sameFileAppliedIn: null,
      existing: [stored],
    }).map((o) => o.kind);

  it("IMP-05@main-flows FR 9, AC7: the written row carries the read date, amount and text and the fields changed", () => {
    const input = importedRowInput(FILE, ACCOUNT, rows(fields)[0]!);
    expect(input).toMatchObject({
      date: "2026-03-01",
      description: "Вписаний опис",
      typedFields: ["date", "amount", "description"],
      asRead: { date: "2026-03-10", description: "Синтетичний рядок 2" },
    });
    expect(input.asRead!.amount.toDecimalString()).toBe("-10");
  });

  it("IMP-05@main-flows FR 9, AC7: the same statement again finds the transaction, typed again or not", () => {
    expect(plan(rows(fields))).toEqual(["duplicate"]);
    expect(plan(fileRows(events, PLAN, review()).rows)).toEqual(["duplicate"]);
  });

  it("IMP-05@main-flows FR 9: a row typed with a far date still looks for its transaction at the file's date", () => {
    expect(planWindow(rows({ date: "2025-01-01" }))!.to >= "2026-03-10").toBe(true);
  });

  it("IMP-05@main-flows FR 9: a new reading carries the fields by the row's identity; a row that is gone is counted lost", () => {
    const decisions = [decided(typed(2, { amount: "-12.50" })), decided(typed(3, null))];
    const files = new Map([[FILE, review()]]);
    const kept = carryDecisions(decisions, review(), new Map([[2, 5]]), files);
    expect(kept.carried.map((d) => [d.slot, d.decision])).toEqual([
      [`row-fields:${FILE}:5`, typed(5, { amount: "-12.5" })],
    ]);
    expect(kept.lost).toEqual([]);
    const gone = carryDecisions(decisions, review(), new Map(), files);
    expect([gone.carried, gone.lost.map((l) => [l.kind, l.count])]).toEqual([[], [["row-fields", 1]]]);
  });
});

describe("IMP-05@main-flows FR 7–9: security review of #2455", () => {
  const apart = event(3, { fee: { amount: "1.00", currency: "EUR" }, feeIncluded: false });

  it("IMP-05@main-flows FR 8: in a file with fees apart a fee typed on a row whose own fee did not read is taken off", () => {
    for (const row of [event(2, { flags: ["fee-unreadable"] }), event(2)]) {
      const out = fileRows(read([row, apart], typed(2, { fee: "2" })), PLAN, review());
      expect(out.issues).toEqual([]);
      expect(out.rows.map((r) => [r.row, amountOf(r), r.fee?.toDecimalString()])).toEqual([
        [2, "-12", "2"],
        [3, "-11", "1"],
      ]);
      expect(out.rows[0]!.asRead!.amount.toDecimalString()).toBe("-10");
    }
  });

  it("IMP-05@main-flows FR 8: in a file with fees inside the amounts, or a basis nobody knows, a typed fee stays a part", () => {
    const inside = event(3, { fee: { amount: "1.00", currency: "EUR" }, feeIncluded: true });
    const unknown = event(3, { fee: { amount: "1.00", currency: "EUR" }, flags: ["fee-basis-unknown"] });
    for (const other of [inside, unknown]) {
      const rows = read([event(2, { flags: ["fee-unreadable"] }), other], typed(2, { fee: "2" }));
      expect(fileRows(rows, PLAN, review()).rows.map(amountOf)[0]).toBe("-10");
    }
  });

  it("IMP-05@main-flows FR 9: a typed text does not hide the bank's own from the own-source check (IMP-03 FR 15)", () => {
    const income = event(2, { legs: [{ amount: "10", currency: "EUR" }], description: `Переказ ${IBAN}` });
    const out = fileRows(read([income], typed(2, { description: "Мій переказ" })), PLAN, review());
    expect(out.raw.get(2)).toContain(IBAN);
    expect(JSON.stringify(out.rows)).not.toContain(IBAN);
  });

  it("IMP-05@main-flows FR 7: the last day the books take keeps the plan's window a real date", () => {
    expect(planWindow(rowsAt("9999-12-31"))).toEqual({ from: "9999-12-21", to: "9999-12-31" });
  });
  const rowsAt = (date: string) => written([event(2, { date: null })], { date }).rows;

  it("IMP-05@main-flows FR 7: a key of the object's prototype is no field", () => {
    for (const key of ["__proto__", "constructor", "toString"])
      expect(check(typed(2, JSON.parse(`{"date":"2026-03-01","${key}":"-1"}`) as RowFields))).toBe(
        "FIELD_INVALID",
      );
  });

  it("IMP-05@main-flows FR 8: a balance printed in another currency than the typed one is not kept", () => {
    const kept = (currency: string) =>
      fileRows(read([event(2, { balance: "500.00" })], typed(2, { currency })), PLAN, {
        ...review(),
        accountCurrency: null,
      }).rows[0]!.balance;
    expect(kept("USD")).toBeNull();
    expect(kept("EUR")?.toDecimalString()).toBe("500");
  });

  it("IMP-05@main-flows FR 9: a «Невдала» row is compared as the bank read it, whatever is typed over it", () => {
    const failed = [event(2, { bankStatus: "failed" })];
    const out = written(failed, { amount: "-99", date: "2026-01-01", description: "Інше" });
    expect(out.rows).toEqual([]);
    expect(out.failedRows).toEqual(fileRows(failed, PLAN, review()).failedRows);
    expect(out.failedRows).toHaveLength(1);
  });

  it("IMP-05@main-flows FR 9: a row of the user's table keeps the fingerprint of what the table says", () => {
    const table = review(1, { card: { kind: "table" } });
    const print = (rows: readonly StatementEvent[]) => fileRows(rows, PLAN, table).rows[0]!.sheetFingerprint;
    const plain = print([event(2)]);
    expect(plain).toBeDefined();
    expect(print(read([event(2)], typed(2, { amount: "-99", description: "Інше" })))).toEqual(plain);
  });
});
