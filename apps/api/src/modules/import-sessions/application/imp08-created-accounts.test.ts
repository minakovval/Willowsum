import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { accountRows } from "./account-rows.ts";
import { accountsToCreate, createdAccountId, last4Of, OWN_ACCOUNT } from "./created-accounts.ts";
import { balancesToSet } from "./opening-balances.ts";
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
 * IMP-08@main-flows FR 6, FR 8, AC33; IMP-15@main-flows FR 3; IMP-16@main-flows FR 3 (G3 part 1): «Створити рахунок»,
 * «Це мій наявний» and «Додати до іншого…» as decisions of the batch, the plan they make and the accounts the apply
 * is to make. Pure; synthetic checks.
 */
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
    if (e instanceof DecisionRefused) return e.issue;
    throw e;
  }
  return null;
};

describe("IMP-08@main-flows FR 8: «Створити рахунок» is a decision", () => {
  it("IMP-08@main-flows FR 8: the name and the currency of an account to create are fixed from the person's or the file's", () => {
    const f = review();
    const d = decide(f, [
      create("a0"),
      create("a1", { name: "  Кеш   гривня " }),
      create("a2", { currency: "EUR" }),
    ]);
    expect(d.map((x) => x.decision)).toEqual([
      { kind: "file-account", fileId: FILE, account: "a0", action: "create", name: "Моно", currency: "UAH" },
      {
        kind: "file-account",
        fileId: FILE,
        account: "a1",
        action: "create",
        name: "Кеш гривня",
        currency: "UAH",
      },
      { kind: "file-account", fileId: FILE, account: "a2", action: "create", name: "Євро", currency: "EUR" },
    ]);
  });

  it("IMP-08@main-flows FR 8: an account with no currency anywhere, or a file's own account with no name, is refused", () => {
    const f = review();
    const noCurrency = { ...f, checks: { ...f.checks, currency: null } } as unknown as FileReview;
    expect(issueOf(noCurrency, create("a2"))).toBe("ACCOUNT_CURRENCY_REQUIRED");
    expect(issueOf(review({ several: false }), create(OWN_ACCOUNT))).toBe("ACCOUNT_NAME_REQUIRED");
    expect(issueOf(review({ several: false }), create(OWN_ACCOUNT, { name: "Моно" }))).toBeNull();
  });

  it("IMP-08@main-flows FR 8: the key `own` is only for a file with no list of accounts and none bound", () => {
    expect(issueOf(review(), create(OWN_ACCOUNT, { name: "x" }))).toBe("NOT_IN_CHECKS");
    expect(issueOf(review({ several: false, accountId: MINE }), create(OWN_ACCOUNT, { name: "x" }))).toBe(
      "NOT_IN_CHECKS",
    );
    expect(issueOf(review({ several: false }), { ...create("a0"), account: "a9" } as DecisionInput)).toBe(
      "NOT_IN_CHECKS",
    );
  });

  it("IMP-08@main-flows FR 8: nothing is made before the apply — the plan only names the account the apply will make", () => {
    const f = review();
    const out = readiness(
      [f],
      decide(f, [create("a0"), create("a1"), { ...create("a2"), action: "skip" } as DecisionInput]),
    );
    expect(out.refusals).toEqual([]);
    expect(out.files[0]!.accounts).toEqual([
      { key: "a0", accountId: createdAccountId(BATCH, FILE, "a0", f.checks.accounts) },
      { key: "a1", accountId: createdAccountId(BATCH, FILE, "a1", f.checks.accounts) },
      { key: "a2", accountId: null },
    ]);
  });
});

