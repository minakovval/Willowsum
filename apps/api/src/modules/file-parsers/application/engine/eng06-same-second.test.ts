// ENG-06@engine FR 3: operations of one printed second may be listed in another order than the one the balance column
// follows. Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAnswers, EngineInput, EngineReading } from "./types.ts";

const INPUT: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: null, holds: "money" },
};
const read = (lines: readonly string[], answers: EngineAnswers = {}, input = INPUT): EngineReading =>
  readEngineFile(new TextEncoder().encode(lines.join("\n")), input, answers, zlibUnzip);

const money = (cents: number) => (cents / 100).toFixed(2);

interface Op {
  readonly name: string;
  /** The day of May and the second of the day. */
  readonly day: number;
  readonly second: number;
  readonly amount: number;
  readonly fee?: number;
  readonly balance: number;
}

/** Operations of one account from `start`, one per amount; `twins` names those printed with the second of the one before. */
function account(amounts: readonly number[], twins: readonly number[], fees: readonly number[] = []): Op[] {
  let balance = 100000;
  let second = 36000;
  let day = 10;
  return amounts.map((amount, at) => {
    const fee = fees[at] ?? 0;
    balance += amount - fee;
    if (!twins.includes(at)) {
      second += 1807;
      day += 1;
    }
    return { name: `Shop ${at}`, day, second, amount, fee, balance };
  });
}

interface Layout {
  readonly newestFirst?: boolean;
  /** The order of printing, by place in the order of time; the order of time by default. */
  readonly order?: readonly number[];
  readonly unsigned?: boolean;
  readonly fees?: boolean;
  readonly before?: boolean;
  /** «timed» by default: the date and the time in one cell. */
  readonly moment?: "timed" | "apart" | "date" | "midnight";
}

const clock = (second: number) =>
  [second / 3600, (second / 60) % 60, second % 60]
    .map((n) => String(Math.floor(n)).padStart(2, "0"))
    .join(":");

function printed(ops: readonly Op[], layout: Layout = {}): string[] {
  const { moment = "timed", unsigned, fees, before } = layout;
  const inTime = layout.order ?? [...ops.keys()];
  const order = layout.newestFirst ? [...inTime].reverse() : inTime;
  const dated = ({ day, second }: Op) => {
    const date = `${day}.05.2026`;
    if (moment === "date") return date;
    if (moment === "apart") return `${date};${clock(second)}`;
    return `${date} ${moment === "midnight" ? "00:00:00" : clock(second)}`;
  };
  const header = [
    moment === "apart" ? "Date;Time" : "Date and time",
    "Description",
    "Amount",
    ...(fees ? ["Commission"] : []),
    "Balance",
  ].join(";");
  // The opening balance stands above the table, so that the first operation is checked too.
  const end = (name: string, cents: number) =>
    [name, ...Array<string>(header.split(";").length - 2).fill(""), money(cents)].join(";");
  // A file listed newest first prints no figures of the statement: its operations are what is looked at.
  const figures = !before && !layout.newestFirst;
  return [
    ...(figures ? [end("Opening balance", 100000)] : []),
    header,
    ...order.map((at) => {
      const op = ops[at]!;
      return [
        dated(op),
        op.name,
        money(unsigned ? Math.abs(op.amount) : op.amount),
        ...(fees ? [money(op.fee ?? 0)] : []),
        money(before ? op.balance - op.amount + (op.fee ?? 0) : op.balance),
      ].join(";");
    }),
    ...(figures ? [end("Closing balance", ops.at(-1)!.balance)] : []),
  ];
}

const operationsOf = (reading: EngineReading) =>
  reading.tables
    .flatMap((table) => table.operations)
    .map((o) => `${o.text} ${o.date} ${o.amount} ${o.balance}`)
    .sort();
const asked = (reading: EngineReading) => reading.open.map((field) => field.field).sort();
const chainOf = (reading: EngineReading) =>
  reading.status.groups.flatMap((group) =>
    group.checks.filter((check) => check.kind === "balance-chain").map((check) => check.state),
  );

const AMOUNTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800, -1200, 4400, -90, -610, -35, -1845];
const N = AMOUNTS.length;
/** The places two rows trade, by their places in the order of time. */
const swapped = (count: number, ...groups: readonly (readonly number[])[]) => {
  const order = [...Array(count).keys()];
  for (const group of groups) [...group].reverse().forEach((at, i) => (order[group[i]!] = at));
  return order;
};

