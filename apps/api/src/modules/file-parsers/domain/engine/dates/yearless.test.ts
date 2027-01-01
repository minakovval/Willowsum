import { describe, expect, it } from "vitest";

import { isYearlessDates } from "./yearless.ts";

describe("ENG-04@engine FR 1: figures with a point need a header of dates", () => {
  const figures = ["12.05", "13.10", "20.11"];

  it.each(["", "Amount", "Price"])(
    "ENG-04@engine FR 1: «%s» names no date, the figures stay figures",
    (header) => expect(isYearlessDates(figures, header)).toBe(false),
  );

  it("ENG-04@engine FR 5: under «Date» they are dates", () =>
    expect(isYearlessDates(figures, "Date")).toBe(true));
});
