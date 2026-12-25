import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { accountRowCounts, accountRows } from "./account-rows.ts";
import { withoutBalance, withRowCurrencies } from "./apply.ts";
import { accountsToCreate, createdAccountId } from "./created-accounts.ts";
import { balancesToSet, setBalances, type BalanceOutcome } from "./opening-balances.ts";
import {
  checkDecision,
  DecisionRefused,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
} from "./review.ts";

/** IMP-08@main-flows FR 8, FIN-01@main-flows FR 2 (G3 part 2): the balances of the decisions and the step's counts. Pure; synthetic checks. */
const FILE = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const MINE = "00000000-0000-4000-8000-0000000000a1";
const AT = new Date("2026-12-12T10:00:00Z");

const acc = (key: string, name: string, currency: string | null = "UAH") => ({
  key,
  name,
  source: "column" as const,
  currency,
  period: { from: "2026-03-01", to: "2026-03-31" },
  rowCount: 2,
});

function review(opts: { several?: boolean; accountId?: string | null; bank?: string } = {}): FileReview {
  const several = opts.several ?? true;
  const checks = {
    currency: "UAH",
    bounds: { start: null, end: null, opening: null, closing: null, currency: "UAH" },
    account: { status: "match", reasons: [] },
    signs: { rows: [], unconfirmed: [], card: null },
    clarifications: [],
    flags: [],
    detected: { bank: opts.bank ?? "Монобанк", mask: "…4417" },
    ...(several
      ? {
          accounts: {
            source: "column",
            accounts: [acc("a0", "Моно"), acc("a1", "Готівка"), acc("a2", "Євро", null)],
            unassigned: 0,
          },
        }
      : {}),
  } as unknown as StatementChecks;
  return {
    batchFileId: FILE,
    batchId: BATCH,
    accountId: opts.accountId ?? null,
    accountCurrency: null,
    suggestedAccountId: null,
    checks,
    history: { status: "unknown", range: null, previousClosing: null, newOpening: null, difference: null },
    previousFileId: null,
    recordedAt: AT,
  } as unknown as FileReview;
}

const decide = (f: FileReview, inputs: readonly DecisionInput[]): Decided[] =>
  inputs.map((d, i) => ({
    slot: slotOf(d),
    fileId: d.fileId,
    decision: checkDecision(d, new Map([[FILE, f]]), i),
    decidedBy: MINE,
    decidedAt: AT,
  }));
const create = (account: string, extra: Partial<DecisionInput> = {}): DecisionInput =>
  ({ kind: "file-account", fileId: FILE, account, action: "create", ...extra }) as DecisionInput;
const issueOf = (f: FileReview, d: DecisionInput) => {
  try {
    checkDecision(d, new Map([[FILE, f]]), 0);
  } catch (e) {
    return e instanceof DecisionRefused ? e.issue : "other";
  }
  return null;
};
const eur = (amount: string) => [{ currency: "EUR", amount }];

