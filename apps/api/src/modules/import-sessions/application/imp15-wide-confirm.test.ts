import { describe, expect, it } from "vitest";
import type { StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { accountRows } from "./account-rows.ts";
import { fileRows } from "./apply.ts";
import { maskedChecks } from "./decisions.ts";
import {
  checkDecision,
  DecisionRefused,
  readiness,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
} from "./review.ts";
import { carryDecisions } from "./reparse.ts";
import { reviewRows } from "./review-rows.ts";

/**
 * IMP-15@main-flows FR 7, AC8, AC9, FR 8 (G2 part 3): the accounts of the wide format are confirmed by the person
 * before «Перевірка». Pure; synthetic checks and rows.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const MINE = "00000000-0000-4000-8000-0000000000a1";
const EUR = "00000000-0000-4000-8000-0000000000a2";
const AT = new Date("2026-11-20T10:00:00Z");

const wideAccount = (key: string, name: string, rowCount = 2) => ({
  key,
  name,
  source: "wide" as const,
  currency: "UAH",
  period: { from: "2026-03-01", to: "2026-03-31" },
  rowCount,
});

function wide(): FileReview {
  const checks = {
    currency: "UAH",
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
    bounds: { start: null, end: null, opening: null, closing: null, currency: "UAH" },
    account: { status: "match", reasons: [] },
    signs: { rows: [], unconfirmed: [], card: null },
    clarifications: [],
    flags: [],
    accounts: {
      source: "wide",
      accounts: [
        wideAccount("a0", "Моно чорна"),
        wideAccount("a1", "Готівка"),
        wideAccount("a2", "Revolut EUR"),
      ],
      unassigned: 0,
    },
  } as unknown as StatementChecks;
  return {
    batchFileId: FILE,
    batchId: "00000000-0000-4000-8000-0000000000b1",
    accountId: null,
    accountCurrency: "UAH",
    suggestedAccountId: null,
    checks,
    history: {
      status: "unknown",
      range: null,
      previousClosing: null,
      newOpening: null,
      difference: null,
      currency: "UAH",
    },
    previousFileId: null,
    recordedAt: AT,
  } as unknown as FileReview;
}

function decided(inputs: readonly DecisionInput[], file = wide()): Decided[] {
  const map = new Map([[FILE, file]]);
  return inputs.map((d, i) => ({
    slot: slotOf(d),
    fileId: d.fileId,
    decision: checkDecision(d, map, i),
    decidedBy: MINE,
    decidedAt: AT,
  }));
}

const existing = (account: string, accountId: string, name?: string): DecisionInput => ({
  kind: "file-account",
  fileId: FILE,
  account,
  action: "existing",
  accountId,
  ...(name === undefined ? {} : { name }),
});
const skip = (account: string): DecisionInput => ({
  kind: "file-account",
  fileId: FILE,
  account,
  action: "skip",
});
const confirm: DecisionInput = { kind: "file-accounts-confirm", fileId: FILE };

describe("IMP-15@main-flows FR 7: the accounts of the wide format are confirmed first", () => {
  it("IMP-15@main-flows FR 7: «Підтвердити рахунки» opens the columns' decisions; each column then goes where it was decided", () => {
    const out = readiness(
      [wide()],
      decided([existing("a0", MINE), existing("a2", EUR), skip("a1"), confirm]),
    );
    expect(out.refusals).toEqual([]);
    expect(out.files[0]!.accounts).toEqual([
      { key: "a0", accountId: MINE },
      { key: "a1", accountId: null },
      { key: "a2", accountId: EUR },
    ]);
  });

  it("IMP-15@main-flows FR 7: a column with no decision stays open after the confirmation (nothing is created for it)", () => {
    const out = readiness([wide()], decided([existing("a0", MINE), skip("a1"), confirm]));
    expect(out.refusals).toMatchObject([
      { code: "file-accounts", files: [{ accounts: ["a2"], wide: true }] },
    ]);
  });

  it("IMP-15@main-flows FR 7: a column may be renamed; the name is tidied and cut, and only a wide column takes one", () => {
    const rows = accountRows([wide()], decided([existing("a0", MINE, `  Моно   нова ${"я".repeat(200)}`)]));
    expect(rows[0]!.name!.startsWith("Моно нова я")).toBe(true);
    expect(rows[0]!.name!.length).toBe(80);
    expect(rows[1]!.name).toBe("Готівка");
    const column = wide();
    (column.checks.accounts as { source: string }).source = "column";
    const kept = decided([existing("a0", MINE, "Нове")], column)[0]!.decision;
    expect(kept).not.toHaveProperty("name");
  });

  it("IMP-15@main-flows FR 7: the confirmation is not carried to another reading of the file (the columns may differ there)", () => {
    const d = decided([existing("a0", MINE), confirm]);
    const other = wide();
    (other.checks.accounts!.accounts[1] as { name: string }).name = "Сейф";
    const { carried, lost } = carryDecisions(d, wide(), new Map(), new Map([[FILE, other]]));
    expect(carried.map((x) => x.decision.kind)).toEqual(["file-account"]);
    expect(lost.map((x) => [x.kind, x.count])).toEqual([["file-accounts-confirm", 1]]);
  });

  it("IMP-15@main-flows FR 7: a «merge» of a column follows its target once confirmed", () => {
    const merged: DecisionInput = {
      kind: "file-account",
      fileId: FILE,
      account: "a1",
      action: "merge",
      into: "a0",
    };
    const out = readiness([wide()], decided([existing("a0", MINE), merged, skip("a2"), confirm]));
    expect(out.refusals).toEqual([]);
    expect(out.files[0]!.accounts).toEqual([
      { key: "a0", accountId: MINE },
      { key: "a1", accountId: MINE },
      { key: "a2", accountId: null },
    ]);
  });
});

describe("IMP-15@main-flows AC8: before the confirmation nothing is decided", () => {
  it("IMP-15@main-flows AC8: the step lists the columns as awaiting confirmation, with no decision shown as taken", () => {
    const rows = accountRows([wide()], []);
    expect(rows.map((r) => [r.name, r.source, r.awaitsConfirmation, r.decision, r.accountId])).toEqual([
      ["Моно чорна", "column", true, null, null],
      ["Готівка", "column", true, null, null],
      ["Revolut EUR", "column", true, null, null],
    ]);
  });

  it("IMP-15@main-flows AC8: the rows of the columns carry «!» (account pending) and the state «потребує перегляду»", () => {
    const file = wide();
    const events = [ev(1, "a0"), ev(2, "a1")];
    const flag = (ds: readonly Decided[]) =>
      reviewRows(events, {} as never, file, ds, readiness([file], ds).files[0]!).map((r) => [
        r.account,
        r.accountPending,
        r.state,
      ]);
    expect(flag([])).toEqual([
      ["a0", true, "needs-review"],
      ["a1", true, "needs-review"],
    ]);
    expect(flag(decided([confirm]))).toEqual([
      ["a0", false, "ok"],
      ["a1", false, "ok"],
    ]);
  });
});

describe("IMP-15@main-flows FR 7: the file's row of a wide event", () => {
  it("IMP-15@main-flows FR 7: the rows of a wide file show the file's row they were read from, a file of one account shows none", () => {
    const file = wide();
    const ds: Decided[] = [];
    // Three columns: the events 1–3 are the file's row 1, 4–6 the row 2, 7 the row 3.
    const events = [1, 2, 3, 4, 6, 7].map((n) => ev(n, `a${(n - 1) % 3}`));
    const rows = reviewRows(events, {} as never, file, ds, readiness([file], ds).files[0]!);
    expect(rows.map((r) => [r.row, r.fileRow])).toEqual([
      [1, 1],
      [2, 1],
      [3, 1],
      [4, 2],
      [6, 2],
      [7, 3],
    ]);
    const column = {
      ...file,
      checks: { ...file.checks, accounts: { ...file.checks.accounts!, source: "column" as const } },
    };
    expect(
      reviewRows([ev(5, "a0")], {} as never, column, [], readiness([column], []).files[0]!).map(
        (r) => r.fileRow,
      ),
    ).toEqual([null]);
  });
});

describe("IMP-15@main-flows AC9: a column taken out of the accounts and the rest confirmed", () => {
  it("IMP-15@main-flows AC9: «Готівка» is no row of the step, its rows are not imported, the other two go on", () => {
    const ds = decided([existing("a0", MINE), existing("a2", EUR), skip("a1"), confirm]);
    const rows = accountRows([wide()], ds);
    expect(rows.map((r) => [r.name, r.awaitsConfirmation])).toEqual([
      ["Моно чорна", false],
      ["Revolut EUR", false],
    ]);
    const plan = readiness([wide()], ds);
    expect(plan.refusals).toEqual([]);
    const events = [ev(1, "a0"), ev(2, "a1"), ev(3, "a2")];
    const forMine = fileRows(
      events,
      { ...plan.files[0]!, accounts: [{ key: "a0", accountId: MINE }] },
      wide(),
    );
    expect(forMine.rows.map((r) => r.row)).toEqual([1]);
    // A skipped column is in no part the apply writes: the parts are the accounts that go somewhere.
    const goes = plan.files[0]!.accounts!.filter((a) => a.accountId !== null);
    expect(goes.map((a) => a.key)).toEqual(["a0", "a2"]);
    const skipped = fileRows(events, { ...plan.files[0]!, accounts: goes }, wide());
    expect(skipped.rows.map((r) => r.row)).toEqual([1, 3]);
  });
});

describe("IMP-15@main-flows FR 8: the notes on skipped sheets at the boundary", () => {
  it("IMP-15@main-flows FR 8: the worker's sheet notes are kept cut and masked, at most 50, with only the two reasons", () => {
    const given = [
      { sheet: "2024", reason: "continuation" },
      { sheet: "Зведення", reason: "no-transactions" },
      { sheet: "4441 1111 2222 3333", reason: "no-transactions" },
      { sheet: "x", reason: "other" },
      ...Array.from({ length: 80 }, (_, i) => ({ sheet: `S${i}`, reason: "continuation" })),
    ];
    const out = maskedChecks({ ...wide().checks, sheets: given } as unknown as StatementChecks);
    // Only the first 50 given are looked at (the loop is bounded), and one of those is no note.
    expect(out.sheets).toHaveLength(49);
    expect(out.sheets!.slice(0, 3)).toEqual([
      { sheet: "2024", reason: "continuation" },
      { sheet: "Зведення", reason: "no-transactions" },
      { sheet: "…3333", reason: "no-transactions" },
    ]);
    expect(out.sheets!.every((n) => n.reason === "continuation" || n.reason === "no-transactions")).toBe(
      true,
    );
  });
});

it("IMP-15@main-flows FR 7: a decision for an unknown column of a wide file is refused (NOT_IN_CHECKS), like any other file's", () => {
  expect(() => decided([existing("a9", MINE)])).toThrow(DecisionRefused);
});

function ev(row: number, account: string): StatementEvent {
  return {
    row,
    date: "2026-03-01",
    valueDate: null,
    currency: "UAH",
    legs: [{ amount: "-10.00", currency: "UAH" }],
    fee: null,
    balance: null,
    original: null,
    rate: null,
    description: null,
    counterparty: null,
    reference: null,
    currencyMark: null,
    flags: [],
    account,
  } as StatementEvent;
}
