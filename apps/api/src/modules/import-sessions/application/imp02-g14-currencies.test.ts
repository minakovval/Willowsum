import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { accountRowSchema } from "../adapters/http/routes.ts";
import { accountRows } from "./account-rows.ts";
import { currenciesToAdd } from "./apply.ts";
import { maskedChecks } from "./decisions.ts";
import { ADD_CURRENCIES_MAX, type Decided, type FileReview } from "./review.ts";

/** IMP-02@main-flows FR 1, FR 3, AC1 (G14): the currencies of an account's rows on the step «Рахунки». Pure; synthetic checks. */
const FILE = "00000000-0000-4000-8000-000000000001";
const FILE2 = "00000000-0000-4000-8000-000000000002";
const MINE = "00000000-0000-4000-8000-0000000000a1";

const review = (batchFileId: string, checks: Record<string, unknown>, accountId: string | null = null) =>
  ({
    batchFileId,
    batchId: "00000000-0000-4000-8000-0000000000b1",
    accountId,
    accountCurrency: null,
    suggestedAccountId: null,
    checks: {
      currency: null,
      bounds: { start: null, end: null, opening: null, closing: null, currency: null },
      account: { status: "match", reasons: [] },
      signs: { rows: [], unconfirmed: [], card: null },
      clarifications: [],
      flags: [],
      ...checks,
    } as unknown as StatementChecks,
  }) as unknown as FileReview;

