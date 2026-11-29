import { describe, expect, it } from "vitest";
import { ORIGINAL_LIMITS, originalPage } from "./original-rows.ts";

// Synthetic card number, built so no card-shaped literal sits in the source.
const CARD = ["4000", "1234", "5678", "9010"];
const cellOf = (text: string): string =>
  originalPage(new TextEncoder().encode(`Дата;Опис\n01.03.2026;${text}\n`), { delimiter: ";" }, 1).rows[1]!
    .cells[1]!;

describe("IMP-08@PoC FR 4 (security): a cell of the original cannot carry a number past the mask", () => {
  it("IMP-08@PoC FR 4: a card number cut by the cell's length leaves none of its digits before the cut", () => {
    const cell = cellOf(`${"x".repeat(ORIGINAL_LIMITS.cellChars - 11)} ${CARD.join(" ")}`);
    expect(cell.endsWith("…")).toBe(true);
    expect(cell.replace(/[^\d]/g, "")).toBe("");
  });

  it("IMP-08@PoC FR 4: zero-width and other format characters become blanks, so the mask sees the groups of a number", () => {
    for (const glue of ["​", "‍", "⁠", "­", "﻿"]) {
      const cell = cellOf(`Оплата ${CARD.join(glue)}`);
      expect(cell).not.toMatch(/[\p{Cc}\p{Cf}]/u);
      expect(cell).toBe(`Оплата ${CARD.join(" ")}`);
    }
  });

  it("IMP-08@PoC FR 4: combining marks on the digits of a number are dropped", () => {
    for (const mark of ["\u034f", "\ufe0f", "\u0336"]) {
      expect(cellOf(`Оплата ${CARD.join(mark)}`)).toBe(`Оплата ${CARD.join("")}`);
    }
  });
});
