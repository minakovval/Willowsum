import { describe, expect, it } from "vitest";

import { decideStatus, type PreviousStatement } from "./decide.ts";
import { book, d, day, statusOf, type RowSpec } from "./book.test-helper.ts";

// 1000 before them; the balance after each.
const chain: readonly RowSpec[] = [
  ["-12.5", "987.5"],
  ["-250", "737.5"],
  ["100", "837.5"],
  ["-7.5", "830"],
];
const bare: readonly RowSpec[] = chain.map(([amount]) => [amount]);
const previous = (over: Partial<PreviousStatement> = {}): PreviousStatement => ({
  account: null,
  currency: "EUR",
  closing: d("1000"),
  lastDate: day(-1),
  rows: [],
  ...over,
});
const state = (given: ReturnType<typeof statusOf>, kind: string) =>
  given.checks.find((c) => c.kind === kind)!;

describe("status of the figures", () => {
  it("ENG-07@engine, FR 2: only figures that cover every amount verify", () => {
    const verified = [
      { rows: bare, figures: { opening: "1000", closing: "830" } },
      { rows: chain, figures: { opening: "1000" } },
      { rows: chain, previous: previous() },
      { rows: bare, figures: { turnoverIn: "100", turnoverOut: "270" } },
      { rows: bare, figures: { turnoverIn: "100", turnoverOut: "-270" } },
      { rows: bare, previous: previous(), figures: { closing: "830" } },
    ];
    for (const spec of verified) {
      expect(statusOf(spec)).toMatchObject({ status: "verified", reason: "covered", difference: null });
    }
    const unverified = [
      { rows: chain },
      { rows: chain, figures: { closing: "830" } },
      { rows: bare, figures: { opening: "1000" } },
      { rows: bare, figures: { closing: "830" } },
      { rows: bare, figures: { turnoverOut: "270" } },
      // Rows after the last printed balance need the closing one.
      { rows: [...chain, ["-1"] as const], figures: { opening: "1000" } },
    ];
    for (const spec of unverified) expect(statusOf(spec).status).toBe("unverified");
    const tail = { rows: [...chain, ["-1"] as const], figures: { opening: "1000", closing: "829" } };
    expect(statusOf(tail).status).toBe("verified");
  });

  it("ENG-07@engine, FR 2: an end balance taken from a row of an operation covers nothing", () => {
    const { ledger, groups } = book([{ rows: chain }]);
    const figures = { closing: { record: 3, value: d("830") }, opening: { record: 0, value: d("987.5") } };
    const given = decideStatus({ ledger, groups: [{ ...groups[0]!, figures }] }).groups[0]!;
    expect(given).toMatchObject({ status: "unverified", unreconciled: [0] });
    expect(state(given, "closing-balance").state).toBe("impossible");
  });

  it("ENG-07@engine, FR 2: one printed line is not both ends", () => {
    const { ledger, groups } = book([{ rows: [["5"], ["-5"]], figures: { opening: "100" } }]);
    const line = { record: 2, value: d("100") };
    const figures = { opening: line, closing: line };
    expect(decideStatus({ ledger, groups: [{ ...groups[0]!, figures }] }).status).toBe("unverified");
  });

  it("ENG-07@engine, FR 2: an unknown amount is never verified", () => {
    const rows: RowSpec[] = [chain[0]!, [null, "737.5"], chain[2]!, chain[3]!];
    const given = statusOf({ rows, figures: { opening: "1000", closing: "830" } });
    expect(given).toMatchObject({ status: "unverified", reason: "amount-unknown" });
    expect(state(given, "balance-chain")).toMatchObject({ state: "passed", unlinked: [0, 1] });
    const turnovers = statusOf({ rows, figures: { turnoverIn: "100", turnoverOut: "270" } });
    expect(state(turnovers, "turnover-out")).toMatchObject({ state: "impossible", because: "rows-unread" });
  });

  it("ENG-07@engine, FR 2: a balance before its operation and a debt read as their own chains", () => {
    const before: RowSpec[] = [
      ["-12.5", "1000"],
      ["-250", "987.5"],
      ["100", "737.5"],
      ["-7.5", "837.5"],
    ];
    const figures = { closing: "830" };
    expect(statusOf({ rows: before, balancePlace: "before", figures }).status).toBe("verified");
    expect(statusOf({ rows: before, balancePlace: "before" }).unreconciled).toEqual([3]);
    const debt: RowSpec[] = [
      ["-12.5", "12.5"],
      ["-250", "262.5"],
      ["100", "162.5"],
      ["-7.5", "170"],
    ];
    const card = { rows: debt, balanceMeans: "debt" as const, figures: { opening: "0", closing: "170" } };
    expect(statusOf(card).status).toBe("verified");
    expect(statusOf({ ...card, balanceMeans: "money" }).status).toBe("mismatch");
    expect(statusOf({ ...card, balanceMeans: null })).toMatchObject({
      status: "unverified",
      reason: "meaning-unknown",
    });
  });

  it("ENG-07@engine, FR 4: every printed figure is checked, a missing one is impossible with its reason", () => {
    const given = statusOf({
      rows: chain,
      figures: {
        opening: "1000",
        closing: "830",
        turnoverIn: "100",
        turnoverOut: "270",
        countIn: "1",
        countOut: "3",
      },
      previous: previous(),
    });
    expect(given.checks.map((c) => c.state)).toEqual(Array(8).fill("passed"));
    const none = statusOf({ rows: bare });
    expect(none.checks.map((c) => [c.state, c.because])).toEqual(
      Array(8).fill(["impossible", "no-printed-figure"]),
    );
    const count = statusOf({ rows: chain, figures: { opening: "1000", countOut: "4" } });
    expect(count).toMatchObject({ status: "mismatch", question: null });
    expect(count.difference).toEqual({ kind: "count-out", value: "1" });
    // A zero has no direction, so it cannot be counted.
    const zero = statusOf({ rows: [...bare, ["0"]], figures: { countOut: "4" } });
    expect(state(zero, "count-out")).toMatchObject({ state: "impossible", because: "rows-unread" });
  });

  it("ENG-07@engine, FR 4: turnovers that agree only the other way round do not pass", () => {
    const given = statusOf({ rows: bare, figures: { turnoverIn: "270", turnoverOut: "100" } });
    expect(given.status).toBe("mismatch");
    expect(given.review).toEqual([0, 1, 2, 3]);
  });

  it("ENG-07@engine, FR 8: a mismatch shows the difference and the rows, and adds none", () => {
    const given = statusOf({ rows: bare, figures: { opening: "1000", closing: "829.99" } });
    expect(given.difference).toEqual({ kind: "closing-balance", value: "-0.01" });
    expect(given.review).toEqual([0, 1, 2, 3]);
    const tail = statusOf({ rows: chain, figures: { opening: "1000", closing: "800" } });
    expect(tail).toMatchObject({ status: "mismatch", review: [3], unreconciled: [] });
  });

  it("ENG-07@engine, FR 13: only an end row no other passed check covers is noted", () => {
    expect(statusOf({ rows: chain }).unreconciled).toEqual([0]);
    expect(statusOf({ rows: chain, figures: { opening: "1000" } }).unreconciled).toEqual([]);
    expect(statusOf({ rows: chain, previous: previous() }).unreconciled).toEqual([]);
    const turnovers = { turnoverIn: "100", turnoverOut: "270" };
    expect(statusOf({ rows: chain, figures: turnovers }).unreconciled).toEqual([]);
    expect(statusOf({ rows: [...chain, ["-1"]] }).unreconciled).toEqual([0, 4]);
    expect(statusOf({ rows: bare }).unreconciled).toEqual([]);
  });

  it("ENG-07@engine, AC 2: a removed row gives a mismatch of its amount at the break", () => {
    const given = statusOf({
      rows: chain.filter((row) => row[0] !== "-250"),
      figures: { opening: "1000", closing: "830" },
    });
    expect(given).toMatchObject({ status: "mismatch", review: [1] });
    expect(given.difference).toEqual({ kind: "balance-chain", value: "-250" });
  });

  it("ENG-07@engine, AC 9: a chain and a previous closing balance that agrees verify", () => {
    const given = statusOf({ rows: chain, previous: previous() });
    expect(given.status).toBe("verified");
    expect(state(given, "previous-closing-balance").state).toBe("passed");
    expect(statusOf({ rows: chain, previous: previous({ closing: d("999") }) })).toMatchObject({
      status: "mismatch",
      difference: { kind: "previous-closing-balance", value: "-1" },
    });
    for (const other of [previous({ currency: "CHF" }), previous({ account: "other" })]) {
      expect(statusOf({ rows: chain, previous: other }).status).toBe("unverified");
    }
  });

  it("ENG-07@engine, FR 2: with an overlap the balance of the previous row before it is the start", () => {
    const overlap = previous({
      closing: d("737.5"),
      lastDate: day(1),
      rows: [
        { date: day(-2), balance: d("900") },
        { date: day(-1), balance: d("1000") },
        { date: day(1), balance: d("737.5") },
      ],
    });
    expect(statusOf({ rows: chain, previous: overlap }).status).toBe("verified");
    // The same day is an overlap.
    const sameDay = previous({ lastDate: day(0), rows: [{ date: day(0), balance: d("1000") }] });
    expect(statusOf({ rows: chain, previous: sameDay }).reason).toBe("periods-overlap");
    const hidden = { ...overlap, rows: [{ date: day(-1), balance: null }] };
    expect(statusOf({ rows: chain, previous: hidden }).reason).toBe("periods-overlap");
    const undated: RowSpec[] = [["-12.5", "987.5", null], ...chain.slice(1)];
    expect(statusOf({ rows: undated, previous: previous() }).reason).toBe("periods-overlap");
  });

  it("ENG-07@engine, AC 12: turnovers and counts by direction verify once the direction is known", () => {
    const rows: RowSpec[] = [["-100"], ["-100"], ["-100"], ["-200"], ["900"]];
    const figures = { turnoverOut: "500", turnoverIn: "900", countOut: "4", countIn: "1" };
    expect(statusOf({ rows, figures }).status).toBe("verified");
    const open: RowSpec[] = rows.map(() => [null]);
    expect(statusOf({ rows: open, figures }).status).toBe("unverified");
  });

  it("ENG-07@engine, AC 13: each account and currency has its status, the file the worst", () => {
    const eur = { rows: bare, figures: { opening: "1000", closing: "830" } };
    const file = decideStatus(book([eur, { rows: bare, currency: "CHF" }]));
    expect(file.groups.map((group) => group.status)).toEqual(["verified", "unverified"]);
    expect(file.status).toBe("unverified");
    const wrong = { rows: bare, currency: "CHF", figures: { opening: "1", closing: "1" } };
    expect(decideStatus(book([eur, wrong, { rows: bare }])).status).toBe("mismatch");
    expect(decideStatus(book([eur])).status).toBe("verified");
  });

  it("ENG-07@engine, edge case 1: one wrong amount marks its row and at most one neighbour", () => {
    const rows: RowSpec[] = [chain[0]!, ["-251", "737.5"], chain[2]!, chain[3]!];
    expect(statusOf({ rows, figures: { opening: "1000", closing: "830" } }).review).toEqual([1]);
    const balance: RowSpec[] = [chain[0]!, ["-250", "737"], chain[2]!, chain[3]!];
    expect(statusOf({ rows: balance, figures: { opening: "1000" } }).review).toEqual([1, 2]);
    const before: RowSpec[] = [
      ["-12.5", "1000"],
      ["-250", "987"],
      ["100", "737.5"],
      ["-7.5", "837.5"],
    ];
    expect(statusOf({ rows: before, balancePlace: "before" }).review).toEqual([0, 1]);
  });

  it("ENG-07@engine, edge case 3: without an opening balance the first row is noted and unverified", () => {
    const rows = Array.from({ length: 20 }, (_, i): RowSpec => ["-1", String(99 - i)]);
    expect(statusOf({ rows })).toMatchObject({
      status: "unverified",
      reason: "not-covered",
      unreconciled: [0],
    });
  });

  it("ENG-07@engine, edge case 4: a count alone does not verify", () => {
    const given = statusOf({ rows: bare, figures: { countIn: "1", countOut: "3" } });
    expect(given).toMatchObject({ status: "unverified", reason: "not-covered" });
  });

  it("ENG-07@engine, edge case 7: an overlap without row balances leaves the previous balance out", () => {
    const given = statusOf({ rows: chain, previous: previous({ lastDate: day(2) }) });
    expect(given).toMatchObject({ status: "unverified", reason: "periods-overlap" });
    expect(state(given, "previous-closing-balance")).toMatchObject({
      state: "impossible",
      because: "periods-overlap",
    });
  });

  it("IMP-17@engine, FR 1: any difference asks, with two variants and none chosen", () => {
    const tiny = "0.000000000000000001";
    const given = statusOf({ rows: [["1"]], figures: { opening: "0", closing: `1.${tiny.slice(2)}` } });
    expect(given.difference!.value).toBe(d(tiny).toFixed());
    expect(given.question).toEqual({
      key: "balance-mismatch",
      variants: ["apply-and-update-balance", "apply-without-balance-update"],
      chosen: null,
    });
    expect(statusOf({ rows: chain }).question).toBeNull();
  });

  it("IMP-17@engine, FR 3: a broken chain is a mismatch as much as the ends", () => {
    const rows: RowSpec[] = [chain[0]!, ["-250", "700"], chain[2]!];
    expect(statusOf({ rows }).question).not.toBeNull();
  });

  it("IMP-17@engine, AC 1: 1000.00 - 350.00 against 649.99 is -0.01", () => {
    const given = statusOf({ rows: [["-350.00"]], figures: { opening: "1000.00", closing: "649.99" } });
    expect(given).toMatchObject({ status: "mismatch", question: { chosen: null } });
    expect(given.difference).toEqual({ kind: "closing-balance", value: "-0.01" });
  });

  it("ENG-07@engine, FR 2: without operations only two balances that agree verify", () => {
    expect(statusOf({ rows: [], figures: { opening: "5", closing: "5" } }).status).toBe("verified");
    expect(statusOf({ rows: [], figures: { opening: "5" } }).reason).toBe("no-operations");
    expect(decideStatus(book([])).status).toBe("unverified");
  });

  it("ENG-07@engine, FR 2: the work grows with the operations, not their square", () => {
    const work = (n: number) => {
      const { ledger, groups } = book([
        {
          rows: Array.from({ length: n }, (_, i): RowSpec => ["1", String(i + 1)]),
          figures: { opening: "0", closing: String(n), turnoverIn: String(n), turnoverOut: "0" },
        },
      ]);
      let reads = 0;
      const records = new Proxy(ledger.records, {
        get: (target, key, self) => {
          reads++;
          return Reflect.get(target, key, self) as unknown;
        },
      });
      expect(decideStatus({ ledger: { records }, groups }).status).toBe("verified");
      return reads;
    };
    expect(work(4000) / work(400)).toBeLessThan(12);
  });

  it("ENG-07@engine, FR 2: a gap after the previous statement is not a mismatch", () => {
    const given = statusOf({
      rows: bare,
      previous: previous({ closing: d("500") }),
      figures: { opening: "1000", closing: "830" },
    });
    expect(given).toMatchObject({ status: "verified", question: null });
    expect(state(given, "previous-closing-balance").because).toBe("periods-gap");
  });

  it("ENG-07@engine, FR 2: only a later file with a readable opening of its own makes a gap", () => {
    const overlap = previous({
      closing: d("1000"),
      lastDate: day(0),
      rows: [{ date: day(-1), balance: d("1000") }],
    });
    const inside = statusOf({ rows: bare, previous: overlap, figures: { opening: "1500", closing: "1330" } });
    expect(inside).toMatchObject({
      status: "mismatch",
      difference: { kind: "previous-closing-balance", value: "-500" },
    });
    const tooLong = statusOf({
      rows: [
        ["-100", "1500"],
        ["-50", "1400"],
      ],
      balancePlace: "before",
      previous: previous({ closing: d("1000") }),
      figures: { opening: "1500.0000000000000000001", closing: "1350" },
    });
    expect(tooLong.status).toBe("mismatch");
  });
});