describe("IMP-02@main-flows G14: the currencies of an account's rows", () => {
  it("IMP-02@main-flows AC1: a statement with EUR and PLN rows is one row that lists «EUR, PLN»", () => {
    const [row] = accountRows([review(FILE, { currencies: ["EUR", "PLN"] })], []);
    expect(row!.currencies).toEqual(["EUR", "PLN"]);
  });

  it("IMP-02@main-flows FR 1: checks recorded before the list (one currency, or none) give that currency or an empty list", () => {
    expect(accountRows([review(FILE, { currency: "UAH" })], [])[0]!.currencies).toEqual(["UAH"]);
    expect(accountRows([review(FILE, {})], [])[0]!.currencies).toEqual([]);
  });

  it("IMP-02@main-flows FR 3: the same space account of two files is one row with the currencies of both, each once, sorted", () => {
    const rows = accountRows(
      [
        review(FILE, { currencies: ["EUR", "GBP"] }, MINE),
        review(FILE2, { currencies: ["EUR", "PLN"] }, MINE),
      ],
      [],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.currencies).toEqual(["EUR", "GBP", "PLN"]);
  });

  it("IMP-02@main-flows FR 1: an account of a file with several accounts lists its own currency", () => {
    const acc = (key: string, currency: string | null) => ({
      key,
      name: key,
      source: "column" as const,
      currency,
      period: null,
      rowCount: 1,
    });
    const rows = accountRows(
      [
        review(FILE, {
          accounts: { source: "column", accounts: [acc("a0", "EUR"), acc("a1", null)], unassigned: 0 },
        }),
      ],
      [],
    );
    expect(rows.map((r) => r.currencies)).toEqual([["EUR"], []]);
  });

  it("IMP-02@main-flows FR 1: the boundary keeps the currencies as codes only — each once, sorted, no text of a worker", () => {
    const kept = (currencies: unknown) =>
      (
        maskedChecks({
          currency: null,
          account: { status: "match", reasons: [] },
          flags: [],
          currencies,
        } as unknown as StatementChecks) as {
          currencies?: readonly string[];
        }
      ).currencies;
    expect(kept(["PLN", "EUR", "EUR", "4111 1111 1111 1234", "eur", 5, null])).toEqual(["EUR", "PLN"]);
    expect(kept("EUR")).toBeUndefined();
    expect(kept([])).toBeUndefined();
    expect(
      kept(
        Array.from({ length: 30 }, (_, i) => `AB${String.fromCharCode(65 + (i % 26))}${i > 25 ? "X" : ""}`),
      )!.length,
    ).toBeLessThanOrEqual(20);
  });

  it("IMP-02@main-flows FR 1: a value that only prints as a code (a nested list, an object) is not kept", () => {
    const kept = (currencies: unknown) =>
      (
        maskedChecks({
          currency: null,
          account: { status: "match", reasons: [] },
          flags: [],
          currencies,
        } as unknown as StatementChecks) as { currencies?: readonly string[] }
      ).currencies;
    expect(kept([["EUR"], { toString: () => "PLN" }])).toBeUndefined();
  });

  it("IMP-02@main-flows FR 3: the union of one space account's files is cut to the route's 20 codes, so the step's GET is not refused", () => {
    const codes = (from: number) =>
      Array.from({ length: ADD_CURRENCIES_MAX }, (_, i) => {
        const n = from + i;
        return `X${String.fromCharCode(65 + Math.floor(n / 26))}${String.fromCharCode(65 + (n % 26))}`;
      });
    const rows = accountRows(
      [
        review(FILE, { currencies: codes(0) }, MINE),
        review(FILE2, { currencies: codes(ADD_CURRENCIES_MAX) }, MINE),
      ],
      [],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.currencies).toHaveLength(ADD_CURRENCIES_MAX);
    // The route's response schema allows at most 20 codes (accountRowSchema.shape.currencies).
    expect(accountRowSchema.shape.currencies.safeParse(rows[0]!.currencies).success).toBe(true);
  });

  it("IMP-02@main-flows FR 3: two files of one space account, each adding 20 different codes, give exactly 20 in addCurrencies, so the step's GET is not refused", () => {
    const codes = (from: number) =>
      Array.from({ length: ADD_CURRENCIES_MAX }, (_, i) => {
        const n = from + i;
        return `X${String.fromCharCode(65 + Math.floor(n / 26))}${String.fromCharCode(65 + (n % 26))}`;
      });
    const decided = (fileId: string, addCurrencies: string[]): Decided =>
      ({
        slot: `file-account:${fileId}:own`,
        fileId,
        decision: {
          kind: "file-account",
          fileId,
          account: "own",
          action: "existing",
          accountId: MINE,
          addCurrencies,
        },
        decidedBy: "u",
        decidedAt: new Date("2026-01-01T00:00:00Z"),
      }) as unknown as Decided;
    const rows = accountRows(
      [review(FILE, {}, MINE), review(FILE2, {}, MINE)],
      [decided(FILE, codes(0)), decided(FILE2, codes(ADD_CURRENCIES_MAX))],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.addCurrencies).toHaveLength(ADD_CURRENCIES_MAX);
    expect(accountRowSchema.shape.addCurrencies.safeParse(rows[0]!.addCurrencies).success).toBe(true);
  });

  it("IMP-02@main-flows FR 3: the step's row shows the same currencies the apply adds (the alphabetical cut of 20)", () => {
    const codes = (from: number) =>
      Array.from({ length: ADD_CURRENCIES_MAX }, (_, i) => {
        const n = from + i;
        return `X${String.fromCharCode(65 + Math.floor(n / 26))}${String.fromCharCode(65 + (n % 26))}`;
      });
    const decided = (fileId: string, addCurrencies: string[]): Decided =>
      ({
        slot: `file-account:${fileId}:own`,
        fileId,
        decision: {
          kind: "file-account",
          fileId,
          account: "own",
          action: "existing",
          accountId: MINE,
          addCurrencies,
        },
        decidedBy: "u",
        decidedAt: new Date("2026-01-01T00:00:00Z"),
      }) as unknown as Decided;
    const reviews = [review(FILE, {}, MINE), review(FILE2, {}, MINE)];
    const ds = [decided(FILE, codes(0)), decided(FILE2, codes(ADD_CURRENCIES_MAX))];
    const shown = accountRows(reviews, ds)[0]!.addCurrencies;
    const applied = currenciesToAdd(reviews, ds)[MINE]!;
    expect(shown).toHaveLength(ADD_CURRENCIES_MAX);
    expect(applied).toEqual(shown);
  });
});
