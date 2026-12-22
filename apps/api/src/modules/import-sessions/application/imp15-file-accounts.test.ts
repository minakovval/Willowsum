import { describe, expect, it } from "vitest";
import type { StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { accountRows } from "./account-rows.ts";
import { fileRows } from "./apply.ts";
import { PARSE_REFUSALS, TooManyFileAccounts } from "../domain/parse.ts";
import { maskedChecks } from "./decisions.ts";
import { carryDecisions } from "./reparse.ts";
import {
  checkDecision,
  DecisionRefused,
  readiness,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
} from "./review.ts";

/**
 * IMP-15@main-flows FR 2, FR 3, AC7 (G2 part 2): the accounts of a file with several, at row level — decisions, the
 * readiness, the rows each account takes, the «Рахунки» step. Pure; synthetic checks and rows.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const MINE = "00000000-0000-4000-8000-0000000000a1";
const CASH = "00000000-0000-4000-8000-0000000000a2";
const AT = new Date("2026-11-20T10:00:00Z");

const acc = (key: string, name: string, source: "column" | "wide" | "sheet" = "column", rowCount = 2) => ({
  key,
  name,
  source,
  currency: "UAH",
  period: { from: "2026-03-01", to: "2026-03-31" },
  rowCount,
});

function review(
  source: "column" | "wide" | "sheet" = "column",
  id = FILE,
  accountId: string | null = null,
): FileReview {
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
      source,
      accounts: [acc("a0", "Моно", source), acc("a1", "Готівка", source), acc("a2", "Депозит", source)],
      unassigned: 0,
    },
  } as unknown as StatementChecks;
  return {
    batchFileId: id,
    batchId: "00000000-0000-4000-8000-0000000000b1",
    accountId,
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

function decided(files: readonly FileReview[], inputs: readonly DecisionInput[]): Decided[] {
  const map = new Map(files.map((f) => [f.batchFileId, f]));
  return inputs.map((d, i) => ({
    slot: slotOf(d),
    fileId: d.fileId,
    decision: checkDecision(d, map, i),
    decidedBy: MINE,
    decidedAt: AT,
  }));
}

const existing = (account: string, accountId: string): DecisionInput => ({
  kind: "file-account",
  fileId: FILE,
  account,
  action: "existing",
  accountId,
});
const refused = (d: DecisionInput, f = review()) => {
  try {
    checkDecision(d, new Map([[FILE, f]]), 0);
  } catch (e) {
    if (e instanceof DecisionRefused) return e.issue;
    throw e;
  }
  return null;
};

describe("IMP-15@main-flows FR 3: the decision on an account of the file", () => {
  it("IMP-15@main-flows FR 3: «existing», «merge» and «skip» are taken for an account of the file, in a slot of their own", () => {
    const d = decided(
      [review()],
      [
        existing("a0", MINE.toUpperCase()),
        { kind: "file-account", fileId: FILE, account: "a1", action: "merge", into: "a0" },
        { kind: "file-account", fileId: FILE, account: "a2", action: "skip", accountId: MINE },
      ],
    );
    expect(d.map((x) => x.slot)).toEqual([
      `file-account:${FILE}:a0`,
      `file-account:${FILE}:a1`,
      `file-account:${FILE}:a2`,
    ]);
    expect(d[0]!.decision).toMatchObject({ action: "existing", accountId: MINE });
    expect(d[2]!.decision).toEqual({ kind: "file-account", fileId: FILE, account: "a2", action: "skip" });
  });

  it("IMP-15@main-flows FR 3: the stored decision keeps only the fields of its action — no `accountId` on a merge or a skip, no `into` on an «existing»", () => {
    const d = decided(
      [review()],
      [
        { kind: "file-account", fileId: FILE, account: "a1", action: "merge", into: "a0", accountId: MINE },
        {
          kind: "file-account",
          fileId: FILE,
          account: "a0",
          action: "existing",
          accountId: MINE,
          into: "a1",
        },
        { kind: "file-account", fileId: FILE, account: "a2", action: "skip", into: "a0", accountId: CASH },
      ],
    ).map((x) => x.decision);
    expect(d[0]).toEqual({ kind: "file-account", fileId: FILE, account: "a1", action: "merge", into: "a0" });
    expect(d[1]).toEqual({
      kind: "file-account",
      fileId: FILE,
      account: "a0",
      action: "existing",
      accountId: MINE,
    });
    expect(d[2]).toEqual({ kind: "file-account", fileId: FILE, account: "a2", action: "skip" });
  });

  it("IMP-15@main-flows FR 3: an account the file does not have, a merge into itself or nowhere, and an «existing» with no account are refused", () => {
    expect(refused(existing("a9", MINE))).toBe("NOT_IN_CHECKS");
    expect(refused({ kind: "file-account", fileId: FILE, account: "a0", action: "merge", into: "a0" })).toBe(
      "NOT_IN_CHECKS",
    );
    expect(refused({ kind: "file-account", fileId: FILE, account: "a0", action: "merge", into: "a7" })).toBe(
      "NOT_IN_CHECKS",
    );
    expect(refused({ kind: "file-account", fileId: FILE, account: "a0", action: "existing" })).toBe(
      "NOT_IN_CHECKS",
    );
    expect(refused({ ...existing("a0", MINE), fileId: OTHER })).toBe("UNKNOWN_FILE");
  });

  it("IMP-15@main-flows FR 7: the wide format's columns take the same decisions as any account, and a confirmation only for a wide file", () => {
    expect(refused(existing("a0", MINE), review("wide"))).toBeNull();
    const confirm: DecisionInput = { kind: "file-accounts-confirm", fileId: FILE };
    expect(refused(confirm, review("wide"))).toBeNull();
    expect(refused(confirm, review("column"))).toBe("NOT_IN_CHECKS");
  });
});

describe("IMP-15@main-flows FR 3: the readiness of a file with several accounts", () => {
  const files = [review()];

  it("IMP-15@main-flows FR 3: every account without a decision keeps the apply closed, and the file's own account is not asked for", () => {
    const out = readiness(files, decided(files, [existing("a0", MINE)]));
    expect(out.ready).toBe(false);
    expect(out.refusals).toEqual([
      { code: "file-accounts", files: [{ fileId: FILE, accounts: ["a1", "a2"], wide: false, flags: [] }] },
    ]);
  });

  it("IMP-15@main-flows FR 3: with each account decided the plan says where each goes; a merge follows its target; a skip goes nowhere", () => {
    const out = readiness(
      files,
      decided(files, [
        existing("a0", MINE),
        { kind: "file-account", fileId: FILE, account: "a1", action: "merge", into: "a0" },
        { kind: "file-account", fileId: FILE, account: "a2", action: "skip" },
      ]),
    );
    expect(out.refusals).toEqual([]);
    expect(out.files[0]!.accounts).toEqual([
      { key: "a0", accountId: MINE },
      { key: "a1", accountId: MINE },
      { key: "a2", accountId: null },
    ]);
  });

  it("IMP-15@main-flows FR 3: a merge into an account that is itself not yet decided stays open", () => {
    const d = decided(files, [
      existing("a2", CASH),
      { kind: "file-account", fileId: FILE, account: "a1", action: "merge", into: "a0" },
    ]);
    const out = readiness(files, d);
    expect(out.refusals[0]).toMatchObject({ code: "file-accounts", files: [{ accounts: ["a0", "a1"] }] });
  });

  it("IMP-15@main-flows AC8: the wide format is not ready until the accounts are confirmed, whatever else was decided", () => {
    const wide = [review("wide")];
    const out = readiness(
      wide,
      decided(wide, [existing("a0", MINE), existing("a1", CASH), existing("a2", MINE)]),
    );
    expect(out.ready).toBe(false);
    expect(out.refusals).toMatchObject([{ code: "file-accounts", files: [{ wide: true }] }]);
    expect(out.files[0]!.accounts).toEqual([]);
    expect(out.refusals).toEqual([
      {
        code: "file-accounts",
        files: [{ fileId: FILE, accounts: ["a0", "a1", "a2"], wide: true, flags: [] }],
      },
    ]);
  });
});

describe("IMP-15@main-flows FR 2: the rows each account takes", () => {
  const event = (row: number, account?: string): StatementEvent =>
    ({
      row,
      date: "2026-03-15",
      valueDate: null,
      currency: "UAH",
      legs: [{ amount: "-10.00", currency: "UAH" }],
      fee: null,
      balance: null,
      original: null,
      rate: null,
      description: `Рядок ${row}`,
      counterparty: null,
      reference: null,
      currencyMark: null,
      flags: [],
      ...(account ? { account } : {}),
    }) as StatementEvent;
  const events = [event(1, "a0"), event(2, "a1"), event(3, "a2"), event(4, "a0"), event(5)];

  it("IMP-15@main-flows FR 2: only the rows of the account's own part are written; a row in no account and a skipped account's are counted as excluded", () => {
    const files = [review()];
    const plan = readiness(
      files,
      decided(files, [
        existing("a0", MINE),
        existing("a1", CASH),
        { kind: "file-account", fileId: FILE, account: "a2", action: "skip" },
      ]),
    ).files[0]!;
    const mine = fileRows(events, { ...plan, accounts: [{ key: "a0", accountId: MINE }] }, files[0]!);
    expect(mine.rows.map((r) => r.row)).toEqual([1, 4]);
    expect(mine.excluded).toBe(3);
    const cash = fileRows(events, { ...plan, accounts: [{ key: "a1", accountId: CASH }] }, files[0]!);
    expect(cash.rows.map((r) => r.row)).toEqual([2]);
  });
});

describe("IMP-15@main-flows FR 2, AC7: the rows of the «Рахунки» step", () => {
  it("IMP-15@main-flows AC7: the `wide` and the `column` source both read «колонка» (the wide one awaits confirmation)", () => {
    const column = accountRows([review("column")], []);
    const wide = accountRows([review("wide")], []);
    expect(wide.map((r) => r.decision)).toEqual([null, null, null]);
    expect(column.map((r) => r.source)).toEqual(["column", "column", "column"]);
    expect(wide.map((r) => r.source)).toEqual(["column", "column", "column"]);
    expect(column.every((r) => !r.awaitsConfirmation)).toBe(true);
    expect(wide.every((r) => r.awaitsConfirmation)).toBe(true);
    expect(accountRows([review("sheet")], []).map((r) => r.source)).toEqual(["sheet", "sheet", "sheet"]);
  });

  it("IMP-15@main-flows FR 2: the same account of two files is one row, with both parts, rows summed and the period joined", () => {
    const files = [review("column", FILE), review("column", OTHER)];
    const d = decided(files, [existing("a0", MINE), { ...existing("a0", MINE), fileId: OTHER }]);
    const rows = accountRows(files, d);
    expect(rows).toHaveLength(5);
    const joined = rows.find((r) => r.accountId === MINE)!;
    expect(joined.parts.map((p) => p.fileId)).toEqual([FILE, OTHER]);
    expect(joined.rowCount).toBe(4);
    expect(joined.decision).toBe("existing");
  });

  it("IMP-15@main-flows FR 3: a merge shows where it goes (`into`) and a decision-free account shows none", () => {
    const files = [review()];
    const rows = accountRows(
      files,
      decided(files, [{ kind: "file-account", fileId: FILE, account: "a1", action: "merge", into: "a0" }]),
    );
    expect(rows[1]).toMatchObject({ decision: "merge", into: "a0", accountId: null });
    expect(rows[0]).toMatchObject({ decision: null, into: null });
  });

  it("IMP-15@main-flows FR 2: a file with one account is one row of source «statement»", () => {
    const one = review();
    delete (one.checks as { accounts?: unknown }).accounts;
    expect(accountRows([{ ...one, accountId: MINE }], [])).toMatchObject([
      { source: "statement", accountId: MINE, parts: [{ fileId: FILE, key: null }] },
    ]);
  });
});

describe("IMP-15@main-flows FR 2: the accounts at the boundary", () => {
  const raw = (accounts: unknown) =>
    maskedChecks({ ...review().checks, accounts } as unknown as StatementChecks).accounts;
  const IBAN = ["UA", "21", "3223", "1300", "0002", "6007", "2335", "6600", "1"].join("");

  it("IMP-15@main-flows FR 2: whatever the worker gives, an IBAN as a name is masked, bad keys and sources are dropped, one account is a list of one", () => {
    const out = raw({
      source: "column",
      unassigned: 2,
      accounts: [
        { ...acc("a0", IBAN) },
        { ...acc("x1", "Чужий") },
        { ...acc("a1", "Готівка"), currency: "uah", rowCount: -3 },
      ],
    });
    expect(out?.accounts.map((a) => [a.key, a.name, a.currency, a.rowCount])).toEqual([
      ["a0", "…6001", "UAH", 2],
      ["a1", "Готівка", null, 0],
    ]);
    expect(JSON.stringify(out)).not.toContain(IBAN.slice(4, 14));
    expect(
      raw({ source: "column", unassigned: 0, accounts: [acc("a0", "Один")] })?.accounts.map((a) => a.key),
    ).toEqual(["a0"]);
    expect(raw({ source: "column", unassigned: 0, accounts: [] })).toBeUndefined();
    expect(
      raw({ source: "invented", unassigned: 0, accounts: [acc("a0", "A"), acc("a1", "B")] }),
    ).toBeUndefined();
  });
});

describe("IMP-15@main-flows FR 4: the ceiling of accounts per file", () => {
  const many = (n: number) => ({
    source: "column",
    unassigned: 0,
    accounts: Array.from({ length: n }, (_, i) => acc(`a${i}`, `Рахунок ${i}`)),
  });
  const raw = (accounts: unknown) =>
    maskedChecks({ ...review().checks, accounts } as unknown as StatementChecks).accounts;

  it("IMP-15@main-flows FR 4: 200 accounts are kept whole, 201 are refused (none is dropped silently)", () => {
    expect(raw(many(200))?.accounts).toHaveLength(200);
    expect(() => raw(many(201))).toThrow(TooManyFileAccounts);
    expect(PARSE_REFUSALS.TOO_MANY_ACCOUNTS.status).toBe(422);
    expect(new TooManyFileAccounts(201).code).toBe("TOO_MANY_ACCOUNTS");
  });
});

describe("IMP-15@main-flows FR 3: a re-parse", () => {
  it("IMP-15@main-flows FR 3: decisions on accounts are not carried to a new reading (keys are by order there)", () => {
    const files = [review()];
    const d = decided(files, [existing("a0", MINE)]);
    const { carried, dropped } = carryDecisions(d, FILE, new Map(), new Map([[FILE, files[0]!]]));
    expect(carried).toEqual([]);
    expect(dropped).toBe(1);
  });
});

describe("IMP-08@main-flows FR 7: the decided currency of an account comes back with its row", () => {
  const create = (account: string): DecisionInput => ({
    kind: "file-account",
    fileId: FILE,
    account,
    action: "create",
    name: "Мандрівна",
    currency: "EUR",
  });

  it("IMP-08@main-flows FR 7, AC43: a statement with operations in several currencies — the row has the currency decided for the account, none before", () => {
    const one = review();
    const f = {
      ...one,
      accountId: null,
      checks: { ...one.checks, accounts: undefined, currency: null, currencies: ["EUR", "UAH"] },
    } as unknown as FileReview;
    expect(accountRows([f], [])[0]!.currency).toBeNull();
    const row = accountRows([f], decided([f], [create("own")]))[0]!;
    expect(row.currency).toBe("EUR");
    expect(row.currencies).toEqual(["EUR", "UAH"]);
  });

  it("IMP-08@main-flows FR 7: a listed account without a currency of its own — the same", () => {
    const one = review();
    const list = one.checks.accounts!;
    const f = {
      ...one,
      checks: {
        ...one.checks,
        accounts: { ...list, accounts: list.accounts.map((a) => ({ ...a, currency: null })) },
      },
    } as FileReview;
    expect(accountRows([f], decided([f], [create("a0")])).map((r) => r.currency)).toEqual([
      "EUR",
      null,
      null,
    ]);
  });
});