describe("IMP-08@main-flows AC33: «Додати до іншого…»", () => {
  it("IMP-08@main-flows AC33: a row added to another goes where the other goes — also to an account the apply makes", () => {
    const f = review();
    const out = readiness(
      [f],
      decide(f, [
        create("a0"),
        { kind: "file-account", fileId: FILE, account: "a1", action: "merge", into: "a0" },
        { kind: "file-account", fileId: FILE, account: "a2", action: "existing", accountId: MINE },
      ]),
    );
    const made = createdAccountId(BATCH, FILE, "a0", f.checks.accounts);
    expect(out.files[0]!.accounts).toEqual([
      { key: "a0", accountId: made },
      { key: "a1", accountId: made },
      { key: "a2", accountId: MINE },
    ]);
  });

  it("IMP-08@main-flows AC33: the accounts to make are those decided «Створити» — one for the account the other was added to", () => {
    const f = review();
    const d = decide(f, [
      create("a0"),
      { kind: "file-account", fileId: FILE, account: "a1", action: "merge", into: "a0" },
    ]);
    expect(accountsToCreate([f], d).map((c) => [c.key, c.name])).toEqual([["a0", "Моно"]]);
  });
});

describe("IMP-08@main-flows FR 7, FR 8: a file's one account", () => {
  it("IMP-08@main-flows FR 8: «Це мій наявний» or «Створити» for the only account of a file lets the apply go on without a bound account", () => {
    const f = review({ several: false });
    expect(readiness([f], []).refusals).toMatchObject([
      { code: "confirm-account", files: [{ missing: true }] },
    ]);
    const made = readiness([f], decide(f, [create(OWN_ACCOUNT, { name: "Моно" })]));
    expect(made.ready).toBe(true);
    expect(made.files[0]!.ownAccountId).toBe(createdAccountId(BATCH, FILE, OWN_ACCOUNT, undefined));
    const mine = readiness(
      [f],
      decide(f, [
        { kind: "file-account", fileId: FILE, account: OWN_ACCOUNT, action: "existing", accountId: MINE },
      ]),
    );
    expect(mine.files[0]!.ownAccountId).toBe(MINE);
  });

  it("IMP-08@main-flows FR 8: the bank, the currency and the last 4 characters of the number come from the file", () => {
    const f = review({ several: false });
    const [c] = accountsToCreate([f], decide(f, [create(OWN_ACCOUNT, { name: "Моно чорна" })]));
    expect(c).toEqual({
      fileId: FILE,
      key: OWN_ACCOUNT,
      accountId: createdAccountId(BATCH, FILE, OWN_ACCOUNT, undefined),
      name: "Моно чорна",
      bank: "Монобанк",
      currency: "UAH",
      number: "4417",
      otherCurrencies: [],
    });
    expect(last4Of("…4417")).toBe("4417");
    expect(last4Of("…17")).toBeNull();
    expect(last4Of(undefined)).toBeNull();
  });

  it("IMP-08@main-flows FR 8: a file's own decision is shown on its row of the step «Рахунки»", () => {
    const f = review({ several: false });
    const rows = accountRows([f], decide(f, [create(OWN_ACCOUNT, { name: "Моно чорна" })]));
    expect(rows[0]).toMatchObject({ decision: "create", name: "Моно чорна", accountId: null });
    const mine = accountRows(
      [f],
      decide(f, [
        { kind: "file-account", fileId: FILE, account: OWN_ACCOUNT, action: "existing", accountId: MINE },
      ]),
    );
    expect(mine[0]).toMatchObject({ decision: "existing", accountId: MINE });
  });
});