/** The shuffled file reads as the file in the order of the balances does. */
function sameAsUnshuffled(ops: readonly Op[], order: readonly number[], layout: Layout = {}) {
  const straight = read(printed(ops, layout));
  const shuffled = read(printed(ops, { ...layout, order }));
  expect(chainOf(straight)).toEqual(["passed"]);
  expect(chainOf(shuffled)).toEqual(["passed"]);
  expect(operationsOf(shuffled)).toEqual(operationsOf(straight));
  expect(asked(shuffled)).toEqual(asked(straight));
  expect(shuffled.status.status).toBe(straight.status.status);
  return shuffled;
}

const GROUPS: readonly (readonly [string, readonly number[]])[] = [
  ["in the middle", [3, 4]],
  ["at the start", [0, 1]],
  ["at the end", [12, 13]],
  ["of three rows", [2, 3, 4]],
];

describe("ENG-06@engine FR 3: operations of one printed date and time", () => {
  for (const [where, group] of GROUPS) {
    const ops = account(AMOUNTS, group.slice(1));
    const order = swapped(N, group);
    for (const newestFirst of [false, true]) {
      const layout = { newestFirst };
      const way = newestFirst ? "newest first" : "oldest first";
      it(`ENG-06@engine FR 3: swapped ${where}, ${way}`, () => {
        const reading = sameAsUnshuffled(ops, order, layout);
        expect(reading.status.status).toBe(newestFirst ? "unverified" : "verified");
      });
    }
  }

  it("ENG-06@engine FR 3: a time column beside the date", () => {
    const ops = account(AMOUNTS, [4]);
    sameAsUnshuffled(ops, swapped(N, [3, 4]), { moment: "apart" });
  });

  it("ENG-06@engine FR 3: unsigned amounts ask no more than in the order of the balances", () => {
    for (const newestFirst of [false, true]) {
      sameAsUnshuffled(account(AMOUNTS, [3]), swapped(N, [2, 3]), { unsigned: true, newestFirst });
      sameAsUnshuffled(account(AMOUNTS, [1]), swapped(N, [0, 1]), { unsigned: true, newestFirst });
    }
  });

  it("ENG-06@engine FR 3: a fee beside the amount", () => {
    const fees = [0, 0, 0, 150, 250, 0, 0, 0];
    sameAsUnshuffled(account(AMOUNTS, [4], fees), swapped(N, [3, 4]), { fees: true });
    sameAsUnshuffled(account(AMOUNTS, [4], fees), swapped(N, [3, 4]), { fees: true, newestFirst: true });
  });

  it("ENG-06@engine FR 3: a balance printed before the operation", () => {
    sameAsUnshuffled(account(AMOUNTS, [4]), swapped(N, [3, 4]), { before: true });
    sameAsUnshuffled(account(AMOUNTS, [13]), swapped(N, [12, 13]), { before: true, newestFirst: true });
  });

  it("ENG-07@engine FR 2: two currencies in one balance column are ordered each by itself", () => {
    const lines = (order: readonly number[]) => {
      const uah = account(AMOUNTS, [3]);
      const usd = account(
        AMOUNTS.map((amount) => amount * 3),
        [3],
      );
      return [
        "Date and time;Description;Amount;Currency;Balance",
        ...order.flatMap((at) =>
          [uah, usd].map((ops, i) => {
            const op = ops[at]!;
            const code = i ? "USD" : "UAH";
            return `${op.day}.05.2026 ${clock(op.second)};${code} ${op.name};${money(op.amount)};${code};${money(op.balance)}`;
          }),
        ),
      ];
    };
    const straight = read(lines([...Array(N).keys()]));
    const shuffled = read(lines(swapped(N, [2, 3])));
    expect(chainOf(shuffled)).toEqual(chainOf(straight));
    expect(chainOf(straight).every((state) => state === "passed")).toBe(true);
    expect(operationsOf(shuffled)).toEqual(operationsOf(straight));
    expect(asked(shuffled)).toEqual(asked(straight));
  });

  it("ENG-06@engine FR 6: the operations of one day stand in the order of the balances", () => {
    const ops = account(AMOUNTS, [13]);
    const reading = read(printed(ops, { order: swapped(N, [12, 13]) }));
    const straight = read(printed(ops));
    expect(reading.status).toEqual(straight.status);
    expect(reading.status.groups[0]!.closing).toBe(String(ops.at(-1)!.balance / 100));
  });

  it("ENG-06@engine, edge case 10: a row missing outside, inside or beside the run reads as in the order of the balances", () => {
    const ops = account(AMOUNTS, [6, 7]);
    for (const gone of [2, 5, 6, 8, 11]) {
      const without = (order: readonly number[]) => order.filter((at) => at !== gone);
      // The columns and the direction answered: what is left to tell is whether the balances add up.
      const answers: EngineAnswers = {
        tables: {
          "2": { roles: { amount: 2, balance: 3 }, direction: [{ field: "table", value: "as-marked" }] },
        },
      };
      const straight = read(printed(ops, { order: without([...Array(N).keys()]) }), answers);
      const shuffled = read(printed(ops, { order: without(swapped(N, [5, 6, 7])) }), answers);
      expect(straight.status.status).toBe("mismatch");
      expect(shuffled.status.status).toBe("mismatch");
      expect(shuffled.status.groups[0]!.difference).toEqual(straight.status.groups[0]!.difference);
      expect(operationsOf(shuffled)).toEqual(operationsOf(straight));
      expect(operationsOf(shuffled)).toHaveLength(N - 1);
    }
  });

  for (const moment of ["timed", "date", "midnight"] as const) {
    const what = { timed: "different times", date: "a date alone", midnight: "a constant 00:00" }[moment];
    it(`ENG-06@engine FR 3: ${what}: nothing is reordered`, () => {
      const ops = account(AMOUNTS, moment === "timed" ? [] : [3]);
      const reading = read(printed(ops, { order: swapped(N, [2, 3]), moment }));
      expect(chainOf(reading)).not.toContain("passed");
      expect(reading.status.status).not.toBe("verified");
    });
  }
});

