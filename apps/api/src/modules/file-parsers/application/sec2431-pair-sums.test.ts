import { describe, expect, it } from "vitest";
import { holdsNoSum } from "../domain/values.ts";
import { parseStatement } from "./parse-statement.ts";

/** IMP-05@PoC FR 7 (#2287), security review of #2431: no path turns an unread cell of a pair into a zero. SYNTHETIC. */
const parse = (first: string, skipZeroAmounts: boolean, headers = "Debit,Credit") =>
  parseStatement(
    new TextEncoder().encode(
      [
        `Date,Description,${headers}`,
        `2026-04-01,row 0,${first}`,
        ...Array.from({ length: 9 }, (_, i) => `2026-04-0${i + 1},row ${i + 1},${i + 1}0.00,0.00`),
        "2026-04-11,zero,0.00,",
      ].join("\n") + "\n",
    ),
    {},
    { rules: { filters: { skipZeroAmounts } }, today: "2026-12-22" },
  ).events.events;

describe("IMP-05@PoC FR 7: an unread cell of a pair is a zero on no path (#2287)", () => {
  it.each(["฿ 125000,0.00", "0.00,฿ 125000", "0.00,see note", '"1,25,00",0.00'])(
    "IMP-05@PoC FR 7: «%s» — a recipe that skips zero amounts keeps the row, unread",
    (cells) => {
      const events = parse(cells, true);
      expect(events[0]?.description).toBe("row 0");
      expect(events[0]?.flags).toContain("amount-unreadable");
      expect(events).toHaveLength(10);
    },
  );

  it.each(["0.00,", "0.00,0.00", "0.00,nil", "0.00,-"])(
    "IMP-05@PoC FR 7: «%s» — a zero row is still skipped by the recipe",
    (cells) => expect(parse(cells, true)).toHaveLength(9),
  );

  it.each([
    ["Debit,Credit", 4],
    ["Debit,Credit", 12],
    ["Debit Amount,Credit Amount", 8],
    ["Debit Amount,Credit Amount", 12],
  ])("IMP-05@PoC FR 7: %s — %i signs «#» (a value the sheet cut) leave the row unread", (headers, length) => {
    for (const skipZero of [false, true]) {
      const [event] = parse(`${"#".repeat(length)},0.00`, skipZero, headers);
      expect(event?.description).toBe("row 0");
      expect(event?.legs[0]?.amount).toBeUndefined();
      expect(event?.flags).toContain("amount-unreadable");
    }
  });

  it("IMP-05@PoC FR 7: a cell longer than any number holds something, and is told so at once", () => {
    const started = performance.now();
    for (let i = 0; i < 50; i++) expect(holdsNoSum(`1${" ".repeat(32_000)}x`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

const rolesOf = (lines: readonly string[]) => {
  const p = parseStatement(new TextEncoder().encode(lines.join("\n") + "\n"), {}, { today: "2026-12-22" });
  return p.analysis.columns.map((c) => c.role.chosen.value);
};

describe("IMP-02@PoC FR 9: only one titled column of each side is a pair (#2283)", () => {
  it.each([
    ["two columns of one side", "Debit Amount,Withdrawal Amount", ["10.00,", ",5.00"]],
    [
      "three titled columns",
      "Expense amount,Income amount,Withdrawal amount",
      ["10.00,,", ",5.00,", ",,3.00"],
    ],
    ["sides without a word of a sum", "Expense,Income", ["10.00,", ",5.00"]],
  ])("IMP-02@PoC FR 9: %s — no debit and credit pair", (_, headers, rows) => {
    const roles = rolesOf([
      `Date,Description,${headers}`,
      ...rows.map((r, i) => `2026-04-0${i + 1},row ${i},${r}`),
    ]);
    expect(roles.includes("debit") && roles.includes("credit")).toBe(false);
  });
});