describe("IMP-08@main-flows FR 8: the balance for today in a decision", () => {
  it("IMP-08@main-flows FR 8: «create» and «existing» keep their balances; «merge» and «skip» keep none", () => {
    const f = review();
    const [made, taken, merged, skipped] = decide(f, [
      create("a0", { balances: eur("12.50") } as Partial<DecisionInput>),
      {
        kind: "file-account",
        fileId: FILE,
        account: "a1",
        action: "existing",
        accountId: MINE,
        balances: eur("3"),
      },
      { kind: "file-account", fileId: FILE, account: "a2", action: "merge", into: "a0", balances: eur("1") },
      { kind: "file-account", fileId: FILE, account: "a2", action: "skip", balances: eur("1") },
    ] as DecisionInput[]);
    expect(made!.decision).toMatchObject({ balances: eur("12.50") });
    expect(taken!.decision).toMatchObject({ balances: eur("3") });
    expect(merged!.decision).not.toHaveProperty("balances");
    expect(skipped!.decision).not.toHaveProperty("balances");
  });

  it("IMP-08@main-flows FR 8: money stays exact text — a repeated or unknown currency, too many decimals, an exponent or a comma are refused", () => {
    const f = review();
    const refuse = (balances: unknown) => issueOf(f, create("a0", { balances } as Partial<DecisionInput>));
    expect(refuse([...eur("1"), ...eur("2")])).toBe("ACCOUNT_BALANCE_INVALID");
    expect(refuse([{ currency: "ZZZ", amount: "1" }])).toBe("ACCOUNT_BALANCE_INVALID");
    expect(refuse(eur("1.005"))).toBe("ACCOUNT_BALANCE_INVALID");
    expect(refuse([{ currency: "JPY", amount: "1.5" }])).toBe("ACCOUNT_BALANCE_INVALID");
    expect(refuse(eur("1e3"))).toBe("ACCOUNT_BALANCE_INVALID");
    expect(refuse(eur("1,5"))).toBe("ACCOUNT_BALANCE_INVALID");
    expect(refuse(Array.from({ length: 11 }, (_, i) => ({ currency: "EUR", amount: String(i) })))).toBe(
      "ACCOUNT_BALANCE_INVALID",
    );
    expect(refuse(eur("-1200.5"))).toBeNull();
    expect(refuse([{ currency: "JPY", amount: "1500" }])).toBeNull();
  });

  it("FIN-01@main-flows FR 2: balancesToSet names the made account by its derived id and the taken one by its own; the first figure of an account's currency wins", () => {
    const f = review();
    const d = decide(f, [
      create("a0", { balances: eur("10") } as Partial<DecisionInput>),
      {
        kind: "file-account",
        fileId: FILE,
        account: "a1",
        action: "existing",
        accountId: MINE,
        balances: eur("3"),
      },
      create("a2"),
    ] as DecisionInput[]);
    expect(balancesToSet([f], d)).toEqual([
      { accountId: createdAccountId(BATCH, FILE, "a0", f.checks.accounts), currency: "EUR", amount: "10" },
      { accountId: MINE, currency: "EUR", amount: "3" },
    ]);
    expect(withoutBalance(accountsToCreate([f], d), balancesToSet([f], d))).toBe(1);
  });

  it("FIN-01@main-flows FR 2: two accounts of a file taken as the same space account with different figures — the first one's figure is handed over, once", () => {
    const f = review();
    const d = decide(f, [
      {
        kind: "file-account",
        fileId: FILE,
        account: "a0",
        action: "existing",
        accountId: MINE,
        balances: eur("3"),
      },
      {
        kind: "file-account",
        fileId: FILE,
        account: "a1",
        action: "existing",
        accountId: MINE,
        balances: eur("7"),
      },
    ] as DecisionInput[]);
    expect(balancesToSet([f], d)).toEqual([{ accountId: MINE, currency: "EUR", amount: "3" }]);
  });
  it("IMP-15@main-flows FR 7: the balance of a column of the wide format counts only after «Підтвердити рахунки»", () => {
    const wide = review();
    (wide.checks.accounts as { source: string }).source = "wide";
    const made = decide(wide, [create("a0", { balances: eur("10") } as Partial<DecisionInput>)]);
    expect(balancesToSet([wide], made)).toEqual([]);
    const confirmed = decide(wide, [
      create("a0", { balances: eur("10") } as Partial<DecisionInput>),
      { kind: "file-accounts-confirm", fileId: FILE },
    ]);
    expect(balancesToSet([wide], confirmed)).toHaveLength(1);
  });

  it("FIN-01@main-flows FR 2: setBalances counts each outcome, tries a pending journal again (at most 3 times), and a thrown failure stops nothing", async () => {
    const calls: string[] = [];
    const answers: Record<string, BalanceOutcome["kind"][]> = {
      done: ["set"],
      later: ["postings-pending", "set"],
      stuck: ["postings-pending", "postings-pending", "postings-pending"],
      manual: ["not-from-file"],
    };
    const counts = await setBalances(
      [
        { accountId: "done", currency: "EUR", amount: "1" },
        { accountId: "later", currency: "EUR", amount: "1" },
        { accountId: "stuck", currency: "EUR", amount: "1" },
        { accountId: "manual", currency: "EUR", amount: "1" },
        { accountId: "boom", currency: "EUR", amount: "1" },
      ],
      async (b) => {
        calls.push(b.accountId);
        if (b.accountId === "boom") throw new Error("accounts is down");
        return { kind: answers[b.accountId]!.shift()! };
      },
    );
    expect(counts).toEqual({ "balances-set": 2, "balances-refused": 1, "balances-pending": 2 });
    expect(calls.filter((c) => c === "stuck")).toHaveLength(3);
    expect(calls.filter((c) => c === "boom")).toHaveLength(3);
  });

  it("IMP-08@main-flows FR 8: an account whose rows hold several currencies is made with the others (sorted), the decision's first", () => {
    const f = review();
    const [made] = accountsToCreate(
      [f],
      decide(f, [create("a0", { currency: "EUR" } as Partial<DecisionInput>)]),
    );
    const row = (currency: string) => ({ amount: { currency } }) as never;
    const withCurrencies = withRowCurrencies(
      [made!],
      [
        {
          file: { review: { accountId: made!.accountId } } as never,
          rows: [row("USD"), row("EUR"), row("PLN")],
        },
        { file: { review: { accountId: made!.accountId } } as never, rows: [row("USD")] },
        { file: { review: { accountId: MINE } } as never, rows: [row("GBP")] },
      ],
    );
    expect(withCurrencies[0]!.otherCurrencies).toEqual(["PLN", "USD"]);
  });
});

