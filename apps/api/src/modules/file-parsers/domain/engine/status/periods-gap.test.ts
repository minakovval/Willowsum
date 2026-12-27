// The difference of a gap in the history is shown with the notice (ENG-07 FR 2; IMP-05).
import { describe, expect, it } from "vitest";

import { d, day, statusOf, type RowSpec } from "./book.test-helper.ts";
import type { PreviousStatement } from "./decide.ts";

const rows: readonly RowSpec[] = [["-100.10"], ["30"]];
const previous = (closing: string): PreviousStatement => ({
  account: null,
  currency: "EUR",
  closing: d(closing),
  lastDate: day(-1),
  rows: [],
});
const figures = { opening: "1000.30", closing: "930.20" };

describe("ENG-07@engine, FR 2: a gap after the previous statement", () => {
  it.each([
    ["500", "500.3"],
    ["1200.55", "-200.25"],
    ["1000.29999999", "0.00000001"],
  ])("ENG-07@engine, FR 2: after a closing of %s the gap is %s", (closing, gap) => {
    const given = statusOf({ rows, previous: previous(closing), figures });
    expect(given).toMatchObject({ status: "verified", difference: null, question: null, gap });
    expect(given.review).toEqual([]);
  });

  it("ENG-07@engine, FR 2: without a gap there is no difference of one", () => {
    const given = statusOf({ rows, previous: previous("1000.30"), figures });
    expect(given.status).toBe("verified");
    expect(given).not.toHaveProperty("gap");
    expect(statusOf({ rows, figures })).not.toHaveProperty("gap");
  });

  it("ENG-07@engine, FR 2: a closing too long to be money gives no difference", () => {
    const given = statusOf({ rows, previous: previous("0.123456789012345678901"), figures });
    expect(given.status).toBe("verified");
    expect(given).not.toHaveProperty("gap");
  });
});
