import { expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";

it("BUD-21@PoC FR 28: a dated figure line above a second header still names the country of «kr»", () => {
  const lines = [
    "Date;Description;Amount;Category;Note:",
    "02.11.2026;SAMPLE SHOP;-10.00 kr;Food;n",
    "03.11.2026;SAMPLE CAFE;-20.00 kr;Food;n",
    "01.11.2026;Opening balance;500.00;DK5000400440116243;x",
    "Date;Description;Amount;Category;Note",
    "04.11.2026;SAMPLE PAY;-30.00 kr;Food;n",
  ];
  const { rows } = parseHistory(new TextEncoder().encode(lines.join("\n") + "\n"), {});
  expect(rows.filter((r) => r.amount !== null).map((r) => [r.row, r.amount, r.currency])).toEqual([
    [2, "-10.00", "DKK"],
    [3, "-20.00", "DKK"],
    [6, "-30.00", "DKK"],
  ]);
});