describe("ENG-06@engine FR 3: two lines of one second with one balance", () => {
  // The amounts above sum to 165.20; the row that takes it away and the row that brings it back share a second.
  const amounts = [10000, -500, 2000, -700, 1500, -300, 800, -1200, 4400, -90, 610, -16520, 16520];
  const ops = account(amounts, [11, 12]);
  const back = ops.at(-1)!;
  const missing = ops.filter((op) => op.amount !== -16520);

  it("ENG-06@engine FR 3: the row that equals the sum above stays an operation when a row is missing", () => {
    // With a row missing the columns are not proven by themselves: the person names them.
    const answers = {
      tables: {
        "2": { roles: { amount: 2, balance: 3 }, direction: [{ field: "table", value: "as-marked" }] },
      },
    } as const;
    const reading = read(printed(missing), answers);
    expect(reading.tables.flatMap((table) => table.operations).map((o) => o.text)).toContain(back.name);
    expect(reading.status.status).not.toBe("verified");
    expect(read(printed(ops)).status.status).toBe("verified");
  });
});

describe("ENG-06@engine FR 3: unsigned amounts of one second whose balances hold in two orders", () => {
  const shop = (amounts: readonly number[]) => {
    let balance = 100000;
    const lines = amounts.map((amount, at) => {
      balance += amount;
      return `${10 + at}.05.2026 10:00:0${at};Shop ${at};${money(Math.abs(amount))};${money(balance)}`;
    });
    return { lines, balance };
  };
  const ORDINARY = [-1010, -520, 10030, -2040, -750, 1560, -370, -880, -1290, 4400];

  /** Ordinary rows, then one second: its operations in the order of time, listed in `order`. */
  function statementOf(amounts: readonly number[], order: readonly number[]) {
    const { lines, balance: start } = shop(ORDINARY);
    let balance = start;
    const run = amounts.map((amount, at) => {
      balance += amount;
      return `25.05.2026 12:00:00;Tied ${at};${money(Math.abs(amount))};${money(balance)}`;
    });
    return [
      "Opening balance;;;1000.00",
      "Date and time;Description;Amount;Balance",
      ...lines,
      ...order.map((at) => run[at]!),
      `Closing balance;;;${money(balance)}`,
    ];
  }
  const answered: EngineAnswers = {
    tables: { "2": { direction: [{ field: "row", row: 2, value: "out" }] } },
  };

  it("ENG-06@engine FR 3: a sign that differs between two orders of one second is never verified", () => {
    // In time -20, +10, -30, +10. Listed so, the same balances also read as -10, -30, +20, -10 with the same end.
    const reading = read(statementOf([-2000, 1000, -3000, 1000], [1, 2, 0, 3]), answered);
    expect(reading.status.status).not.toBe("verified");
    expect(reading.open.length).toBeGreaterThan(0);
  });

  it("ENG-06@engine FR 3: no wrong sign is settled and nothing is a mismatch where a second order holds", () => {
    // In time -200, +100, -300; listed as the second, the third, the first.
    const amounts = [-20000, 10000, -30000];
    const lines = statementOf(amounts, [1, 2, 0]);
    for (const answers of [{}, answered]) {
      const reading = read(lines, answers);
      expect(reading.status.status).not.toBe("mismatch");
      expect(reading.status.status).not.toBe("verified");
      expect(reading.open.length).toBeGreaterThan(0);
      const unsettled = reading.open.some(({ field }) => field === "amount" || field === "direction");
      for (const operation of reading.tables.flatMap((table) => table.operations)) {
        const tiedRow = /^Tied (\d)$/.exec(operation.text ?? "");
        if (!tiedRow || unsettled) continue;
        expect(Number(operation.amount) * 100).toBe(amounts[Number(tiedRow[1])]);
      }
    }
  });
});

