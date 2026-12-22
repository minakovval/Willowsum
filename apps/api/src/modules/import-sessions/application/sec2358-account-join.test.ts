import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { formKey, joinFiles, judgeFiles } from "./account-join.ts";
import type { Decided, FileReview } from "./review.ts";

/** IMP-08@main-flows FR 21, security review of #2358: false «proven» joins. Pure; synthetic checks. */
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

const failed = (r: FileReview, kind: string): FileReview =>
  ({ ...r, checks: { ...r.checks, controls: [{ kind, status: "mismatch" }] } }) as unknown as FileReview;
const only = (reviews: readonly FileReview[], decisions: readonly Decided[] = []) => {
  const groups = join(reviews, decisions);
  expect(groups).toHaveLength(1);
  return groups[0]!;
};

describe("IMP-08@main-flows FR 21: a false proof is never given (security review of #2358)", () => {
  it("IMP-08@main-flows FR 21: files the person joined in two currencies are not proven", () => {
    expect(judgeFiles([review(1, jan), review(2, { ...feb, currency: "PLN" })]).status).toBe("offered");
  });

  it("IMP-08@main-flows FR 21: files the person joined with two card numbers are not proven", () => {
    const files = [review(1, { ...jan, mask: "…1111" }), review(2, { ...feb, mask: "…2222" })];
    expect(judgeFiles(files).status).toBe("offered");
  });

  it("IMP-08@main-flows FR 21: files of two different banks are never proven", () => {
    const files = [review(1, jan), review(2, { ...feb, bank: "Інший Банк" })];
    expect(judgeFiles(files)).toMatchObject({ status: "offered", reasons: ["bank-mismatch"] });
  });

  it("IMP-08@main-flows FR 21: operations outside the declared period — the period proves nothing", () => {
    expect(only([failed(review(1, jan), "period"), review(2, feb)])).toMatchObject({
      status: "offered",
      reasons: ["period-unknown"],
    });
  });

  it("IMP-08@main-flows FR 21: a period printed backwards proves nothing", () => {
    const backwards = { ...feb, start: "2026-02-28", end: "2026-02-01" };
    expect(only([review(1, jan), review(2, backwards)]).status).toBe("offered");
  });

  it.each(["balance-chain", "balance-equation", "opening-balance", "closing-balance"])(
    "IMP-08@main-flows FR 21: a failed %s makes every balance of the file unknown",
    (kind) => {
      expect(only([failed(review(1, jan), kind), review(2, feb)]).reasons).toEqual(["balance-unknown"]);
      expect(only([review(1, jan), failed(review(2, feb), kind)]).reasons).toEqual(["balance-unknown"]);
      const repeated = { ...feb, start: "2026-01-31", opening: "300.00" };
      const earlier = failed(review(1, { ...jan, beforeLastDay: "300.00" }), kind);
      expect(only([earlier, review(2, repeated)]).reasons).toEqual(["balance-unknown"]);
    },
  );

  it("IMP-08@main-flows FR 21: balances are compared exactly, not as floats", () => {
    const earlier = { ...jan, closing: "90071992547409930.01" };
    const later = { ...feb, opening: "90071992547409930.02" };
    expect(only([review(1, earlier), review(2, later)]).reasons).toEqual(["balance-mismatch"]);
  });

  it("IMP-08@main-flows FR 21: a file inside another's period hides no days and no balance", () => {
    const inside = { start: "2026-01-05", end: "2026-01-10", opening: "120.00", closing: "130.00" };
    expect(only([review(1, jan), review(2, inside), review(3, feb)])).toMatchObject({
      status: "offered",
      reasons: ["overlap"],
      gaps: [],
    });
  });

  it("IMP-08@main-flows FR 21: of two files ending on one day the later-starting one is followed", () => {
    const lastDay = {
      start: "2026-01-31",
      end: "2026-01-31",
      opening: "300.00",
      closing: "240.00",
      firstDayAmounts: ["-50.00", "-10.00"],
    };
    const next = { ...feb, opening: "240.00" };
    const earlier = { ...jan, beforeLastDay: "300.00", lastDayAmounts: ["-50.00"] };
    const files = [review(1, earlier), review(2, lastDay), review(3, next)];
    expect(only(files).status).toBe("proven");
    files[2] = review(3, feb);
    expect(only(files).reasons).toEqual(["balance-mismatch"]);
  });

  it("IMP-08@main-flows FR 21: a repeated border day is proven by the balance before it, never by the one after it", () => {
    const earlier = { ...jan, beforeLastDay: "300.00", lastDayAmounts: ["-50.00"] };
    const later = { ...feb, start: "2026-01-31", firstDayAmounts: ["-50.00"] };
    expect(only([review(1, earlier), review(2, { ...later, opening: "300.00" })]).status).toBe("proven");
    // The same day again, yet opened with the balance that already has it: the day would count twice.
    expect(only([review(1, earlier), review(2, { ...later, opening: "250.00" })])).toMatchObject({
      status: "offered",
      reasons: ["balance-mismatch"],
    });
  });

  it("IMP-08@main-flows FR 21: a shared border day whose operations are not known proves nothing", () => {
    const later = { ...feb, start: "2026-01-31" };
    const unknown = { status: "offered", reasons: ["balance-unknown"] };
    const lastDay = { beforeLastDay: "300.00", lastDayAmounts: ["-50.00"] };
    expect(only([review(1, { ...jan, ...lastDay }), review(2, later)])).toMatchObject(unknown);
    expect(only([review(1, jan), review(2, { ...later, firstDayAmounts: ["-50.00"] })])).toMatchObject(
      unknown,
    );
  });

  it("IMP-08@main-flows FR 21: a file without a number joins neither of two cards", () => {
    const cards = [
      review(1, { ...jan, mask: "…1111" }),
      review(2, feb),
      review(3, { ...feb, mask: "…2222" }),
    ];
    expect(join(cards)).toEqual([]);
  });

  it("IMP-08@main-flows FR 21: a multi-currency file is in no group", () => {
    const r = review(1, jan);
    const multi = { ...r, checks: { ...r.checks, currencies: ["EUR", "PLN"] } } as FileReview;
    expect(join([multi, review(2, feb)])).toEqual([]);
  });

  it("IMP-08@main-flows FR 21: the file another one was put into is not regrouped; another key's decision does not count", () => {
    const decision = (d: object) =>
      ({ slot: "s", decision: { kind: "file-account", ...d } }) as unknown as Decided;
    const into = decision({ fileId: id(3), account: "own", action: "merge", intoFile: id(1) });
    expect(join([review(1, jan), review(2, feb)], [into])).toEqual([]);
    const other = decision({ fileId: id(1), account: "a-column-value", action: "create" });
    expect(only([review(1, jan), review(2, feb)], [other]).status).toBe("proven");
  });

  it("IMP-08@main-flows FR 21: the form is both the columns and the header", () => {
    const form = formKey({ columns: ["date", "amount"], header: ["Дата", "Сума"] });
    expect(formKey({ columns: ["date", "amount"], header: ["Дата", "Оборот"] })).not.toBe(form);
    expect(formKey({ columns: ["date", "balance"], header: ["Дата", "Сума"] })).not.toBe(form);
  });
});
