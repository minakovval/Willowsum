import { describe, expect, it } from "vitest";
import { PARSE_ENGINE_VERSION } from "../adapters/isolation/run.ts";
import type { HistoryReadOptions } from "../domain/index.ts";
import { parseHistory } from "./parse-history.ts";

/**
 * BUD-21@PoC FR 28 (#2458): a purchase the statement's reading does not name «original amount» still has its own side —
 * the sum and the currency of a row never come from two sides. Every name, sum and date is invented.
 */
const PAIRS = [
  ["Foreign amount", "Foreign currency", "Amount", "Currency"],
  ["Operation amount", "Operation currency", "Amount", "Currency"],
  ["Local amount", "Local currency", "Amount", "Currency"],
  ["Purchase amount", "Purchase currency", "Amount", "Currency"],
  ["Transaction amount", "Transaction currency", "Amount", "Currency"],
  ["Foreign amount", "Foreign currency", "Amount (USD)", "Billing currency"],
  ["Сума операції", "Валюта операції", "Сума", "Валюта"],
  ["Сума покупки", "Валюта покупки", "Сума", "Валюта"],
  ["Сума в іноземній валюті", "Іноземна валюта", "Сума", "Валюта"],
  ["Оригінальна сума", "Оригінальна валюта", "Сума", "Валюта"],
  ["Local amount", "Local currency", "Billing amount", "Billing currency"],
  ["Сума покупки", "Валюта покупки", "Сума у валюті картки", "Валюта картки"],
] as const;

const parse = (header: readonly string[], rows: readonly string[], corrections: HistoryReadOptions = {}) =>
  parseHistory(
    new TextEncoder().encode(
      [`Date,Category,${header.join(",")}`, ...rows.map((r, i) => `2026-10-0${i + 5},Food,${r}`)].join("\n") +
        "\n",
    ),
    {},
    corrections,
  );
const money = (p: ReturnType<typeof parse>) => p.rows.map((r) => [r.amount, r.currency]);

describe.each(PAIRS)("BUD-21@PoC FR 28: «%s» beside «%s», «%s», «%s» (#2458)", (p, pc, c, cc) => {
  const header = [p, pc, c, cc];
  const rows = ["-8.34,CAD,-6.16,USD", "-10.00,CAD,-7.40,USD"];

  it("BUD-21@PoC AC53: the charge is the default, with the charge's currency", () => {
    const read = parse(header, rows);
    expect(money(read)).toEqual([
      ["-6.16", "USD"],
      ["-7.40", "USD"],
    ]);
    expect(read.amountColumn?.variants.map((v) => v.column).sort()).toEqual([3, 5]);
  });

  it("BUD-21@PoC FR 28: the purchase the person picks keeps the purchase's currency", () => {
    expect(money(parse(header, rows, { amountColumn: 3 }))).toEqual([
      ["-8.34", "CAD"],
      ["-10.00", "CAD"],
    ]);
  });

  const gaps = ["-8.34,CAD,-6.16,USD", "-10.00,CAD,,", "-12.00,CAD,-8.90,USD"];

  it("BUD-21@PoC AC55: an empty charge the person picked is unread and marked, in no currency of the purchase", () => {
    const read = parse(header, gaps, { amountColumn: 5 });
    expect(read.rows.map((r) => r.amount)).toEqual(["-6.16", null, "-8.90"]);
    expect(read.rows.map((r) => r.currency)).toEqual(["USD", expect.not.stringMatching("CAD"), "USD"]);
    expect(read.rows[1]!.flags).toContain("amount-unreadable");
  });

  // FR 28: «Transaction currency», «Валюта операції» keep the charge; another purchase currency keeps the purchase.
  const keepsCharge = ["Transaction currency", "Валюта операції"].includes(pc);
  it("BUD-21@PoC FR 28: a charge with a gap: the sum and the currency stay of one side", () => {
    const read = parse(header, gaps);
    expect(read.rows.map((r) => r.amount)).toEqual(
      keepsCharge ? ["-6.16", null, "-8.90"] : ["-8.34", "-10.00", "-12.00"],
    );
    expect([read.rows[0]!.currency, read.rows[2]!.currency]).toEqual(
      keepsCharge ? ["USD", "USD"] : ["CAD", "CAD"],
    );
  });
});

describe("BUD-21@PoC FR 28: files the named pair does not change (#2458)", () => {
  it("BUD-21@PoC FR 28: one sum beside two currency columns stays as it was", () => {
    const read = parse(["Amount", "Currency", "Foreign currency"], ["-6.16,USD,CAD"]);
    expect(money(read)).toEqual([["-6.16", "USD"]]);
  });

  it("BUD-21@PoC FR 28: the changed reading is a new engine version", () => {
    expect(Number(PARSE_ENGINE_VERSION)).toBeGreaterThanOrEqual(26);
  });

  it.each(["Fee currency", "Валюта комісії", "Balance currency", "Cashback currency"])(
    "BUD-21@PoC FR 28: «%s» is no purchase's currency",
    (name) => {
      const header = ["Foreign amount", name, "Amount", "Currency"];
      const rows = ["-8.34,CAD,-6.16,USD"];
      // #2549: «Currency» stands beside «Amount», so the foreign sum takes neither column's currency.
      expect(money(parse(header, rows))).toEqual([["-8.34", null]]);
      expect(money(parse(header, rows, { amountColumn: 5 }))).toEqual([["-6.16", "USD"]]);
    },
  );

  it("BUD-21@PoC FR 28: two sums with one currency column: the leftmost stays", () => {
    const read = parse(["Foreign amount", "Amount", "Currency"], ["-8.34,-6.16,USD"]);
    // #2549: the currency beside the other sum is not the foreign sum's.
    expect(money(read)).toEqual([["-8.34", null]]);
    expect(read.rows[0]!.flags).toContain("currency-missing");
  });
});

it.each([
  ["Foreign amount", "Foreign currency"],
  ["Purchase amount", "Purchase currency"],
  ["Сума покупки", "Валюта покупки"],
  ["Transaction amount", "Transaction currency"],
])("BUD-21@PoC FR 28: the charge printed first, «%s» after it (#2458)", (p, pc) => {
  const header = ["Amount", "Currency", p, pc];
  const rows = ["-6.16,USD,-8.34,CAD", "-7.40,USD,-10.00,CAD"];
  expect(money(parse(header, rows))).toEqual([
    ["-6.16", "USD"],
    ["-7.40", "USD"],
  ]);
  expect(money(parse(header, rows, { amountColumn: 5 }))).toEqual([
    ["-8.34", "CAD"],
    ["-10.00", "CAD"],
  ]);
});
