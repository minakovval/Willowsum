// Guards of the file status that no other test held (security review of PR 2609).
import { describe, expect, it } from "vitest";

import { book, d, day, statusOf, type RowSpec } from "./book.test-helper.ts";
import { decideStatus } from "./decide.ts";

const state = (given: ReturnType<typeof statusOf>, kind: string) =>
  given.checks.find((c) => c.kind === kind)!;

describe("sec2609: guards of the file status", () => {
  it("ENG-07@engine, FR 1: a balance over an unknown amount is impossible, not a difference", () => {
    const given = statusOf({ rows: [["-10"], [null]], figures: { opening: "100", closing: "70" } });
    expect(given).toMatchObject({ status: "unverified", reason: "amount-unknown", difference: null });
    expect(state(given, "closing-balance")).toMatchObject({ state: "impossible", because: "rows-unread" });
  });

  it("ENG-07@engine, FR 2: amounts too long to store prove nothing, also where their sum is short", () => {
    const half = "0.0000000000000000005";
    const rows: RowSpec[] = [[half], [half]];
    const sum = "0.000000000000000001";
    const ends = statusOf({ rows, figures: { opening: "0", closing: sum } });
    expect(ends).toMatchObject({ status: "unverified", reason: "figure-out-of-range" });
    const turnovers = statusOf({ rows, figures: { turnoverIn: sum, turnoverOut: "0" } });
    expect(turnovers).toMatchObject({ status: "unverified", reason: "figure-out-of-range" });
  });

  it("ENG-07@engine, FR 2: previous rows out of order or an unknown currency give no start", () => {
    const rows: RowSpec[] = [
      ["-10", "90"],
      ["5", "95"],
    ];
    const previous = {
      account: null,
      currency: "EUR",
      closing: d("90"),
      lastDate: day(0),
      rows: [
        { date: day(0), balance: d("90") },
        { date: day(-1), balance: d("100") },
      ],
    };
    expect(statusOf({ rows, previous })).toMatchObject({ status: "unverified", reason: "periods-overlap" });
    const unknown = { ...previous, currency: null, closing: d("100"), lastDate: day(-1), rows: [] };
    expect(statusOf({ rows, currency: null, previous: unknown }).status).toBe("unverified");
  });

  it("ENG-07@engine, FR 3: a balance in a row of another currency is not this one's figure", () => {
    const { ledger, groups } = book([
      { rows: [["-10"]], figures: { opening: "100" } },
      { rows: [["1", "90"]], currency: "CHF" },
    ]);
    const other = groups[1]!.operations[0]!;
    const figures = { ...groups[0]!.figures, closing: { record: other.record, value: other.balance! } };
    expect(() => decideStatus({ ledger, groups: [{ ...groups[0]!, figures }, groups[1]!] })).toThrow(
      expect.objectContaining({ code: "REFERENCE_NOT_PRINTED" }),
    );
  });

  it("ENG-07@engine, FR 2: a record that is no operation is refused, also without a known balance", () => {
    const { ledger, groups } = book([{ rows: [["-10"]], balanceMeans: null, figures: { turnoverIn: "0" } }]);
    const operations = [...groups[0]!.operations, { ...groups[0]!.operations[0]!, record: 1 }];
    expect(() => decideStatus({ ledger, groups: [{ ...groups[0]!, operations }] })).toThrow(
      expect.objectContaining({ code: "CHAIN_RECORD_INVALID" }),
    );
  });
});
