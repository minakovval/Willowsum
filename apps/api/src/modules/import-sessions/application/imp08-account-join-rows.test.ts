import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { accountRows } from "./account-rows.ts";
import { slotOf, type Decided, type DecisionInput, type FileReview, type StoredDecision } from "./review.ts";

/** IMP-08@main-flows FR 21 (AC51, AC53, AC55): the rows of «Рахунки» for files of one account. Synthetic checks. */
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const BATCH = id(9);
const MINE = "00000000-0000-4000-8000-0000000000a1";

const review = (
  n: number,
  [start, end]: [string, string],
  [opening, closing]: [string | null, string | null],
  accountId: string | null = null,
): FileReview =>
  ({
    batchFileId: id(n),
    batchId: BATCH,
    accountId,
    accountCurrency: null,
    suggestedAccountId: null,
    checks: {
      currency: "EUR",
      currencies: ["EUR"],
      controls: [],
      bounds: { start, end, opening, closing, currency: "EUR" },
      account: { status: "match", reasons: [] },
      detected: { bank: "Приклад Банк", mask: "…4417", currency: "EUR", bankInDirectory: false },
    } as unknown as StatementChecks,
  }) as unknown as FileReview;

const jan = review(1, ["2026-01-01", "2026-01-31"], ["100.00", "250.00"]);
const feb = review(2, ["2026-02-01", "2026-02-28"], ["250.00", "180.00"]);
const mar = review(3, ["2026-03-01", "2026-03-31"], ["180.00", "90.00"]);
const forms = new Map([1, 2, 3].map((n) => [id(n), "form"]));

const stored = (d: DecisionInput): Decided => ({
  slot: slotOf(d),
  fileId: d.fileId,
  decision: d as StoredDecision,
  decidedBy: id(8),
  decidedAt: new Date(0),
});
const own = (n: number, more: object): Decided =>
  stored({ kind: "file-account", fileId: id(n), account: "own", ...more } as DecisionInput);
const into = (n: number, target: number) => own(n, { action: "merge", intoFile: id(target) });
const create = (n: number) => own(n, { action: "create", name: "Рахунок", currency: "EUR" });

