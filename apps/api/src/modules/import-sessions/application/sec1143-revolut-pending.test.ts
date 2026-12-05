import { describe, expect, it } from "vitest";
import { planBatch, type KnownTransaction } from "../../duplicate-matching/index.ts";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { checkLibrarySource, readOptionsOf, rulesOf, type Recipe } from "../../import-recipes/index.ts";
import { readTemplateSources } from "../../../../scripts/lib/import-library.ts";
import { fileRows } from "./apply.ts";
import type { FilePlan } from "./review.ts";

/**
 * Security review of PR #1143 (IMP-01@PoC FR 16, AC14; IMP-04@PoC FR 6), with the owner decision of 2026-12-05: a Revolut
 * PENDING row changes the balance at once, so it is written posted and keeps its origin «в обробці» (`bankStatus`). The
 * next statement's COMPLETED row of the same operation replaces it (also with another amount or printed balance), the
 * same PENDING row again is a duplicate, and a REVERTED row of it reverses it — never a second operation in the balance.
 * Synthetic rows and ids only; amounts are exact decimals.
 */
const source = readTemplateSources().find((s) => s.file.endsWith("revolut.account.csv.json"))!;
const checked = checkLibrarySource(source);
if (!checked.ok) throw new Error("revolut.account.csv is invalid");
const template = checked.checked.file;
const recipe = template.recipe as Recipe;

const HEADER = "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance";
const PLAN: FilePlan = {
  fileId: "f",
  balance: null,
  excluded: [],
  flipped: [],
  forced: [],
  readings: [],
  dateOrder: null,
};
const ACCOUNT = "acc-sec1143";

const rowsOf = async (lines: readonly string[]) => {
  const parsed = await isolatedStatementParser().parse(
    new TextEncoder().encode([HEADER, ...lines].join("\n")),
    readOptionsOf(recipe),
    {
      rules: rulesOf(recipe, template.fingerprint),
      account: { currencies: ["EUR"], multiCurrency: false },
    },
  );
  return fileRows(parsed.events.events, PLAN, { accountCurrency: "EUR", checks: parsed.checks });
};

const FIRST = [
  "CARD_PAYMENT,Current,2026-03-01 10:00:00,2026-03-01 10:00:05,Fake Coffee Co,-4.50,0.00,EUR,COMPLETED,245.50",
  "CARD_PAYMENT,Current,2026-03-06 10:00:00,,Example Hotel,-30.00,0.00,EUR,PENDING,215.50",
];

/** What the first batch wrote, as the next batch's plan reads it (the origin «в обробці» kept). */
const written = async (): Promise<KnownTransaction[]> =>
  (await rowsOf(FIRST)).rows.map((r, i) => ({
    transactionId: `t${i + 1}`,
    accountId: ACCOUNT,
    amount: r.amount,
    date: r.date,
    description: r.description ?? null,
    balanceAfter: r.balance,
    status: r.status,
    ...(r.bankStatus ? { bankStatus: r.bankStatus } : {}),
    source: "imported",
    importBatchId: "batch-1",
    hidden: false,
    transfer: false,
    matched: false,
  }));

const planNext = async (lines: readonly string[]) => {
  const next = await rowsOf(lines);
  return planBatch({
    batchId: "batch-2",
    accountId: ACCOUNT,
    rows: next.rows.map((r) => ({ ...r, description: r.description ?? null })),
    failed: next.failedRows,
    existing: await written(),
    sameFileAppliedIn: null,
  });
};

const kinds = (outcomes: Awaited<ReturnType<typeof planNext>>) =>
  [...outcomes]
    .sort((a, b) => a.row - b.row)
    .map((o) => [o.row, o.kind, "replaces" in o ? o.replaces : "reverts" in o ? o.reverts : null]);