describe("ENG-06@engine: what rows of one printed second may not prove", () => {
  const HEADER = "Date and time;Description;Amount;Balance";

  it("ENG-06@engine FR 4: links of reordered rows do not prove the direction", () => {
    const lines = [
      HEADER,
      "05.05.2026 10:05:00;S5-0;23.00;978.00",
      "05.05.2026 10:05:00;S5-2;-6.50;948.50",
      "05.05.2026 10:05:00;S5-1;-23.00;955.00",
      "04.05.2026 10:04:00;S4-1;18.50;987.50",
      "04.05.2026 10:04:00;S4-0;24.50;969.00",
      "04.05.2026 10:04:00;S4-2;-32.50;955.00",
      "03.05.2026 10:03:00;S3-0;-27.00;944.50",
    ];
    const answers = { tables: { "1": { roles: { amount: 2, balance: 3 } } } };
    // Where the two signs may not close the direction it is asked about: the balances prove nothing.
    expect(asked(read(lines, answers, { ...INPUT, askSigns: true }))).toContain("direction");
    // ENG-03@engine FR 5: taken from the two signs without a question, still not proven.
    const reading = read(lines, answers);
    expect(reading.tables[0]!.bySign).toBe(true);
    expect(reading.status.status.startsWith("verified")).toBe(false);
  });

  it("ENG-06@engine, edge case 10: a break right after a run of one second keeps the columns open", () => {
    const lines = [
      "Opening balance;;;1000.00",
      HEADER,
      "02.05.2026 10:02:00;S2-0;-33.50;966.50",
      "03.05.2026 10:03:00;S3-0;-26.00;940.50",
      "04.05.2026 10:04:00;S4-0;-28.50;912.00",
      "05.05.2026 10:05:00;S5-0;-31.50;880.50",
      "06.05.2026 10:06:00;S6-0;6.50;887.00",
      "06.05.2026 10:06:00;S6-1;15.50;902.50",
      "06.05.2026 10:06:00;S6-2;12.50;915.00",
      "Closing balance;;;909.00",
    ];
    expect(asked(read(lines))).toContain("amount");
  });
});