describe("IMP-08@main-flows FR 21: the rows of files of one account", () => {
  it("IMP-08@main-flows AC51: a proven group is one row of all parts, the whole period, the last file's balance and a name", () => {
    const rows = accountRows([mar, jan, feb], [], forms);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      parts: [1, 2, 3].map((n) => ({ fileId: id(n), key: null })),
      period: { from: "2026-01-01", to: "2026-03-31" },
      currencies: ["EUR"],
      decision: null,
      suggestedBalance: { amount: "90.00", date: "2026-03-31" },
      joined: { status: "proven", reasons: [], gaps: [] },
      offer: null,
      suggestedName: "Приклад Банк ··4417 EUR",
    });
  });

  it("IMP-08@main-flows FR 7, FR 21: a balance in another currency than the one chosen on the first file is not offered", () => {
    const chosen = (currency: string | null) =>
      stored({
        kind: "account-currency",
        fileId: id(1),
        account: "own",
        currency,
        multiCurrency: currency === null,
      });
    const balance = (decisions: Decided[]) => {
      const rows = accountRows([jan, feb], decisions, forms);
      expect(rows).toHaveLength(1);
      return rows[0]!.suggestedBalance;
    };
    expect(balance([chosen("UAH")])).toBeNull();
    expect(balance([chosen("UAH"), create(1), into(2, 1)])).toBeNull();
    expect(balance([chosen("EUR")])).toMatchObject({ amount: "180.00" });
    expect(balance([chosen(null)])).toMatchObject({ amount: "180.00" });
  });

  it("IMP-08@main-flows AC53: an offered group keeps separate rows, each with the offer and its reason", () => {
    const other = review(2, ["2026-02-01", "2026-02-28"], ["251.00", "180.00"]);
    const rows = accountRows([jan, other], [], forms);
    expect(rows.map((r) => r.joined)).toEqual([null, null]);
    expect(rows.map((r) => r.offer)).toEqual(
      [1, 2].map(() => ({ fileIds: [id(1), id(2)], reasons: ["balance-mismatch"] })),
    );
  });

  it("IMP-08@main-flows AC55: «Розділити» — each file with a decision of its own has a row of its own", () => {
    const rows = accountRows([jan, feb, mar], [create(1), create(2), create(3)], forms);
    expect(rows.map((r) => [r.parts.length, r.joined, r.offer])).toEqual(
      [1, 2, 3].map(() => [1, null, null]),
    );
  });

  it("IMP-08@main-flows FR 21: files put into another are its row, the target first, with its decision", () => {
    const rows = accountRows([jan, feb, mar], [create(2), into(1, 2), into(3, 2)], forms);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      parts: [2, 1, 3].map((n) => ({ fileId: id(n), key: null })),
      decision: "create",
      name: "Рахунок",
      balanceMissing: true,
      joined: { status: "proven", reasons: [] },
      suggestedBalance: { amount: "90.00" },
    });
  });

  it.each([
    ["currency-mismatch", { currency: "PLN" }],
    ["number-mismatch", { detected: { bank: "Приклад Банк", mask: "…2222" } }],
    ["bank-mismatch", { detected: { bank: "Інший Банк", mask: "…4417" } }],
  ])("IMP-08@main-flows FR 21: a row the person joined carries why it is not proven — %s", (reason, over) => {
    const other = { ...feb, checks: { ...feb.checks, ...over } } as FileReview;
    const rows = accountRows([jan, other], [create(1), into(2, 1)], forms);
    expect(rows.map((r) => r.joined)).toEqual([{ status: "offered", reasons: [reason], gaps: [] }]);
  });

  it("IMP-08@main-flows FR 21: a target that became the space's account leaves the merged file undecided on its own row", () => {
    const rows = accountRows(
      [jan, feb],
      [own(1, { action: "existing", accountId: MINE }), into(2, 1)],
      forms,
    );
    expect(rows.map((r) => r.decision)).toEqual(["existing", null]);
  });

  it("IMP-08@main-flows FR 21: the same space account from several files offers the latest file's balance, or none", () => {
    const bound = (f: FileReview): FileReview => ({ ...f, accountId: MINE });
    expect(accountRows([bound(feb), bound(mar), bound(jan)], [], forms)[0]!.suggestedBalance).toMatchObject({
      amount: "90.00",
      date: "2026-03-31",
    });
    const silent = bound(review(3, ["2026-03-01", "2026-03-31"], ["180.00", null]));
    expect(accountRows([bound(jan), silent], [], forms)[0]!.suggestedBalance).toBeNull();
  });

  const previously = (f: FileReview, accountId: string | null): FileReview =>
    accountId === null
      ? f
      : ({ ...f, checks: { ...f.checks, previousAccounts: [{ key: "own", accountId }] } } as FileReview);

  it.each([
    ["a later file", [null, MINE, null], MINE],
    ["two files of the same one", [MINE, null, MINE], MINE],
    ["two different accounts", [MINE, MINE.replace("a1", "a2"), null], null],
    ["two different accounts and the first again", [MINE, MINE.replace("a1", "a2"), MINE], null],
  ])(
    "IMP-08@main-flows FR 21: the joined row carries the one earlier account its files name — %s",
    (_, named, expected) => {
      const files = [jan, feb, mar].map((f, i) => previously(f, named[i]!));
      const rows = accountRows(files, [], forms);
      expect(rows.map((r) => r.previousAccountId)).toEqual([expected]);
    },
  );

  const skip = (n: number) => own(n, { action: "skip" });
  const existing = (n: number) => own(n, { action: "existing", accountId: MINE });

  it("IMP-08@main-flows FR 21: a proven row skipped as a whole stays one skipped row", () => {
    const rows = accountRows([mar, jan, feb], [skip(1), skip(2), skip(3)], forms);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      parts: [1, 2, 3].map((n) => ({ fileId: id(n), key: null })),
      decision: "skip",
      accountId: null,
      joined: { status: "proven", reasons: [], gaps: [] },
      offer: null,
    });
  });

  it("IMP-08@main-flows FR 21: a skipped file of a proven group whose others are not skipped has its own row", () => {
    const rows = accountRows([jan, feb, mar], [skip(1)], forms);
    expect(rows.map((r) => [r.parts.length, r.decision])).toEqual([
      [1, "skip"],
      [2, null],
    ]);
  });

  it("IMP-08@main-flows FR 21: skipped files without the proof stay separate rows", () => {
    const other = review(2, ["2026-02-01", "2026-02-28"], ["251.00", "180.00"]);
    const rows = accountRows([jan, other], [skip(1), skip(2)], forms);
    expect(rows.map((r) => [r.parts.length, r.joined])).toEqual([
      [1, null],
      [1, null],
    ]);
  });

  it("IMP-08@main-flows FR 21: proven files that go to one existing account are one joined row in the order of their periods", () => {
    const rows = accountRows([mar, jan, feb], [existing(1), existing(2), existing(3)], forms);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      parts: [1, 2, 3].map((n) => ({ fileId: id(n), key: null })),
      decision: "existing",
      accountId: MINE,
      joined: { status: "proven", reasons: [], gaps: [] },
      suggestedBalance: { amount: "90.00" },
    });
  });

  it.each([
    ["the balances disagree", review(2, ["2026-02-01", "2026-02-28"], ["251.00", "180.00"]), forms],
    ["the periods overlap", review(2, ["2026-01-15", "2026-02-28"], ["250.00", "180.00"]), forms],
    ["the form differs", feb, new Map([...forms, [id(2), "other"]])],
    ["the form is not known", feb, new Map([[id(1), "form"]])],
    [
      "a file is bound to the account",
      review(2, ["2026-02-01", "2026-02-28"], ["250.00", "180.00"], MINE),
      forms,
    ],
  ])(
    "IMP-08@main-flows FR 21: files that only share an account are not called joined — %s",
    (_, other, f) => {
      const rows = accountRows([jan, other], [existing(1), existing(2)], f);
      expect(rows.map((r) => [r.parts.length, r.joined])).toEqual([[2, null]]);
    },
  );
});