describe("IMP-08@main-flows FR 8: the counts of the «Рахунки» step", () => {
  it("IMP-08@main-flows FR 8: rows put into another account count in it (rows, period), and both figures follow the decision", () => {
    const f = review();
    const merged = accountRows(
      [f],
      decide(f, [
        create("a0"),
        { kind: "file-account", fileId: FILE, account: "a1", action: "merge", into: "a0" } as DecisionInput,
      ]),
    );
    const a0 = merged.find((r) => r.parts[0]!.key === "a0")!;
    expect(a0).toMatchObject({ rowCount: 4, mergedRows: 2, mergedFrom: ["a1"], balanceMissing: true });
    // The decision taken back (a new one in the slot): the target is its own again.
    const back = accountRows(
      [f],
      decide(f, [
        create("a0"),
        { kind: "file-account", fileId: FILE, account: "a1", action: "skip" } as DecisionInput,
      ]),
    );
    expect(back.find((r) => r.parts[0]!.key === "a0")).toMatchObject({
      rowCount: 2,
      mergedRows: 0,
      mergedFrom: [],
    });
  });

  it("IMP-08@main-flows FR 8: counts by decision, the undecided, those awaiting a balance", () => {
    const f = review();
    const rows = accountRows(
      [f],
      decide(f, [
        create("a0", { balances: eur("5") } as Partial<DecisionInput>),
        create("a1"),
        { kind: "file-account", fileId: FILE, account: "a2", action: "skip" } as DecisionInput,
      ]),
    );
    expect(accountRowCounts(rows)).toEqual({
      accounts: 3,
      create: 2,
      existing: 0,
      merge: 0,
      skip: 1,
      undecided: 0,
      lackingFigure: 1,
      awaitingConfirmation: 0,
    });
    expect(accountRowCounts(accountRows([f], []))).toMatchObject({
      create: 0,
      undecided: 3,
      lackingFigure: 0,
    });
  });

  it("IMP-08@main-flows FR 8: the one account of a file offers the statement's closing balance with its date; a file with several offers none", () => {
    const one = review({ several: false });
    (one.checks as { bounds: unknown }).bounds = {
      start: "2026-03-01",
      end: "2026-03-31",
      opening: null,
      closing: "925.00",
      currency: "UAH",
    };
    expect(accountRows([one], [])[0]!.suggestedBalance).toEqual({
      amount: "925.00",
      currency: "UAH",
      source: "statement",
      date: "2026-03-31",
    });
    expect(accountRows([review()], []).every((r) => r.suggestedBalance === null)).toBe(true);
  });
});