/** A small seeded generator (mulberry32), so a failure repeats. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return { below, chance: (n: number) => below(n) === 0 };
}

/** A statement with runs of one second, each run shuffled; few distinct amounts, so that orders compete. */
function statement(seed: number) {
  const r = random(seed);
  // Nine rows of their own moment first: the links of a reordered run are no evidence (FR 4).
  const count = 12 + r.below(14);
  const few = r.chance(3);
  const amounts = Array.from({ length: count }, (_, at) => {
    // The first eight differ, so the links outside the runs are evidence enough by themselves.
    const size = at < 8 ? 2000 + at * 500 : few ? [500, 1000, 1500][r.below(3)]! : 100 + r.below(900) * 5;
    return r.chance(3) ? size : -size;
  });
  const twins: number[] = [];
  const order = [...amounts.keys()];
  for (let from = 0; from < count;) {
    const length = from >= 9 && r.chance(3) ? 2 + r.below(3) : 1;
    const end = Math.min(count, from + length);
    for (let at = from + 1; at < end; at++) twins.push(at);
    for (let at = end - 1; at > from; at--) {
      const other = from + r.below(at - from + 1);
      [order[at], order[other]] = [order[other]!, order[at]!];
    }
    from = end;
  }
  const layout: Layout = { newestFirst: r.chance(2), unsigned: r.chance(2), before: r.chance(4) };
  const ops = account(amounts, twins);
  return { r, ops, order, layout };
}

const RUNS = Number(process.env.PROPERTY_RUNS ?? 150);

describe("ENG-06@engine FR 3: random statements with shuffled runs of one second", () => {
  it(
    `ENG-06@engine FR 3: ${RUNS} statements: no proven direction is wrong`,
    { timeout: Math.max(60_000, RUNS * 100) },
    () => {
      let proven = 0;
      let passed = 0;
      let left = 0;
      for (let seed = 1; seed <= RUNS; seed++) {
        const { ops, order, layout } = statement(seed);
        const reading = read(printed(ops, { ...layout, order }));
        const straight = read(printed(ops, layout));
        const truth = new Map(ops.map((op) => [op.name, op.amount]));
        const found = reading.tables.flatMap((table) => table.operations);
        const unproven = reading.open.some(({ field }) => field === "direction" || field === "amount");
        for (const operation of found) {
          if (unproven || operation.amount === null) continue;
          expect(Number(operation.amount) * 100, `seed ${seed} ${operation.text}`).toBeCloseTo(
            truth.get(operation.text!)!,
          );
          proven++;
        }
        const texts = (of: EngineReading) =>
          of.tables
            .flatMap((table) => table.operations)
            .map((o) => o.text)
            .sort();
        // With open sides, an order that more than one row could continue is not searched for: it is asked about.
        if (layout.unsigned && found.length === 0 && texts(straight).length > 0) {
          left++;
          continue;
        }
        expect(texts(reading), `seed ${seed}`).toEqual(texts(straight));
        if (chainOf(straight).join() === "passed") {
          expect(chainOf(reading), `seed ${seed}`).toEqual(["passed"]);
          // Amounts of a direction still asked about are no reading yet.
          if (!unproven && !straight.open.some(({ field }) => field === "direction"))
            expect(operationsOf(reading), `seed ${seed}`).toEqual(operationsOf(straight));
          passed++;
        }
      }
      if (process.env.PROPERTY_RUNS) console.log({ proven, passed, left });
      expect(passed).toBeGreaterThan(RUNS / 3);
    },
  );

  it(
    `ENG-06@engine, edge case 10: ${RUNS} statements with a wrong or missing row are no more verified than in order`,
    { timeout: Math.max(60_000, RUNS * 100) },
    () => {
      for (let seed = 1; seed <= RUNS; seed++) {
        const { r, ops, order, layout } = statement(seed);
        const spoiled = r.below(ops.length);
        const removed = r.chance(2);
        const made = removed
          ? ops
          : ops.map((op, at) => (at === spoiled ? { ...op, amount: op.amount * 2 + 1 } : op));
        const kept = (all: readonly number[]) => (removed ? all.filter((at) => at !== spoiled) : all);
        const reading = read(printed(made, { ...layout, order: kept(order) }));
        const straight = read(printed(made, { ...layout, order: kept([...ops.keys()]) }));
        if (reading.status.status === "verified")
          expect(straight.status.status, `seed ${seed}`).toBe("verified");
      }
    },
  );
});

describe("ENG-06@engine FR 3: a fee on the row right after one second", () => {
  it("ENG-06@engine FR 3: the fee of the row after the run counts in its link", () => {
    const amounts = [-1010, -520, 10030, -2040, -750, 1560, -370, -880, -1290, 4400, -2300, -1700, 900];
    for (const newestFirst of [false, true])
      for (let after = 1; after < 12; after++) {
        const fees = amounts.map((_, at) => (at === after + 1 ? 35 : at === 1 ? 15 : 0));
        const ops = account(amounts, [after], fees);
        const order = [...amounts.keys()];
        [order[after - 1], order[after]] = [after, after - 1];
        const reading = read(printed(ops, { fees: true, newestFirst, order }));
        expect(chainOf(reading), `${after} ${newestFirst}`).toEqual(["passed"]);
        expect(operationsOf(reading)).toEqual(operationsOf(read(printed(ops, { fees: true, newestFirst }))));
      }
  });
});