describe("IMP-16@main-flows FR 3: the account's id says which batch made it", () => {
  it("IMP-16@main-flows FR 3: the id is the same for the same batch, file and account, a UUID, and another for any other", () => {
    const found = review().checks.accounts;
    const a = createdAccountId(BATCH, FILE, "a0", found);
    expect(a).toBe(createdAccountId(BATCH, FILE, "a0", found));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(
      new Set([a, createdAccountId(BATCH, FILE, "a1", found), createdAccountId(MINE, FILE, "a0", found)])
        .size,
    ).toBe(3);
  });

  const of = (source: "column" | "block", ...accounts: ReturnType<typeof acc>[]) =>
    ({ source, accounts, unassigned: 0 }) as const;
  const id = (found: ReturnType<typeof of>, key: string) => createdAccountId(BATCH, FILE, key, found);

  it("IMP-08@main-flows FR 8: the id follows the account to another place in the file, whatever the case of its name", () => {
    const before = of("column", acc("a0", "Моно"), acc("a1", "Готівка"));
    const after = of("column", acc("a0", "готівка"), acc("a1", "Моно"));
    expect(id(after, "a1")).toBe(id(before, "a0"));
    expect(id(after, "a0")).toBe(id(before, "a1"));
    expect(id(of("column", acc("a0", "Готівка")), "a0")).toBe(id(before, "a1"));
    // A file read as one account before and as several after (or back) never takes the other's account.
    expect([id(before, "a0"), id(before, "a1")]).not.toContain(
      createdAccountId(BATCH, FILE, OWN_ACCOUNT, undefined),
    );
  });

  it("IMP-08@main-flows FR 8: another currency, another way of finding or an equal account is another account", () => {
    const two = of("column", acc("a0", "Моно", "EUR"), acc("a1", "Моно", "USD"), acc("a2", "Моно", "EUR"));
    const ids = [
      id(two, "a0"),
      id(two, "a1"),
      id(two, "a2"),
      id(of("block", acc("a0", "Моно", "EUR")), "a0"),
    ];
    expect(new Set(ids).size).toBe(4);
    // Equal ones are told apart by their number among equals, not by their place.
    const moved = of("column", acc("a0", "Моно", "USD"), acc("a1", "Моно", "EUR"), acc("a2", "Моно", "EUR"));
    expect([id(moved, "a1"), id(moved, "a0"), id(moved, "a2")]).toEqual(ids.slice(0, 3));
  });

  it("IMP-08@main-flows FR 8: of accounts the file shows alike the person's name is part of the id; of any other it is not", () => {
    const alike = of("column", acc("a0", "…1234"), acc("a1", "…1234"), acc("a2", "Готівка"));
    const named = (key: string, name: string) => createdAccountId(BATCH, FILE, key, alike, name);
    expect(named("a0", "Картка Івана")).not.toBe(named("a0", "Картка Олени"));
    expect(named("a0", "…1234")).not.toBe(named("a1", "…1234"));
    expect(named("a2", "Готівка дома")).toBe(named("a2", "Готівка"));
    // Only one of them left in the file: not the account made for the other.
    expect(createdAccountId(BATCH, FILE, "a0", of("column", acc("a0", "…1234")), "Картка Івана")).not.toBe(
      named("a0", "Картка Олени"),
    );
  });

  it("IMP-08@main-flows FR 8: the same account in two files of the batch is two accounts", () => {
    const found = review().checks.accounts;
    expect(createdAccountId(BATCH, MINE, "a0", found)).not.toBe(createdAccountId(BATCH, FILE, "a0", found));
  });

  it("IMP-08@main-flows FR 8: of accounts shown alike the plan, the accounts made and the balances name the same ids", () => {
    const f = review();
    const same = {
      ...f,
      checks: { ...f.checks, accounts: of("column", acc("a0", "…1234"), acc("a1", "…1234")) },
    } as FileReview;
    const d = decide(same, [
      create("a0", { name: "Картка Олени", balances: [{ currency: "UAH", amount: "10" }] }),
      create("a1", { name: "Картка Івана", balances: [{ currency: "UAH", amount: "20" }] }),
    ]);
    const made = accountsToCreate([same], d).map((c) => c.accountId);
    expect(new Set(made).size).toBe(2);
    expect(readiness([same], d).files[0]!.accounts!.map((a) => a.accountId)).toEqual(made);
    expect(balancesToSet([same], d).map((b) => [b.accountId, b.amount])).toEqual([
      [made[0], "10"],
      [made[1], "20"],
    ]);
  });

  it("IMP-15@main-flows FR 7: a column of a wide file is made only once the person confirmed the accounts", () => {
    const f = review();
    const wide = {
      ...f,
      checks: { ...f.checks, accounts: { ...f.checks.accounts!, source: "wide" as const } },
    };
    const d = decide(wide, [create("a0")]);
    expect(accountsToCreate([wide], d)).toEqual([]);
    const confirmed = decide(wide, [create("a0"), { kind: "file-accounts-confirm", fileId: FILE }]);
    expect(accountsToCreate([wide], confirmed)).toHaveLength(1);
  });
});
