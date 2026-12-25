import { describe, expect, it } from "vitest";
import { maskCells } from "./mask.ts";

/** Synthetic numbers, built so no real-looking literal sits in the source. */
const IBAN = ["UA", "00", "111111", "0000000", "222222", "334821"].join("");

describe("ENG-07@engine FR 6: the source cells show numbers by their last 4 only", () => {
  it("ENG-07@engine FR 6: each cell is masked on its own", () => {
    expect(maskCells(["15.03.2026", `Переказ на ${IBAN}`, "-12.50"])).toEqual([
      "15.03.2026",
      "Переказ на …4821",
      "-12.50",
    ]);
  });

  it("ENG-07@engine FR 6: a number written over several cells keeps its last 4 digits only", () => {
    expect(maskCells(["x", "4111", "2222", "3333", "4444", "y"])).toEqual(["x", "…", "…", "…", "4444", "y"]);
    expect(maskCells(["UA00", "1111", "2222", "3333", "45"])).toEqual(["…", "…", "…", "…33", "45"]);
  });

  it("ENG-07@engine FR 6: two groups, amounts and dates stay as written", () => {
    const row = ["2026", "1000", "-1234.00", "15.03.2026", "2000", "3000"];
    expect(maskCells(row)).toEqual(row);
  });

  it("ENG-07@engine FR 6: a short account number in the account's column shows its last 4", () => {
    expect(maskCells(["1234567", "7654321"], 1)).toEqual(["1234567", "…4321"]);
    expect(maskCells(["Картка 2"], 0)).toEqual(["Картка 2"]);
  });
});
