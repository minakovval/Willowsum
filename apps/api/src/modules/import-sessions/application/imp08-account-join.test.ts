import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { joinFiles } from "./account-join.ts";
import type { Decided, FileReview } from "./review.ts";

/** IMP-08@main-flows FR 21 (and its criteria AC51–56): which files of a batch are one account. Pure; synthetic checks. */
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;

interface Figures {
  readonly start: string | null;
  readonly end: string | null;
  readonly opening: string | null;
  readonly closing: string | null;
  readonly beforeLastDay?: string | null;
  readonly firstDayAmounts?: readonly string[];
  readonly lastDayAmounts?: readonly string[];
  readonly bank?: string | null;
  readonly mask?: string | null;
  readonly currency?: string | null;
  readonly broken?: boolean;
  readonly closingEntered?: true;
}

const review = (n: number, f: Figures, over: Partial<FileReview> = {}): FileReview => {
  const currency = f.currency === undefined ? "EUR" : f.currency;
  return {
    batchFileId: id(n),
    batchId: id(99),
    accountId: null,
    checks: {
      currency,
      currencies: currency ? [currency] : [],
      controls: f.broken ? [{ kind: "balance-chain", status: "mismatch" }] : [],
      bounds: {
        start: f.start,
        end: f.end,
        opening: f.opening,
        closing: f.closing,
        currency,
        ...(f.beforeLastDay === undefined ? {} : { beforeLastDay: f.beforeLastDay }),
        firstDayAmounts: f.firstDayAmounts,
        lastDayAmounts: f.lastDayAmounts,
        ...(f.closingEntered && { closingEntered: f.closingEntered }),
      },
      detected: {
        bank: f.bank === undefined ? "Приклад Банк" : f.bank,
        mask: f.mask ?? null,
        currency,
        bankInDirectory: false,
      },
    } as unknown as StatementChecks,
    ...over,
  } as unknown as FileReview;
};

const forms = (reviews: readonly FileReview[]) => new Map(reviews.map((r) => [r.batchFileId, "form"]));
const join = (reviews: readonly FileReview[], decisions: readonly Decided[] = []) =>
  joinFiles(reviews, decisions, forms(reviews));

const jan: Figures = { start: "2026-01-01", end: "2026-01-31", opening: "100.00", closing: "250.00" };
const feb: Figures = { start: "2026-02-01", end: "2026-02-28", opening: "250.00", closing: "180.00" };

