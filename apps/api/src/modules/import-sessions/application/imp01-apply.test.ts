import { describe, expect, it } from "vitest";
import type { StatementEvent } from "../../file-parsers/index.ts";
import { checkedResult, ApplicationResultError } from "./applications.ts";
import { fileRows, recoverStuckApplications, type ApplyBatchesTx } from "./apply.ts";
import type { FilePlan, FileReview } from "./review.ts";

/** IMP-01@poc FR 11 (#637 item 1): what the apply writes of one file's rows under its plan — pure. Synthetic rows. */
const event = (row: number, amount: string, over: Partial<StatementEvent> = {}): StatementEvent => ({
  row,
  date: "2026-03-15",
  valueDate: null,
  currency: "EUR",
  legs: [{ amount, currency: "EUR" }],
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

const plan = (over: Partial<FilePlan> = {}): FilePlan => ({
  fileId: "f",
  balance: null,
  excluded: [],
  flipped: [],
  forced: [],
  readings: [],
  dateOrder: null,
  ...over,
});

const review = { accountCurrency: "EUR", checks: { currency: "EUR" } } as unknown as Pick<
  FileReview,
  "accountCurrency" | "checks"
>;

describe("IMP-01@poc FR 11: the rows the apply writes", () => {
  it("IMP-01@poc FR 11: amounts stay exact decimals with their sign; a flipped row changes sign, an excluded one is left out", () => {
    const out = fileRows(
      [event(1, "-60.10"), event(2, "500.00"), event(3, "-7.00")],
      plan({ flipped: [2], excluded: [3] }),
      review,
    );
    expect(out.issues).toEqual([]);
    expect(out.excluded).toBe(1);
    expect(out.rows.map((r) => [r.row, r.amount.toDecimalString(), r.amount.currency])).toEqual([
      [1, "-60.1", "EUR"],
      [2, "-500", "EUR"],
    ]);
  });

  it("IMP-01@poc FR 11: a chosen reading keeps the engine's sign for the row (IMP-05 FR 7)", () => {
    const out = fileRows([event(4, "-1.234")], plan({ readings: [{ row: 4, value: "1234" }] }), review);
    expect(out.rows[0]!.amount.toDecimalString()).toBe("-1234");
  });

  it("IMP-01@poc FR 11: a row closed «as read» with more decimals than the currency has is refused, never rounded (#637 item 1)", () => {
    const out = fileRows([event(5, "-10.5555"), event(6, "-1.00")], plan({ forced: [5] }), review);
    expect(out.issues).toEqual([{ row: 5, issue: "too-precise" }]);
    expect(out.rows.map((r) => r.row)).toEqual([6]);
  });

  it("IMP-01@poc FR 11: rows without a date, a single amount or a currency, and rows with a fee of a parse that did not read whether the amount includes it, are named — never guessed or dropped", () => {
    const out = fileRows(
      [
        event(1, "-1.00", { date: null }),
        event(2, "-1.00", { legs: [] }),
        event(3, "-1.00", { currency: null, legs: [{ amount: "-1.00", currency: null }] }),
        event(4, "-1.00", { fee: { amount: "0.50", currency: "EUR" } }),
        event(5, "0.00"),
      ],
      plan(),
      { accountCurrency: null, checks: review.checks },
    );
    expect(out.issues).toEqual([
      { row: 1, issue: "unreadable", detail: "no-date" },
      { row: 2, issue: "unreadable", detail: "no-amount" },
      { row: 3, issue: "currency" },
      { row: 4, issue: "fee" },
    ]);
    // A zero row moves no money: counted, not written.
    expect(out.zero).toBe(1);
    expect(out.rows).toEqual([]);
  });

  it("IMP-04@poc FR 4: a bank description over 1 000 characters is planned as it is stored — clipped to 1 000, so an overlapping statement finds the row (#654)", () => {
    const long = `${"Оплата ".repeat(200)}кінець`;
    const out = fileRows(
      [event(1, "-5.00", { description: long, counterparty: "К".repeat(250) })],
      plan(),
      review,
    );
    expect(out.issues).toEqual([]);
    expect([...out.rows[0]!.description!]).toHaveLength(1000);
    expect(out.rows[0]!.description).toBe([...long].slice(0, 1000).join("").trim());
    expect([...out.rows[0]!.counterparty!]).toHaveLength(200);
  });

  it("IMP-01@poc FR 11: a bank text the books refuse (a direction mark) is named by its row, never written in part", () => {
    const out = fileRows(
      [event(1, "-5.00", { description: "Оплата \u202e" }), event(2, "-1.00")],
      plan(),
      review,
    );
    expect(out.issues).toEqual([{ row: 1, issue: "text" }]);
    expect(out.rows.map((r) => r.row)).toEqual([2]);
  });
});

describe("IMP-04@poc FR 7: the stored result is counts only (#654)", () => {
  it("IMP-04@poc FR 7: named whole counts are kept; a text, a fraction, a negative or too many counts are refused", () => {
    expect(checkedResult({ counts: { import: 2, "already-imported": 0 } })).toEqual({
      counts: { import: 2, "already-imported": 0 },
    });
    for (const counts of [
      { "Опис рядка": 1 },
      { import: 1.5 },
      { import: -1 },
      Object.fromEntries(
        Array.from({ length: 33 }, (_, i) => [
          `count-${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`,
          1,
        ]),
      ),
    ])
      expect(() => checkedResult({ counts })).toThrow(ApplicationResultError);
  });
});

describe("IMP-04@poc FR 7: the daily recovery never fails silently (#655)", () => {
  it("IMP-04@poc FR 7: a stuck apply module transactions cannot settle is counted as failed and left «in progress»", async () => {
    const stuck = {
      batchId: "b",
      result: { counts: {} },
      appliedBy: "u",
      appliedAt: new Date("2026-11-20T09:00:00Z"),
      inProgress: true,
      fromState: "parsed" as const,
      attemptId: "a",
    };
    let dropped = false;
    const tx = {
      stuckApplications: async () => [stuck],
      reviews: async () => [],
      decisions: async () => [],
      dropApplication: async () => {
        dropped = true;
      },
    } as unknown as ApplyBatchesTx;
    const out = await recoverStuckApplications(
      { newId: () => "id", now: () => new Date("2026-11-20T10:00:00Z") },
      {
        run: (work) => work(tx),
        settle: async () => {
          throw new Error("lock wait");
        },
      },
    );
    expect(out.result).toEqual({ settled: 0, failed: 1 });
    expect(dropped).toBe(false);
  });
});

describe("IMP-17@poc FR 3: the recovery finishes with what the apply kept for it", () => {
  const plan = {
    statements: [
      {
        batchFileId: "f",
        accountId: "x",
        end: "2026-04-20",
        closing: "1450.00",
        currency: "EUR",
        choice: null,
      },
    ],
    balances: [{ accountId: "x", currency: "EUR", amount: "1450.00" }],
    system: "reading:1",
    chosen: [{ fileId: "f", choice: "update" as const }],
  };

  async function recovered(kept: object) {
    let stored = {
      batchId: "b",
      result: { counts: {}, ...kept },
      appliedBy: "u",
      appliedAt: new Date("2026-11-20T09:00:00Z"),
      inProgress: true,
      fromState: "parsed" as const,
      attemptId: "a",
    };
    const recorded: unknown[] = [];
    const chosen: unknown[] = [];
    const audited: unknown[] = [];
    const set: unknown[] = [];
    const tx = {
      stuckApplications: async () => [stored],
      reviews: async () => [],
      decisions: async () => [],
      lockBatch: async () => ({ state: "applied" }),
      application: async () => stored,
      finishApplication: async (_b: string, _a: string, result: { counts: Record<string, number> }) => {
        stored = { ...stored, result, inProgress: false };
      },
      parses: async () => [],
      enqueueHandOff: async (h: { changes: unknown[] }) => void audited.push(...h.changes),
      recordStatements: async (_b: string, _a: string, s: unknown[]) => void recorded.push(...s),
      upsertDecision: async (_b: string, d: { decision: unknown }) => void chosen.push(d.decision),
      recordOpeningsBefore: async () => {},
      recordOpeningsAfter: async () => {},
      supersedeOpeningSteps: async () => {},
    } as unknown as ApplyBatchesTx;
    const out = await recoverStuckApplications(
      { newId: () => "id", now: () => new Date("2026-11-20T10:00:00Z") },
      {
        run: (work) => work(tx),
        settle: async () => ({ import: 1 }),
        balances: () => ({
          setOpeningBalance: async (b) => (set.push(b), { kind: "set" }),
        }),
      },
    );
    expect(out.result).toEqual({ settled: 1, failed: 0 });
    return { stored, recorded, chosen, audited, set };
  }

  it("IMP-17@poc FR 3: the statement's balance, the account's balance, the system's answers and choices — and none of them stays in the result", async () => {
    const done = await recovered({ finish: plan });
    expect(done.recorded).toEqual(plan.statements);
    expect(done.set).toEqual(plan.balances);
    expect(done.chosen).toEqual([{ kind: "balance", fileId: "f", choice: "update" }]);
    expect(done.audited).toContainEqual({ field: "answers.system", before: null, after: "reading:1" });
    expect(Object.keys(done.stored.result)).toEqual(["counts"]);
  });

  it("IMP-17@poc FR 3: an apply that kept nothing is finished with the counts alone", async () => {
    const done = await recovered({});
    expect(done.recorded).toEqual([]);
    expect(done.set).toEqual([]);
    expect(done.chosen).toEqual([]);
  });

  it.each(["the kept plan", "what the account holds"])(
    "IMP-04@main-flows FR 7: %s cannot be read — counted as failed, left «in progress» and finished by the next run",
    async (unread) => {
      let down = true;
      const finished: unknown[] = [];
      const kept = { ...plan, statements: [{ ...plan.statements[0]!, choice: "update" as const }] };
      const stored = {
        batchId: "b",
        result: { counts: {}, finish: kept },
        appliedBy: "u",
        appliedAt: new Date("2026-11-20T09:00:00Z"),
        inProgress: true,
        fromState: "parsed" as const,
        attemptId: "a",
      };
      const tx = {
        stuckApplications: async () => [stored],
        reviews: async () => [],
        decisions: async () => [],
        lockBatch: async () => ({ state: "applied" }),
        application: async () => {
          if (down && unread === "the kept plan") throw new Error("lock wait");
          return stored;
        },
        finishApplication: async (_b: string, _a: string, result: unknown) => void finished.push(result),
        parses: async () => [],
        enqueueHandOff: async () => {},
        recordStatements: async () => {},
        upsertDecision: async () => {},
      } as unknown as ApplyBatchesTx;
      const run = () =>
        recoverStuckApplications(
          { newId: () => "id", now: () => new Date("2026-11-20T10:00:00Z") },
          {
            run: (work) => work(tx),
            settle: async () => ({ import: 1 }),
            statementState: async () => {
              if (down && unread === "what the account holds") throw new Error("lock wait");
              return null;
            },
          },
        );
      expect((await run()).result).toEqual({ settled: 0, failed: 1 });
      expect(finished).toEqual([]);
      down = false;
      expect((await run()).result).toEqual({ settled: 1, failed: 0 });
      expect(finished).toHaveLength(1);
    },
  );
});
