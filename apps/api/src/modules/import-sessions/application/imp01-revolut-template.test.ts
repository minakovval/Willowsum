import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { checkLibrarySource, readOptionsOf, rulesOf, type Recipe } from "../../import-recipes/index.ts";
import { readTemplateSources } from "../../../../scripts/lib/import-library.ts";
import { fileRows } from "./apply.ts";
import type { FilePlan } from "./review.ts";

/**
 * IMP-01@PoC AC14, FR 16 (owner decision 2026-12-04, answer 7б): a Revolut statement read by the library template keeps
 * its PENDING, REVERTED, DECLINED and FAILED rows, each with its mark. PENDING («В обробці») is applied as a transaction;
 * REVERTED, DECLINED and FAILED («Невдала») create none and change neither the account's balance, the income and
 * expense totals nor the statement's check. Every row and number below is synthetic.
 */
const source = readTemplateSources().find((s) => s.file.endsWith("revolut.account.csv.json"))!;
const checked = checkLibrarySource(source);
if (!checked.ok) throw new Error("revolut.account.csv is invalid");
const template = checked.checked.file;
const recipe = template.recipe as Recipe;

const HEADER = "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance";
const CSV = [
  HEADER,
  "CARD_PAYMENT,Current,2026-03-01 10:00:00,2026-03-01 10:00:05,Fake Coffee Co,-4.50,0.00,EUR,COMPLETED,245.50",
  "CARD_PAYMENT,Current,2026-03-02 10:00:00,,Example Shop,-40.00,0.00,EUR,REVERTED,",
  "TOPUP,Current,2026-03-03 10:00:00,2026-03-03 10:00:05,Example Top-up,50.00,0.00,EUR,COMPLETED,295.50",
  "CARD_PAYMENT,Current,2026-03-04 10:00:00,,Example Market,-18.00,0.00,EUR,DECLINED,",
  "CARD_PAYMENT,Current,2026-03-05 10:00:00,,Fake Bakery,-7.25,0.00,EUR,FAILED,",
  "CARD_PAYMENT,Current,2026-03-06 10:00:00,,Example Books,-12.00,0.00,EUR,PENDING,283.50",
].join("\n");

const PLAN: FilePlan = {
  fileId: "f",
  balance: null,
  excluded: [],
  flipped: [],
  forced: [],
  readings: [],
  dateOrder: null,
};

const parse = () =>
  isolatedStatementParser().parse(new TextEncoder().encode(CSV), readOptionsOf(recipe), {
    rules: rulesOf(recipe, template.fingerprint),
    account: { currencies: ["EUR"], multiCurrency: false },
  });

describe("IMP-01@PoC AC14: a Revolut statement with every state, read by the library template", () => {
  it("IMP-01@PoC AC14: all six rows are shown — PENDING with «В обробці», REVERTED, DECLINED and FAILED with «Невдала»", async () => {
    const parsed = await parse();
    expect(parsed.recipe?.notes ?? []).toEqual([]);
    expect(parsed.events.events.map((e) => [e.row, e.bankStatus ?? null])).toEqual([
      [2, null],
      [3, "failed"],
      [4, null],
      [5, "failed"],
      [6, "failed"],
      [7, "processing"],
    ]);
  });

  it("IMP-01@PoC AC14: transactions are created for COMPLETED and PENDING only; the three «Невдала» rows are counted apart", async () => {
    const parsed = await parse();
    const out = fileRows(parsed.events.events, PLAN, { accountCurrency: "EUR", checks: parsed.checks });
    expect(out.issues).toEqual([]);
    expect(out.rows.map((r) => r.row)).toEqual([2, 4, 7]);
    expect(out.failed).toBe(3);
    // Owner decision 2026-12-05: a PENDING row changes the balance at once, so it is written posted, not pending.
    expect(out.rows.map((r) => [r.row, r.status])).toEqual([
      [2, "posted"],
      [4, "posted"],
      [7, "posted"],
    ]);
  });

  it("IMP-01@PoC AC14: the balance change, income and expense totals hold no amount of a REVERTED, DECLINED or FAILED row", async () => {
    const parsed = await parse();
    const out = fileRows(parsed.events.events, PLAN, { accountCurrency: "EUR", checks: parsed.checks });
    const sum = (pick: (m: Money) => boolean) =>
      out.rows
        .map((r) => r.amount)
        .filter(pick)
        .reduce((a, m) => a.plus(m), Money.zero("EUR"))
        .toDecimalString();
    expect(sum(() => true)).toBe(Money.of("33.50", "EUR").toDecimalString());
    expect(sum((m) => !m.isNegative())).toBe(Money.of("50.00", "EUR").toDecimalString());
    expect(sum((m) => m.isNegative())).toBe(Money.of("-16.50", "EUR").toDecimalString());
  });

  it("IMP-01@PoC AC14: the statement's own check verifies without the «Невдала» rows (balance chain from 245,50 to 283,50 €)", async () => {
    const parsed = await parse();
    const control = (kind: string) => parsed.checks.controls.find((c) => c.kind === kind);
    expect(control("balance-chain")?.status).toBe("verified");
    expect(parsed.checks.flags.map((f) => f.code)).not.toContain("checksum-mismatch");
  });
});
