import { describe, expect, it } from "vitest";
import { maskedOriginal } from "./original.ts";

const CARD = ["4000", "1234", "5678", "9010"];

describe("IMP-08@PoC FR 4 (security): the original's page keeps the last 4 characters of a card number", () => {
  it("IMP-08@PoC FR 4: a card number in a cell is masked to its last 4", () => {
    const page = maskedOriginal({
      page: 1,
      pages: 1,
      lines: 1,
      headerRow: null,
      columns: 1,
      width: 1,
      rows: [{ row: 1, cells: [`Оплата ${CARD.join(" ")}`] }],
    });
    expect(page.rows[0]!.cells[0]).toBe(`Оплата …${CARD[3]}`);
  });
});