describe("operations of one second in a file with a column of types", () => {
  const FILE = [
    "Date and time;Description;Type;Amount;Balance",
    "05.05.2026 10:05:28;Shop 0;Payment;35.30;979.60",
    "06.05.2026 10:06:35;Shop 1;Payment;40.40;939.20",
    "07.05.2026 10:07:42;Shop 2;Transfer;45.50;893.70",
    "08.05.2026 10:08:49;Shop 3;Payment;50.60;843.10",
    "09.05.2026 10:09:56;Shop 4;Deposit;55.70;898.80",
    "10.05.2026 10:00:03;Shop 5;Transfer;5.00;903.80",
    "11.05.2026 10:01:10;Shop 6;Transfer;5.00;898.80",
    "11.05.2026 10:01:10;Shop 7;Payment;5.00;893.80",
    "12.05.2026 10:02:17;Shop 8;Payment;5.00;888.80",
    "13.05.2026 10:03:24;Shop 9;Payment;15.00;873.80",
    "14.05.2026 10:04:31;Shop 10;Deposit;15.00;888.80",
    "14.05.2026 10:04:31;Shop 11;Payment;10.00;878.80",
    "14.05.2026 10:04:31;Shop 12;Transfer;5.00;883.80",
    "15.05.2026 10:05:38;Shop 13;Transfer;10.00;873.80",
  ];
  const TRUE = [
    "-35.3",
    "-40.4",
    "-45.5",
    "-50.6",
    "55.7",
    "5",
    "-5",
    "-5",
    "-5",
    "-15",
    "15",
    "-10",
    "5",
    "-10",
  ];

  it("ENG-03@engine FR 5: a type the balances move both ways is never one question, whatever the order of a second", () => {
    let answers: EngineAnswers = {};
    let reading = read(FILE, answers);
    if (reading.open[0]?.field === "amount") {
      answers = reading.open[0].variants[0]!.answers;
      reading = read(FILE, answers);
    }
    expect(JSON.stringify(reading.open)).not.toContain('"type":"Transfer"');
    const operations = reading.tables.flatMap((table) => table.operations);
    expect(operations).toHaveLength(TRUE.length);
    for (const [at, { amount }] of operations.entries()) expect([null, TRUE[at]]).toContain(amount);
  });

  it("ENG-03@engine FR 5: a type that keeps one side stays one question where the order of a second is open", () => {
    const file = [
      "Date and time;Description;Type;Amount;Balance",
      "15.05.2026 10:05:28;Shop 0;Payment;35.30;979.60",
      "16.05.2026 10:06:35;Shop 1;Transfer;40.40;939.20",
      "17.05.2026 10:07:42;Shop 2;Deposit;45.50;984.70",
      "18.05.2026 10:08:49;Shop 3;Payment;50.60;934.10",
      "19.05.2026 10:09:56;Shop 4;Deposit;15.00;949.10",
      "19.05.2026 10:09:56;Shop 5;Payment;10.00;939.10",
      "19.05.2026 10:09:56;Shop 6;Deposit;5.00;944.10",
      "20.05.2026 10:00:03;Shop 7;Payment;12.70;931.40",
      "21.05.2026 10:01:10;Shop 8;Deposit;60.00;991.40",
      "22.05.2026 10:02:17;Shop 9;Transfer;21.15;970.25",
    ];
    let reading = read(file);
    if (reading.open[0]?.field === "amount") reading = read(file, reading.open[0].variants[0]!.answers);
    // Three types, so three questions: the type that keeps one side is asked about once, not row by row.
    const asks = reading.open.map(
      (field) => `${field.field} ${/"type":"(\w+)"/.exec(JSON.stringify(field.variants))?.[1]}`,
    );
    expect(asks).toEqual(["direction Payment", "direction Transfer", "direction Deposit"]);
  });
});