describe("SEC PR #1143: Revolut PENDING rows and the next statement", () => {
  it("IMP-01@PoC FR 16: a PENDING row is written posted (owner decision 2026-12-05) and keeps its origin «в обробці»", async () => {
    const out = await rowsOf(FIRST);
    expect(out.rows.map((r) => [r.row, r.status, r.bankStatus ?? null])).toEqual([
      [2, "posted", null],
      [3, "posted", "processing"],
    ]);
  });

  it("IMP-04@PoC FR 6: the COMPLETED row of the next statement (−30,10 €) replaces the PENDING one (−30,00 €), no second transaction", async () => {
    const outcomes = await planNext([
      "CARD_PAYMENT,Current,2026-03-01 10:00:00,2026-03-01 10:00:05,Fake Coffee Co,-4.50,0.00,EUR,COMPLETED,245.50",
      "CARD_PAYMENT,Current,2026-03-06 10:00:00,2026-03-08 09:00:00,Example Hotel,-30.10,0.00,EUR,COMPLETED,215.40",
    ]);
    expect(kinds(outcomes)).toEqual([
      [2, "duplicate", null],
      [3, "replace", "t2"],
    ]);
  });

  it("IMP-04@PoC FR 6: the same amount completed with another printed balance replaces the PENDING one, no second transaction", async () => {
    const outcomes = await planNext([
      "TOPUP,Current,2026-03-05 10:00:00,2026-03-05 10:00:05,Example Top-up,100.00,0.00,EUR,COMPLETED,345.50",
      "CARD_PAYMENT,Current,2026-03-06 10:00:00,2026-03-07 09:00:00,Example Hotel,-30.00,0.00,EUR,COMPLETED,315.50",
    ]);
    expect(kinds(outcomes)).toEqual([
      [2, "import", null],
      [3, "replace", "t2"],
    ]);
  });

  it("IMP-04@PoC FR 6: the same amount completed with the same printed balance replaces the PENDING one too (the key never takes a «в обробці» one for a completed row)", async () => {
    const outcomes = await planNext([
      "CARD_PAYMENT,Current,2026-03-06 10:00:00,2026-03-07 09:00:00,Example Hotel,-30.00,0.00,EUR,COMPLETED,215.50",
    ]);
    expect(kinds(outcomes)).toEqual([[2, "replace", "t2"]]);
  });

  it("IMP-01@PoC FR 16: the next statement shows the operation REVERTED — the PENDING one is reversed, nothing new written", async () => {
    const outcomes = await planNext([
      "CARD_PAYMENT,Current,2026-03-01 10:00:00,2026-03-01 10:00:05,Fake Coffee Co,-4.50,0.00,EUR,COMPLETED,245.50",
      "CARD_PAYMENT,Current,2026-03-06 10:00:00,,Example Hotel,-30.00,0.00,EUR,REVERTED,",
    ]);
    expect(kinds(outcomes)).toEqual([
      [2, "duplicate", null],
      [3, "revert", "t2"],
    ]);
  });

  it("IMP-01@PoC FR 16: a «Невдала» row that matches no «в обробці» one reverses nothing — a completed one with its key stays", async () => {
    const outcomes = await planNext([
      "CARD_PAYMENT,Current,2026-03-01 10:00:00,,Fake Coffee Co,-4.50,0.00,EUR,REVERTED,",
    ]);
    expect(outcomes).toEqual([]);
  });

  it("IMP-04@PoC FR 1: the same PENDING row in an overlapping statement is a duplicate of the one written, with its balance or another", async () => {
    expect(kinds(await planNext(FIRST))).toEqual([
      [2, "duplicate", null],
      [3, "duplicate", null],
    ]);
    // A later statement prints another balance after the still pending row: replaced by it, not a second operation.
    expect(
      kinds(
        await planNext([
          "TOPUP,Current,2026-03-05 10:00:00,2026-03-05 10:00:05,Example Top-up,100.00,0.00,EUR,COMPLETED,345.50",
          "CARD_PAYMENT,Current,2026-03-06 10:00:00,,Example Hotel,-30.00,0.00,EUR,PENDING,315.50",
        ]),
      ),
    ).toEqual([
      [2, "import", null],
      [3, "replace", "t2"],
    ]);
  });
});
