import { describe, expect, it } from "vitest";
import type { StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { accountBalanceOf, accountBalancesOf, withAccountBalances } from "./account-balances.ts";
import { maskedChecks } from "./decisions.ts";
import {
  checkDecision,
  readiness,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
} from "./review.ts";

/**
 * IMP-15@main-flows FR 4 (G2 part 4): the balance of a file with several accounts is reconciled for each account on
 * its own, and one account's mismatch blocks the whole batch with the account named. Pure; synthetic rows.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const MINE = "00000000-0000-4000-8000-0000000000a1";
const CASH = "00000000-0000-4000-8000-0000000000a2";
const AT = new Date("2026-12-12T10:00:00Z");

const row = (
  n: number,
  account: string,
  amount: string,
  balance: string | null,
  fee = false,
): StatementEvent =>
  ({
    row: n,
    date: "2026-03-01",
    valueDate: null,
    currency: "UAH",
    legs: [{ amount, currency: "UAH" }],
    fee: fee ? { amount: "1.00", currency: "UAH" } : null,
    balance,
    original: null,
    rate: null,
    description: "x",
    account,
  }) as unknown as StatementEvent;

/** Two accounts of one file: «Моно» agrees with itself, «Готівка» is as `cash` says. */
const rows = (cash: "ok" | "broken" | "gap"): StatementEvent[] => [
  row(1, "a0", "100.00", "100.00"),
  row(2, "a1", "50.00", "50.00"),
  row(3, "a0", "-30.00", "70.00"),
  row(4, "a1", "-20.00", cash === "broken" ? "35.00" : "30.00"),
  ...(cash === "gap" ? [row(5, "a1", "5.00", null)] : []),
];

const acc = (key: string, name: string) => ({
  key,
  name,
  source: "column",
  currency: "UAH",
  period: null,
  rowCount: 2,
});

const parsedChecks = (): StatementChecks =>
  ({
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
    controls: [
      { kind: "balance-chain", status: "mismatch", declared: "1", computed: "2", difference: "1.00" },
      { kind: "operations", status: "verified", declared: null, computed: null, difference: null },
    ],
    bounds: { start: null, end: null, opening: null, closing: null, currency: "UAH" },
    account: { status: "match", reasons: [] },
    signs: { rows: [], unconfirmed: [], card: null },
    clarifications: [],
    flags: [{ code: "checksum-mismatch", severity: "block", check: "balance-chain", difference: "1.00" }],
    accounts: { source: "column", accounts: [acc("a0", "Моно"), acc("a1", "Готівка")], unassigned: 0 },
  }) as unknown as StatementChecks;

function fileWith(cash: "ok" | "broken" | "gap"): FileReview {
  return {
    batchFileId: FILE,
    batchId: "00000000-0000-4000-8000-0000000000b1",
    accountId: null,
    accountCurrency: "UAH",
    suggestedAccountId: null,
    checks: withAccountBalances(parsedChecks(), rows(cash)),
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

function decided(file: FileReview, inputs: readonly DecisionInput[]): Decided[] {
  const map = new Map([[file.batchFileId, file]]);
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
const skip = (account: string): DecisionInput => ({
  kind: "file-account",
  fileId: FILE,
  account,
  action: "skip",
});

describe("IMP-15@main-flows FR 4: the balance of each account on its own", () => {
  it("IMP-15@main-flows FR 4: the rows of every account are checked against their own balances, not the file's mixed ones", () => {
    const out = withAccountBalances(parsedChecks(), rows("ok"));
    expect(out.accountBalances?.map((b) => [b.key, b.status])).toEqual([
      ["a0", "verified"],
      ["a1", "verified"],
    ]);
    // The file-level balance control and its flag came from the accounts' rows summed together: set aside.
    expect(out.controls.find((c) => c.kind === "balance-chain")?.status).toBe("not-checked");
    expect(out.controls.find((c) => c.kind === "operations")?.status).toBe("verified");
    expect(out.flags).toEqual([]);
  });

  it("IMP-15@main-flows FR 4: a break in one account names that account, the row and the difference", () => {
    const out = withAccountBalances(parsedChecks(), rows("broken"));
    expect(out.accountBalances).toEqual([
      { key: "a0", status: "verified", difference: null, row: null, breaks: 0 },
      { key: "a1", status: "mismatch", difference: "5.00", row: 4, breaks: 1 },
    ]);
  });

  it("IMP-15@main-flows FR 4: a statement listed newest first chains from the bottom; a row with no balance is not checked", () => {
    const newestFirst = [row(1, "a0", "-30.00", "70.00"), row(2, "a0", "100.00", "100.00")];
    expect(accountBalanceOf("a0", newestFirst).status).toBe("verified");
    expect(withAccountBalances(parsedChecks(), rows("gap")).accountBalances?.[1]).toMatchObject({
      key: "a1",
      status: "not-checked",
    });
    expect(accountBalanceOf("a0", [row(1, "a0", "1.00", "1.00")]).status).toBe("not-checked");
    expect(
      accountBalanceOf("a0", [row(1, "a0", "1.00", "1.00", true), row(2, "a0", "1.00", "2.00")]).status,
    ).toBe("not-checked");
    expect(accountBalanceOf("a0", [row(1, "a0", "x", "1.00"), row(2, "a0", "1.00", "2.00")]).status).toBe(
      "not-checked",
    );
  });

  it("IMP-15@main-flows FR 4: a file with one account keeps its checks as they are", () => {
    const one = { ...parsedChecks(), accounts: undefined } as unknown as StatementChecks;
    expect(withAccountBalances(one, rows("ok"))).toBe(one);
  });

  it("IMP-15@main-flows FR 4: a mismatch of one account blocks the whole batch, naming the account", () => {
    const f = fileWith("broken");
    const r = readiness([f], decided(f, [existing("a0", MINE), existing("a1", CASH)]));
    expect(r.ready).toBe(false);
    expect(r.refusals).toMatchObject([
      {
        code: "flags",
        files: [
          {
            fileId: FILE,
            flags: [
              {
                code: "checksum-mismatch",
                choices: ["keep"],
                accounts: [{ key: "a1", name: "Готівка", difference: "5.00", row: 4, breaks: 1 }],
              },
            ],
          },
        ],
      },
    ]);
  });

  it("IMP-15@main-flows FR 4: skipping the mismatched account, or the person's choice, lets the batch go on; agreeing accounts never block", () => {
    const f = fileWith("broken");
    expect(readiness([f], decided(f, [existing("a0", MINE), skip("a1")])).ready).toBe(true);
    expect(
      readiness(
        [f],
        decided(f, [
          existing("a0", MINE),
          existing("a1", CASH),
          { kind: "balance", fileId: FILE, choice: "keep" },
        ]),
      ).ready,
    ).toBe(true);
    const ok = fileWith("ok");
    expect(readiness([ok], decided(ok, [existing("a0", MINE), existing("a1", CASH)])).ready).toBe(true);
  });

  it("IMP-15@main-flows FR 4: the recorded per-account results are re-read at the boundary", () => {
    const keys = new Set(["a0", "a1"]);
    const out = accountBalancesOf(
      [
        { key: "a1", status: "mismatch", difference: "5.00", row: 4, breaks: 1 },
        { key: "a1", status: "verified" },
        { key: "zz", status: "verified" },
        { key: "a0", status: "bogus" },
        { key: "a0", status: "mismatch", difference: "DROP TABLE", row: -2, breaks: 1.5 },
      ],
      keys,
    );
    expect(out.accountBalances).toEqual([
      { key: "a1", status: "mismatch", difference: "5.00", row: 4, breaks: 1 },
      { key: "a0", status: "mismatch", difference: null, row: null, breaks: 0 },
    ]);
    expect(accountBalancesOf("nope", keys)).toEqual({});
    const kept = maskedChecks(fileWith("broken").checks) as unknown as { accountBalances?: unknown[] };
    expect(kept.accountBalances).toHaveLength(2);
  });
});

describe("IMP-15@main-flows FR 4: what an account's reconciliation leaves out", () => {
  const failed = (e: StatementEvent): StatementEvent => ({ ...e, bankStatus: "failed" }) as StatementEvent;
  const inEur = (e: StatementEvent): StatementEvent =>
    ({ ...e, legs: [{ ...e.legs[0]!, currency: "EUR" }] }) as StatementEvent;

  it("IMP-15@main-flows FR 4: a row the bank did not carry out is no link of the chain", () => {
    const b = accountBalanceOf("a0", [
      row(1, "a0", "100.00", "100.00"),
      failed(row(2, "a0", "-20.00", "100.00")),
      row(3, "a0", "-30.00", "70.00"),
    ]);
    expect(b.status).toBe("verified");
  });

  it("IMP-15@main-flows FR 4: an account in several currencies is not checked rather than reported as a mismatch", () => {
    const b = accountBalanceOf("a0", [
      row(1, "a0", "100.00", "100.00"),
      inEur(row(2, "a0", "10.00", "50.00")),
    ]);
    expect(b.status).toBe("not-checked");
  });

  it("IMP-15@main-flows FR 4: of the two orders the one with fewer broken links names the row and the difference", () => {
    // Newest first, the newest balance 5.00 off: read from the bottom one link breaks, from the top two.
    const b = accountBalanceOf("a0", [
      row(1, "a0", "-10.00", "65.00"),
      row(2, "a0", "-30.00", "70.00"),
      row(3, "a0", "100.00", "100.00"),
    ]);
    expect(b).toEqual({ key: "a0", status: "mismatch", difference: "5.00", row: 1, breaks: 1 });
  });

  it("IMP-15@main-flows FR 4: accounts the boundary does not keep do not take the file's balance flag away", () => {
    const one = parsedChecks() as unknown as { accounts: { accounts: unknown[] } };
    // Two accounts as the worker reports them, one of them with a key the boundary drops: one account is left.
    const reported = {
      ...one,
      accounts: { ...one.accounts, accounts: [acc("a0", "Моно"), acc("bad key", "Готівка")] },
    } as unknown as StatementChecks;
    const masked = maskedChecks(withAccountBalances(reported, rows("ok")));
    expect(masked.accounts?.accounts.map((a) => a.key)).toEqual(["a0"]);
    expect(masked.flags.map((f) => f.code)).toContain("checksum-mismatch");
    expect(masked.controls.find((c) => c.kind === "balance-chain")?.status).toBe("mismatch");
  });
});

describe("IMP-15@main-flows FR 4: every account the boundary drops leaves the file a one-account file", () => {
  const variants: [string, (c: Record<string, unknown>) => Record<string, unknown>][] = [
    [
      "an account source the boundary does not know",
      () => ({ accounts: [acc("a0", "Моно"), { ...acc("a1", "Готівка"), source: "x" }] }),
    ],
    [
      "an account without a name",
      () => ({ accounts: [acc("a0", "Моно"), { ...acc("a1", "Готівка"), name: 7 }] }),
    ],
    ["a file-level source the boundary does not know", (c) => ({ source: "x", accounts: c.accounts })],
  ];
  it.each(variants)("IMP-15@main-flows FR 4: %s keeps the file's balance flag", (_, change) => {
    const one = parsedChecks() as unknown as { accounts: Record<string, unknown> };
    const reported = {
      ...one,
      accounts: { ...one.accounts, ...change(one.accounts) },
    } as unknown as StatementChecks;
    const masked = maskedChecks(withAccountBalances(reported, rows("ok")));
    expect(masked.accounts?.accounts.length ?? 0).toBeLessThan(2);
    expect(masked.flags.map((f) => f.code)).toContain("checksum-mismatch");
    expect(masked.controls.find((c) => c.kind === "balance-chain")?.status).toBe("mismatch");
  });
});

describe("IMP-15@main-flows FR 4: the balance choice of a file with several accounts", () => {
  it("IMP-15@main-flows FR 4: «update» is refused for a file with several accounts, «keep» is stored", () => {
    for (const cash of ["ok", "broken"] as const) {
      const f = fileWith(cash);
      const map = new Map([[f.batchFileId, f]]);
      const update: DecisionInput = { kind: "balance", fileId: FILE, choice: "update" };
      expect(() => checkDecision(update, map, 0)).toThrow(/NOT_IN_CHECKS/);
    }
    const f = fileWith("broken");
    const keep: DecisionInput = { kind: "balance", fileId: FILE, choice: "keep" };
    expect(checkDecision(keep, new Map([[f.batchFileId, f]]), 0)).toMatchObject({ choice: "keep" });
  });

  it("IMP-15@main-flows FR 4: «update» stays possible for a file with one account", () => {
    const f = { ...fileWith("ok"), checks: parsedChecks() } as unknown as FileReview;
    const one = { ...f, checks: { ...f.checks, accounts: undefined } } as unknown as FileReview;
    const update: DecisionInput = { kind: "balance", fileId: FILE, choice: "update" };
    expect(checkDecision(update, new Map([[one.batchFileId, one]]), 0)).toMatchObject({ choice: "update" });
  });
});
