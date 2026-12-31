// ENG-06@engine FR 3: the order of the rows of one printed second. Invented data only.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { expectLinearGrowth } from "../../../growth.test-helper.ts";
import { momentsOf, oneWay, orderTies, type TiedRow } from "./ties.ts";

const NOON = "1.05.2026 12:00:00";

function row(change: number, balance: number, moment: string | undefined = NOON, part = ""): TiedRow {
  return { moment, part, balance: new Decimal(balance), changes: [new Decimal(change)] };
}

/** A row whose side is open: it may add or take its size. */
function open(size: number, balance: number): TiedRow {
  return { ...row(size, balance), changes: [new Decimal(size), new Decimal(-size)] };
}

const ordered = (rows: readonly TiedRow[]) => orderTies([...rows.keys()], (at) => rows[at]!);
const first = row(100, 100, "1.05.2026 09:00:00");

describe("ENG-06@engine FR 3: the order inside one printed second", () => {
  it("ENG-06@engine FR 3: two rows the other way round trade places", () => {
    const found = ordered([first, row(-20, 110), row(30, 130)]);
    expect(found.sequence).toEqual([0, 2, 1]);
    expect([...found.moved].sort()).toEqual([1, 2]);
  });

  it("ENG-06@engine FR 3: a run that leaves a balance and comes back to it", () => {
    // 100 -> 150 -> 100 -> 70, listed with the last row first.
    expect(ordered([first, row(-30, 70), row(50, 150), row(-50, 100)]).sequence).toEqual([0, 2, 3, 1]);
  });

  it("ENG-06@engine FR 3: the file order stays where it holds", () => {
    const found = ordered([first, row(50, 150), row(-50, 100), row(20, 120)]);
    expect(found.sequence).toEqual([0, 1, 2, 3]);
    expect(found.moved.size).toBe(0);
  });

  it("ENG-06@engine, edge case 10: where no order holds, the run stays as listed", () => {
    expect(ordered([first, row(-20, 110), row(30, 999)]).sequence).toEqual([0, 1, 2]);
  });

  it("ENG-06@engine FR 3: rows of another moment, part or with no moment do not move", () => {
    for (const other of [row(30, 130, "1.05.2026 12:00:01"), row(30, 130, NOON, "USD")]) {
      expect(ordered([first, row(-20, 110), other]).sequence).toEqual([0, 1, 2]);
    }
    const bare = [first, row(-20, 110), row(30, 130)].map((one) => ({ ...one, moment: undefined }));
    expect(ordered(bare).sequence).toEqual([0, 1, 2]);
  });

  it("ENG-06@engine FR 3: open sides are ordered only while one row can be the next", () => {
    expect(ordered([first, open(20, 110), open(30, 130)]).sequence).toEqual([0, 2, 1]);
    // From 100 both rows may come next: the order cannot be told, and the run and the next row prove nothing.
    const found = ordered([first, open(20, 80), open(30, 130), row(1, 5, "2.05.2026 09:00:00")]);
    expect(found.sequence).toEqual([0, 1, 2, 3]);
    expect([...found.doubtful].sort()).toEqual([1, 2, 3]);
  });

  it("ENG-06@engine FR 3: open sides stay open where another order than the listed one gives other sides", () => {
    // As listed: -10 -30 +20. As 80, 90, 60: -20 +10 -30.
    const found = ordered([first, open(10, 90), open(30, 60), open(20, 80)]);
    expect([...found.doubtful].sort()).toEqual([1, 2, 3]);
  });

  it("ENG-06@engine FR 3: equal figures that would take two sides leave the order open", () => {
    // 90 -> 100 -> 110 -> 100: the two rows «10, 100» read once as +10 and once as -10.
    const rows = [row(90, 90, "1.05.2026 09:00:00"), open(10, 110), open(10, 100), open(10, 100)];
    expect([...ordered(rows).doubtful].sort()).toEqual([1, 2, 3]);
  });

  it("ENG-06@engine FR 3: a moment needs a time of day that is not the same everywhere", () => {
    const dates = ["1.05.2026", "1.05.2026"];
    expect(momentsOf(2, [dates])).toEqual([undefined, undefined]);
    expect(momentsOf(2, [dates, ["00:00", "00:00"]])).toEqual([undefined, undefined]);
    expect(momentsOf(2, [dates, ["10:15", "10:16"]])).toEqual(["1.05.2026\n10:15", "1.05.2026\n10:16"]);
  });

  it("ENG-06@engine FR 6: rows of one moment say nothing of the direction of the file", () => {
    const moments = ["a", "b", "b", "c"];
    expect(oneWay([0, 2, 1, 3], (at) => moments[at])).toEqual({ rising: true, falling: false });
    expect(oneWay([0, 2, 1, 3], () => undefined)).toEqual({ rising: false, falling: false });
  });

  it("ENG-06@engine FR 3: thousands of rows of one second stay linear", { timeout: 60_000 }, () => {
    // Out and back from one balance, listed with the pairs broken apart.
    const run = (pairs: number) => {
      const out = Array.from({ length: pairs }, (_, i) => row(i + 1, 100 + i + 1));
      const back = Array.from({ length: pairs }, (_, i) => row(-i - 1, 100));
      return [first, ...out, ...back];
    };
    const [small, large] = [run(2_000), run(16_000)];
    expect(ordered(large).moved.size).toBe(32_000);
    expectLinearGrowth(
      8,
      () => ordered(small),
      () => ordered(large),
    );
  });

  it(
    "ENG-06@engine FR 3: thousands of rows of one second with open sides stay linear",
    { timeout: 60_000 },
    () => {
      // The balances take turns, so many rows with the same figures leave each value.
      const run = (pairs: number) => [
        first,
        ...Array.from({ length: pairs }, () => open(10, 110)),
        ...Array.from({ length: pairs }, () => open(10, 100)),
      ];
      const [small, large] = [run(2_000), run(16_000)];
      expectLinearGrowth(
        8,
        () => ordered(small),
        () => ordered(large),
      );
    },
  );
});