describe("IMP-08@main-flows FR 21: files of one account", () => {
  it("IMP-08@main-flows AC51: the closing balance of one file is the opening of the next — one proven group in period order", () => {
    expect(join([review(2, feb), review(1, jan)])).toEqual([
      { fileIds: [id(1), id(2)], status: "proven", reasons: [], gaps: [], repeatedRows: 0 },
    ]);
  });

  it("IMP-08@main-flows FR 21: 11 yearly files in any order of upload are one group", () => {
    const years = Array.from({ length: 11 }, (_, i) =>
      review(i + 1, {
        start: `${2015 + i}-01-01`,
        end: `${2015 + i}-12-31`,
        opening: `${1000 + i * 10}.00`,
        closing: `${1010 + i * 10}.00`,
      }),
    );
    const shuffled = [7, 0, 10, 3, 5, 1, 9, 2, 8, 4, 6].map((i) => years[i]!);
    const [group, ...rest] = join(shuffled);
    expect(rest).toEqual([]);
    expect(group!.status).toBe("proven");
    expect(group!.fileIds).toEqual(years.map((r) => r.batchFileId));
  });

  it("IMP-08@main-flows AC52: the later file repeats the earlier one's last day — the balance before that day proves it", () => {
    const later: Figures = { start: "2026-01-31", end: "2026-02-28", opening: "300.00", closing: "180.00" };
    const earlier: Figures = { ...jan, beforeLastDay: "300.00", lastDayAmounts: ["-50.00"] };
    expect(join([review(1, earlier), review(2, { ...later, firstDayAmounts: ["-50.00"] })])[0]!.status).toBe(
      "proven",
    );
    // Another operation on that day: nothing is repeated, so the person is asked.
    expect(join([review(1, earlier), review(2, { ...later, firstDayAmounts: ["-20.00"] })])[0]).toMatchObject(
      {
        status: "offered",
        reasons: ["balance-mismatch"],
      },
    );
    // Two operations of the same amount need two: one present once repeats only a part of the day.
    const twice: Figures = { ...earlier, beforeLastDay: "350.00", lastDayAmounts: ["-50.00", "-50.00"] };
    const again = { ...later, opening: "350.00" };
    expect(join([review(1, twice), review(2, { ...again, firstDayAmounts: ["-50.00"] })])[0]).toMatchObject({
      status: "offered",
      reasons: ["balance-mismatch"],
    });
    expect(
      join([review(1, twice), review(2, { ...again, firstDayAmounts: ["-50.00", "-7.00", "-50.00"] })])[0]!
        .status,
    ).toBe("proven");
    // Checks recorded before the field: not known, so the person is asked.
    expect(join([review(1, jan), review(2, later)])[0]!.reasons).toEqual(["balance-mismatch"]);
    // Without the repeat the balance before the day proves nothing.
    expect(
      join([review(1, { ...jan, beforeLastDay: "300.00" }), review(2, { ...later, start: "2026-02-01" })])[0],
    ).toMatchObject({ status: "offered", reasons: ["balance-mismatch"] });
  });

  it("IMP-08@main-flows AC53: balances that disagree are only offered, with the reason", () => {
    expect(join([review(1, jan), review(2, { ...feb, opening: "251.00" })])[0]).toMatchObject({
      status: "offered",
      reasons: ["balance-mismatch"],
    });
  });

  it("ENG-07@engine FR 12: a closing balance the person typed does not prove two files are one account", () => {
    expect(join([review(1, { ...jan, closingEntered: true }), review(2, feb)])[0]!.status).not.toBe("proven");
  });

  it("IMP-08@main-flows AC54: an overlap longer than the border day is only offered, with the reason", () => {
    expect(join([review(1, jan), review(2, { ...feb, start: "2026-01-30" })])[0]).toMatchObject({
      status: "offered",
      reasons: ["overlap"],
    });
  });

  it("IMP-08@main-flows AC56: days no file covers are a gap, and an agreeing balance still proves the group", () => {
    const later = { ...feb, start: "2026-02-10" };
    expect(join([review(1, jan), review(2, later)])[0]).toMatchObject({
      status: "proven",
      gaps: [{ from: "2026-02-01", to: "2026-02-09" }],
    });
  });

  it("IMP-08@main-flows FR 21: an unknown currency, bank or balance is only offered", () => {
    const unknownCurrency = join([
      review(1, { ...jan, currency: null }),
      review(2, { ...feb, currency: null }),
    ]);
    expect(unknownCurrency[0]!.reasons).toEqual(["currency-unknown"]);
    expect(join([review(1, { ...jan, bank: null }), review(2, { ...feb, bank: null })])[0]!.reasons).toEqual([
      "bank-unknown",
    ]);
    expect(join([review(1, { ...jan, closing: null }), review(2, feb)])[0]!.reasons).toEqual([
      "balance-unknown",
    ]);
    expect(join([review(1, { ...jan, start: null, end: null }), review(2, feb)])[0]!.reasons).toContain(
      "period-unknown",
    );
  });

  it("IMP-08@main-flows FR 21: a broken chain inside a file makes its ends prove nothing", () => {
    expect(join([review(1, { ...jan, broken: true }), review(2, feb)])[0]).toMatchObject({
      status: "offered",
      reasons: ["balance-unknown"],
    });
  });

  it("IMP-08@main-flows FR 21: balances agreeing only at zero are no proof", () => {
    const empty = { opening: "0.00", closing: "0.00" };
    expect(join([review(1, { ...jan, ...empty }), review(2, { ...feb, ...empty })])[0]).toMatchObject({
      status: "offered",
      reasons: ["zero-balance"],
    });
  });

  it("IMP-08@main-flows FR 21: two cards, two currencies, two banks or two forms are never one account", () => {
    expect(join([review(1, { ...jan, mask: "…1111" }), review(2, { ...feb, mask: "…2222" })])).toEqual([]);
    expect(join([review(1, jan), review(2, { ...feb, currency: "PLN" })])).toEqual([]);
    expect(join([review(1, jan), review(2, { ...feb, bank: "Інший Банк" })])).toEqual([]);
    const two = [review(1, jan), review(2, feb)];
    expect(
      joinFiles(
        two,
        [],
        new Map([
          [id(1), "a"],
          [id(2), "b"],
        ]),
      ),
    ).toEqual([]);
    expect(joinFiles(two, [], new Map())).toEqual([]);
  });

  it("IMP-08@main-flows FR 21: a bound file, a file with several accounts and a decided file are never grouped", () => {
    const bound = review(1, jan, { accountId: id(50) });
    expect(join([bound, review(2, feb)])).toEqual([]);
    const several = review(1, jan);
    const withAccounts = {
      ...several,
      checks: { ...several.checks, accounts: { source: "column", accounts: [], unassigned: 0 } },
    } as FileReview;
    expect(join([withAccounts, review(2, feb)])).toEqual([]);
    const decided = {
      slot: `file-account:${id(1)}:own`,
      decision: { kind: "file-account", fileId: id(1), account: "own", action: "create" },
    } as unknown as Decided;
    expect(join([review(1, jan), review(2, feb)], [decided])).toEqual([]);
  });
});
