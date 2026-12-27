import { describe, expect, it } from "vitest";
import type { StatementAnalysis, StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { createdAccountId } from "./account-ids.ts";
import { carryDecisions, REPARSE_CHANGES_LISTED, reparseDiff } from "./reparse.ts";
import type { Decided, FileReview } from "./review.ts";

/**
 * IMP-07@poc FR 8, FR 10 (pure part): the old reading of a file against the new — the counts, the row changes and the
 * person's decisions carried by row identity (date, amount, currency, description). Synthetic rows and checks of the
 * shape the parse gives.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const AT = new Date("2026-11-29T10:00:00Z");

const event = (row: number, over: Partial<StatementEvent> = {}): StatementEvent => ({
  row,
  date: "2026-03-15",
  valueDate: null,
  currency: "EUR",
  legs: [{ amount: `-${row}.00`, currency: "EUR" }],
  fee: null,
  balance: null,
  original: null,
  rate: null,
  description: `Синтетична покупка ${row}`,
  counterparty: null,
  reference: null,
  currencyMark: null,
  flags: [],
  ...over,
});

const analysis: StatementAnalysis = {
  table: { headerRow: 1, dataRows: 0, evidence: [] },
  columns: [],
  dates: null,
  numbers: null,
  sign: null,
  currency: { mode: "unknown", code: null, evidence: [] },
};

function review(rows: readonly number[], fileId = FILE): FileReview {
  return {
    batchFileId: fileId,
    batchId: "00000000-0000-4000-8000-0000000000b1",
    accountId: "00000000-0000-4000-8000-0000000000a1",
    accountCurrency: "EUR",
    suggestedAccountId: null,
    checks: {
      currency: "EUR",
      bounds: { start: null, end: null, opening: null, closing: null, currency: "EUR" },
      account: { status: "match", reasons: [] },
      signs: {
        rows: rows.map((row) => ({
          row,
          basis: "balance-chain" as const,
          confidence: 0.95,
          confirmed: true,
        })),
        unconfirmed: [],
        card: null,
      },
      clarifications: [],
      flags: [],
    } as unknown as StatementChecks,
    history: {
      status: "unknown",
      range: null,
      previousClosing: null,
      newOpening: null,
      difference: null,
      currency: "EUR",
    },
    previousFileId: null,
    recordedAt: AT,
  };
}

const excluded = (row: number, fileId = FILE): Decided => ({
  slot: `row:${fileId}:${row}`,
  fileId,
  decision: { kind: "row", fileId, row, action: "exclude" },
  decidedBy: FILE,
  decidedAt: AT,
});

const rowsOf = (events: readonly StatementEvent[]) => events.map((e) => e.row);

describe("IMP-07@poc FR 8: the preview's counts and row changes", () => {
  it("IMP-07@poc AC3: 120 rows read again — the counts of changed, added and removed rows and each row's change (date, amount, currency, description, counterparty, state)", () => {
    const old = Array.from({ length: 120 }, (_, i) => event(i + 2));
    // The new reading: rows 2–11 have another counterparty (changed), 12–13 are gone, a header row less moves every
    // row up by one (the row number sets no identity), and one new row at the end.
    const fresh = old
      .filter((e) => e.row !== 12 && e.row !== 13)
      .map((e) => ({ ...e, row: e.row - 1, ...(e.row <= 11 ? { counterparty: "ТОВ «Вигадка»" } : {}) }))
      .concat([event(200, { description: "Нова синтетична" })]);
    const diff = reparseDiff(
      { events: old, analysis, review: review(rowsOf(old)), decisions: [] },
      { events: fresh, analysis, review: review(rowsOf(fresh)) },
      new Map([[FILE, review(rowsOf(fresh))]]),
    );
    expect(diff).toMatchObject({
      rowsBefore: 120,
      rowsAfter: 119,
      changed: 10,
      added: 1,
      removed: 2,
      more: false,
    });
    expect(diff.changes).toHaveLength(13);
    expect(diff.changes[0]).toEqual({
      change: "changed",
      before: {
        row: 2,
        date: "2026-03-15",
        amount: "-2.00",
        currency: "EUR",
        description: "Синтетична покупка 2",
        counterparty: null,
        account: null,
        state: "ok",
        issue: null,
        issueDetail: null,
      },
      after: {
        row: 1,
        date: "2026-03-15",
        amount: "-2.00",
        currency: "EUR",
        description: "Синтетична покупка 2",
        counterparty: "ТОВ «Вигадка»",
        account: null,
        state: "ok",
        issue: null,
        issueDetail: null,
      },
    });
    expect(diff.changes.filter((c) => c.change === "removed").map((c) => c.before!.row)).toEqual([12, 13]);
    expect(diff.changes.filter((c) => c.change === "added").map((c) => c.after!.row)).toEqual([200]);
  });

  it(`IMP-07@poc FR 8: at most ${REPARSE_CHANGES_LISTED} row changes are listed; the counts stay whole`, () => {
    const old = Array.from({ length: 300 }, (_, i) => event(i + 2));
    const fresh = old.map((e) => ({ ...e, currency: "USD" }));
    const diff = reparseDiff(
      { events: old, analysis, review: review(rowsOf(old)), decisions: [] },
      { events: fresh, analysis, review: review(rowsOf(fresh)) },
      new Map([[FILE, review(rowsOf(fresh))]]),
    );
    expect([diff.changed, diff.added, diff.removed, diff.changes.length, diff.more]).toEqual([
      300,
      0,
      0,
      200,
      true,
    ]);
  });

  it("IMP-07@poc FR 8: a decision whose row is not in the new reading is «під загрозою»; a row's IBAN in a text keeps its last 4 characters", () => {
    const iban = ["UA", "00", "111111", "0000000", "222222", "334821"].join("");
    const old = [event(2), event(3, { description: `Платіж ${iban}` })];
    const fresh = [event(2)];
    const diff = reparseDiff(
      { events: old, analysis, review: review([2, 3]), decisions: [excluded(2), excluded(3)] },
      { events: fresh, analysis, review: review([2]) },
      new Map([[FILE, review([2])]]),
    );
    expect([diff.decisionsCarried, diff.decisionsAtRisk]).toEqual([1, 1]);
    expect(JSON.stringify(diff.changes)).not.toContain(iban);
    expect(diff.changes[0]!.before!.description).toBe("Платіж …4821");
  });
});

describe("IMP-07@poc FR 8: one row of the file is one change", () => {
  const diffOf = (old: StatementEvent[], fresh: StatementEvent[], decisions: Decided[] = []) =>
    reparseDiff(
      { events: old, analysis, review: review(rowsOf(old)), decisions },
      { events: fresh, analysis, review: review(rowsOf(fresh)) },
      new Map([[FILE, review(rowsOf(fresh))]]),
    );

  it("IMP-07@poc FR 8: a row read differently is «Змінено», not «Додано» and «Видалено»; its decision is still named as lost", () => {
    const diff = diffOf([event(2), event(3)], [event(2), event(3, { description: null })], [excluded(3)]);
    expect([diff.changed, diff.added, diff.removed]).toEqual([1, 0, 0]);
    expect(diff.changes.map((c) => [c.change, c.before?.row, c.after?.row])).toEqual([["changed", 3, 3]]);
    expect([diff.carried.length, diff.decisionsCarried, diff.decisionsAtRisk]).toEqual([0, 0, 1]);
    expect(diff.decisionsLost).toEqual([{ kind: "row", count: 1, accounts: [] }]);
  });

  it("IMP-07@poc FR 8: a row on one side only stays «Додано» or «Видалено»; a row with several operations is left as it was", () => {
    const one = diffOf([event(2), event(3)], [event(2), event(4, { description: "Інше" })]);
    expect([one.changed, one.added, one.removed]).toEqual([0, 1, 1]);
    const several = diffOf(
      [event(2)],
      [event(2, { description: "Перша" }), event(2, { description: "Друга" })],
    );
    expect([several.changed, several.added, several.removed]).toEqual([0, 2, 1]);
  });
});

describe("IMP-07@poc FR 10: the person's decisions carried to the new reading", () => {
  it("IMP-07@poc AC4 (pure part): 3 rows excluded and present in the new reading under other numbers stay excluded there", () => {
    const pairs = new Map([
      [4, 3],
      [5, 4],
      [9, 8],
    ]);
    const { carried, lost } = carryDecisions(
      [excluded(4), excluded(5), excluded(9)],
      review([]),
      pairs,
      new Map([[FILE, review([3, 4, 8])]]),
    );
    expect(lost).toEqual([]);
    expect(carried.map((d) => [d.slot, d.decision])).toEqual([
      [`row:${FILE}:3`, { kind: "row", fileId: FILE, row: 3, action: "exclude" }],
      [`row:${FILE}:4`, { kind: "row", fileId: FILE, row: 4, action: "exclude" }],
      [`row:${FILE}:8`, { kind: "row", fileId: FILE, row: 8, action: "exclude" }],
    ]);
    // Who decided and when is the person's, not the re-parse's.
    expect(carried.every((d) => d.decidedBy === FILE && d.decidedAt === AT)).toBe(true);
  });

  it("IMP-07@poc FR 10: accepted, flipped and «імпортувати все одно» rows are carried; another file's decisions are not this file's to carry", () => {
    const of = (row: number, action: "accept" | "flip-sign" | "import-anyway"): Decided => ({
      ...excluded(row),
      decision: { kind: "row", fileId: FILE, row, action },
    });
    const { carried } = carryDecisions(
      [of(2, "accept"), of(3, "flip-sign"), of(4, "import-anyway"), excluded(2, OTHER)],
      review([]),
      new Map([
        [2, 2],
        [3, 3],
        [4, 4],
      ]),
      new Map([
        [FILE, review([2, 3, 4])],
        [OTHER, review([2], OTHER)],
      ]),
    );
    expect(carried.map((d) => (d.decision.kind === "row" ? d.decision.action : null))).toEqual([
      "accept",
      "flip-sign",
      "import-anyway",
    ]);
  });

  it("IMP-07@poc FR 10: a decision the new reading has nothing to decide on (the row is not in its checks) is not carried", () => {
    const { carried, lost } = carryDecisions(
      [excluded(2)],
      review([]),
      new Map([[2, 2]]),
      new Map([[FILE, review([])]]),
    );
    expect([carried.length, lost.map((x) => x.count)]).toEqual([0, [1]]);
  });

  it("IMP-07@poc FR 10: a row left out stays out when the new reading has it, though its checks do not list it", () => {
    const { carried, lost } = carryDecisions(
      [excluded(2)],
      review([]),
      new Map([[2, 3]]),
      new Map([[FILE, review([])]]),
      [event(3)],
    );
    expect([carried.map((d) => d.decision), lost]).toEqual([
      [expect.objectContaining({ kind: "row", row: 3, action: "exclude" })],
      [],
    ]);
  });
});

/** A reading of a file with several accounts: its accounts in file order, one row for each. */
function accountsReview(
  accounts: readonly (readonly [string, string | null])[],
  source: "column" | "wide" = "column",
): FileReview {
  const base = review([], FILE);
  return {
    ...base,
    accountId: null,
    checks: {
      ...base.checks,
      accounts: {
        source,
        unassigned: 0,
        accounts: accounts.map(([name, currency], i) => ({
          key: `a${i}`,
          name,
          source,
          currency,
          period: null,
          rowCount: 1,
        })),
      },
    } as StatementChecks,
  };
}

const chosen = (account: string, over: Record<string, unknown> = {}): Decided => ({
  slot: `file-account:${FILE}:${account}`,
  fileId: FILE,
  decision: {
    kind: "file-account",
    fileId: FILE,
    account,
    action: "existing",
    accountId: `00000000-0000-4000-8000-00000000000${Number(account.slice(1)) + 1}`,
    ...over,
  },
  decidedBy: FILE,
  decidedAt: AT,
});

describe("IMP-07@poc FR 10: account choices are carried only to the same account", () => {
  const carry = (before: FileReview, after: FileReview, decisions: readonly Decided[]) => {
    const out = carryDecisions(decisions, before, new Map(), new Map([[FILE, after]]));
    return {
      carried: out.carried.map((d) =>
        d.decision.kind === "file-account"
          ? [d.decision.account, d.decision.accountId ?? d.decision.action, d.slot.split(":").pop()]
          : [d.decision.kind],
      ),
      lost: out.lost,
    };
  };
  const two = accountsReview([
    ["Моно", "EUR"],
    ["Готівка", "UAH"],
  ]);
  const choices = [chosen("a0"), chosen("a1")];
  const [mono, cash] = choices.map((d) => (d.decision as { accountId: string }).accountId);

  it("IMP-07@poc FR 10: the same accounts — every choice is carried", () => {
    expect(carry(two, two, choices)).toEqual({
      carried: [
        ["a0", mono, "a0"],
        ["a1", cash, "a1"],
      ],
      lost: [],
    });
  });

  it("IMP-07@poc FR 10: the accounts in another order — each choice follows its own account, never its place", () => {
    const swapped = accountsReview([
      ["Готівка", "UAH"],
      ["Моно", "EUR"],
    ]);
    expect(carry(two, swapped, choices).carried).toEqual([
      ["a1", mono, "a1"],
      ["a0", cash, "a0"],
    ]);
  });

  it("IMP-07@poc FR 8: a renamed account, one split by currency and two of one name are not carried, and are named", () => {
    const renamed = accountsReview([
      ["Моно чорна", "EUR"],
      ["Готівка", "UAH"],
    ]);
    expect(carry(two, renamed, choices)).toEqual({
      carried: [["a1", cash, "a1"]],
      lost: [{ kind: "file-account", count: 1, accounts: [{ name: "Моно", currency: "EUR" }] }],
    });
    const split = carry(
      accountsReview([["Картка", null]]),
      accountsReview([
        ["Картка", "EUR"],
        ["Картка", "USD"],
      ]),
      [chosen("a0")],
    );
    expect([split.carried, split.lost[0]!.count]).toEqual([[], 1]);
    const twins = accountsReview([
      ["…1234", "EUR"],
      ["…1234", "EUR"],
    ]);
    expect(carry(twins, twins, choices).carried).toEqual([]);
    const one = accountsReview([["…1234", "EUR"]]);
    expect(carry(twins, one, choices).carried).toEqual([]);
    expect(carry(one, twins, [chosen("a0")]).carried).toEqual([]);
  });

  it("IMP-07@poc FR 10: accounts found another way, or gone, are not carried", () => {
    const wide = accountsReview(
      [
        ["Моно", "EUR"],
        ["Готівка", "UAH"],
      ],
      "wide",
    );
    expect(carry(two, wide, choices).carried).toEqual([]);
    expect(carry(two, review([]), choices).carried).toEqual([]);
  });

  it("IMP-07@poc FR 10: a merge is carried with both its accounts; the confirmation of a wide file only when every account is matched", () => {
    const merge = chosen("a1", { action: "merge", into: "a0", accountId: undefined });
    const swapped = accountsReview([
      ["Готівка", "UAH"],
      ["Моно", "EUR"],
    ]);
    const merged = carryDecisions([merge], two, new Map(), new Map([[FILE, swapped]])).carried[0]!.decision;
    expect(merged).toMatchObject({ account: "a0", into: "a1" });
    const confirm: Decided = {
      slot: `file-accounts-confirm:${FILE}`,
      fileId: FILE,
      decision: { kind: "file-accounts-confirm", fileId: FILE },
      decidedBy: FILE,
      decidedAt: AT,
    };
    const wide = accountsReview(
      [
        ["Моно", "EUR"],
        ["Готівка", "UAH"],
      ],
      "wide",
    );
    const fewer = accountsReview([["Моно", "EUR"]], "wide");
    expect(carry(wide, wide, [confirm]).carried).toEqual([["file-accounts-confirm"]]);
    expect(carry(wide, fewer, [confirm]).lost).toEqual([
      { kind: "file-accounts-confirm", count: 1, accounts: [] },
    ]);
  });

  it("IMP-07@poc FR 10: an account of the same name in another currency is another account", () => {
    const usd = accountsReview([
      ["Моно", "USD"],
      ["Готівка", "UAH"],
    ]);
    expect(carry(two, usd, choices)).toEqual({
      carried: [["a1", cash, "a1"]],
      lost: [{ kind: "file-account", count: 1, accounts: [{ name: "Моно", currency: "EUR" }] }],
    });
  });

  it("IMP-07@poc FR 10: the confirmation of a wide file is not carried when the new reading has one account more", () => {
    const confirm: Decided = {
      slot: `file-accounts-confirm:${FILE}`,
      fileId: FILE,
      decision: { kind: "file-accounts-confirm", fileId: FILE },
      decidedBy: FILE,
      decidedAt: AT,
    };
    const one = accountsReview([["Моно", "EUR"]], "wide");
    const more = accountsReview(
      [
        ["Моно", "EUR"],
        ["Готівка", "UAH"],
      ],
      "wide",
    );
    expect(carry(one, more, [confirm])).toEqual({
      carried: [],
      lost: [{ kind: "file-accounts-confirm", count: 1, accounts: [] }],
    });
  });

  it("IMP-07@poc FR 10: the file's one account is carried only while the file's currency is the same", () => {
    const unbound = (currency: string): FileReview => {
      const base = review([]);
      return { ...base, accountId: null, checks: { ...base.checks, currency } as StatementChecks };
    };
    const own = chosen("a0", { account: "own" });
    const stored: Decided = { ...own, slot: `file-account:${FILE}:own` };
    expect(carry(unbound("EUR"), unbound("EUR"), [stored]).lost).toEqual([]);
    expect(carry(unbound("EUR"), unbound("USD"), [stored])).toEqual({
      carried: [],
      lost: [{ kind: "file-account", count: 1, accounts: [] }],
    });
  });

  it("IMP-07@poc FR 8: a row now in another account, or in none, is «Змінено» though nothing else of it differs", () => {
    const old = [
      event(2, { account: "a0" }),
      event(3, { account: "a1" }),
      event(4, { account: "a0" }),
      event(5, { account: "a0" }),
    ];
    const fresh = [
      event(2, { account: "a0" }),
      event(3, { account: "a0" }),
      event(4, { account: "a1" }),
      event(5),
    ];
    const diff = reparseDiff(
      { events: old, analysis, review: two, decisions: choices },
      { events: fresh, analysis, review: two },
      new Map([[FILE, two]]),
    );
    expect([diff.changed, diff.added, diff.removed]).toEqual([3, 0, 0]);
    expect(diff.changes.map((c) => [c.before!.row, c.before!.account, c.after!.account])).toEqual([
      [3, "Готівка", "Моно"],
      [4, "Моно", "Готівка"],
      [5, "Моно", null],
    ]);
  });

  it("IMP-07@poc FR 10: an added currency the new reading no longer has drops that choice", () => {
    const added = chosen("a0", { addCurrencies: ["USD"] });
    expect(carry(two, two, [added]).lost).toEqual([
      { kind: "file-account", count: 1, accounts: [{ name: "Моно", currency: "EUR" }] },
    ]);
  });
});

describe("IMP-07@poc FR 8: the numbers of a wide file's rows", () => {
  const diffOf = (
    old: readonly StatementEvent[],
    was: FileReview,
    fresh: readonly StatementEvent[],
    is: FileReview,
  ) =>
    reparseDiff(
      { events: old, analysis, review: was, decisions: [] },
      { events: fresh, analysis, review: is },
      new Map([[FILE, is]]),
    );
  const wide = (n: number) =>
    accountsReview(
      ["Моно", "Готівка", "Сейф"].slice(0, n).map((name) => [name, "EUR"] as const),
      "wide",
    );

  it("IMP-07@poc FR 8: a wide file read with another number of account columns — one number is another line there, never one change", () => {
    const old = [event(5, { account: "a0", description: "Кава" })];
    const fresh = [event(5, { account: "a1", description: "Хліб" })];
    const other = diffOf(old, wide(2), fresh, wide(3));
    expect([other.changed, other.added, other.removed]).toEqual([0, 1, 1]);
    const alike = diffOf(old, wide(2), fresh, wide(2));
    expect([alike.changed, alike.added, alike.removed]).toEqual([1, 0, 0]);
  });

  it("IMP-07@poc FR 8: a list of accounts that only one reading has does not make every row «Змінено»", () => {
    const diff = diffOf(
      [event(2)],
      review([2]),
      [event(2, { account: "a0" })],
      accountsReview([
        ["Моно", "EUR"],
        ["Готівка", "EUR"],
      ]),
    );
    expect(diff.changed).toBe(0);
  });
});

describe("IMP-07@poc FR 8: whatever the apply would do otherwise is listed", () => {
  const diffOf = (
    old: readonly StatementEvent[],
    was: FileReview,
    fresh: readonly StatementEvent[],
    is: FileReview,
    decisions: readonly Decided[] = [],
  ) =>
    reparseDiff(
      { events: old, analysis, review: was, decisions },
      { events: fresh, analysis, review: is },
      new Map([[FILE, is]]),
    );
  const sides = (diff: ReturnType<typeof diffOf>) => diff.changes.map((c) => [c.before, c.after]);
  const unsure = (): FileReview => {
    const base = review([2]);
    const signs = { ...base.checks.signs, unconfirmed: [2] };
    return { ...base, checks: { ...base.checks, signs } as StatementChecks };
  };

  it("IMP-07@poc FR 8: a row that stays «помилка» for another reason is listed", () => {
    const diff = diffOf(
      [event(2, { flags: ["fee-unreadable"] })],
      review([2]),
      [event(2, { flags: ["fee-basis-unknown"] })],
      review([2]),
    );
    expect(sides(diff)).toMatchObject([
      [
        { state: "error", issueDetail: null },
        { state: "error", issueDetail: "fee-basis" },
      ],
    ]);
  });

  it("IMP-07@poc FR 8: a flipped sign that no longer applies changes the amount and is listed", () => {
    const flip: Decided = {
      slot: `group:${FILE}:review`,
      fileId: FILE,
      decision: { kind: "group", fileId: FILE, group: "review", action: "flip-sign" },
      decidedBy: FILE,
      decidedAt: AT,
    };
    const diff = diffOf([event(2)], unsure(), [event(2)], review([2]), [flip]);
    expect(sides(diff)).toMatchObject([[{ amount: "2" }, { amount: "-2.00" }]]);
    expect(diffOf([event(2)], unsure(), [event(2)], unsure(), [flip]).changed).toBe(0);
  });

  it("IMP-07@poc FR 8: a fee the new reading takes off the amount is listed", () => {
    const charged = event(2, { fee: { amount: "1.00", currency: "EUR" }, feeIncluded: false });
    const diff = diffOf([event(2)], review([2]), [charged], review([2]));
    expect(sides(diff)).toMatchObject([[{ amount: "-2.00" }, { amount: "-3" }]]);
  });

  it("IMP-07@poc FR 8: a row the bank now marks «Невдала» is not imported, and is listed", () => {
    const diff = diffOf([event(2)], review([2]), [event(2, { bankStatus: "failed" })], review([2]));
    expect(sides(diff)).toMatchObject([[{ state: "ok" }, { state: "excluded" }]]);
  });

  it("IMP-07@poc FR 8: a skipped account whose choice is lost — its row is no longer left out, and is listed", () => {
    const was = accountsReview([
      ["Моно", "EUR"],
      ["Готівка", "UAH"],
    ]);
    const is = accountsReview([
      ["Моно", "EUR"],
      ["Готівка", "USD"],
    ]);
    const events = [event(2, { account: "a1", currency: null, legs: [{ amount: "-2.00", currency: null }] })];
    const skip = chosen("a1", { action: "skip", accountId: undefined });
    const diff = diffOf(events, was, events, is, [skip]);
    expect(sides(diff)).toMatchObject([
      [
        { state: "excluded", currency: "UAH" },
        { state: "ok", currency: "USD" },
      ],
    ]);
  });

  it("IMP-02@main-flows FR 1: a row whose currency must be asked is not shown in the account's, decided or not", () => {
    const row = { account: "a1", currency: null, legs: [{ amount: "-2.00", currency: null }] };
    const [before, after] = [[event(2, row)], [event(2, { ...row, currencyAbsent: true })]];
    const accounts = { ...accountsReview([["Моно", "USD"]]), accountCurrency: "USD" };
    const key = accounts.checks.accounts!.accounts[0]!.key;
    const at = (events: StatementEvent[]) => events.map((e) => ({ ...e, account: key }));
    for (const decisions of [[], [chosen(key)]])
      expect(sides(diffOf(at(before), accounts, at(after), accounts, decisions))).toMatchObject([
        [
          { state: "ok", currency: "USD" },
          { state: "error", issue: "currency", currency: null },
        ],
      ]);
  });

  it("IMP-07@poc FR 8: a row takes the currency of the account the batch makes, also one of another file", () => {
    const made = (fileId: string, account: string, currency: string): Decided => ({
      ...chosen(account),
      slot: `file-account:${fileId}:${account}`,
      fileId,
      decision: { kind: "file-account", fileId, account, action: "create", name: "Нова", currency },
    });
    const other = {
      ...accountsReview([["Сейф", "UAH"]]),
      batchFileId: "00000000-0000-4000-8000-0000000000f9",
    };
    const mine = { ...accountsReview([["Моно", "EUR"]]), accountId: null, accountCurrency: null };
    const bare = event(2, { account: "a0", currency: null, legs: [{ amount: "-2.00", currency: null }] });
    const shown = (decisions: readonly Decided[]) =>
      reparseDiff(
        { events: [bare], analysis, review: mine, decisions },
        { events: [{ ...bare, counterparty: "ТОВ «Вигадка»" }], analysis, review: mine },
        new Map([mine, other].map((f) => [f.batchFileId, f])),
      ).changes.map((c) => [c.before?.currency, c.before?.state, c.after?.currency, c.after?.state]);
    expect(shown([made(FILE, "a0", "USD")])).toEqual([["USD", "ok", "USD", "ok"]]);
    const accountId = createdAccountId(other.batchId, other.batchFileId, "a0", other.checks.accounts);
    expect(shown([made(other.batchFileId, "a0", "UAH"), chosen("a0", { accountId })])).toEqual([
      ["UAH", "ok", "UAH", "ok"],
    ]);
  });

  it("IMP-07@poc FR 8: a list of accounts gone from a bound file — the rows that now go to its account are listed", () => {
    const listed = { ...accountsReview([["Моно", "EUR"]]), accountId: review([]).accountId };
    const events = [event(2, { account: "a0" })];
    const diff = diffOf(events, listed, [event(2)], review([2]), [chosen("a0")]);
    expect(sides(diff)).toMatchObject([[{ account: "Моно" }, { account: null }]]);
  });

  it("IMP-07@poc FR 8: a chosen reading of an amount that no longer applies changes the amount and is listed", () => {
    const two = [
      { decimal: ".", value: "1.234" },
      { decimal: ",", value: "1234" },
    ];
    const asked = review([2]);
    const question = { kind: "amount", row: 2, column: 2, text: "-1.234", readings: two };
    const was = {
      ...asked,
      checks: { ...asked.checks, clarifications: [question] } as unknown as StatementChecks,
    };
    const read: Decided = {
      slot: `reading:${FILE}:2`,
      fileId: FILE,
      decision: { kind: "reading", fileId: FILE, row: 2, value: "1234", applyToFile: false, decimal: "," },
      decidedBy: FILE,
      decidedAt: AT,
    };
    const events = [event(2, { legs: [{ amount: "-1.23", currency: "EUR" }] })];
    const diff = diffOf(events, was, events, review([2]), [read]);
    expect(sides(diff)).toMatchObject([[{ amount: "-1234" }, { amount: "-1.23" }]]);
  });
});
