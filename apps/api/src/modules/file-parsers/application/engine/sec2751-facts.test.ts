// ENG-09: what may be called a proof of the file. Security review of #2751; every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import type { SearchResult } from "../../domain/engine/index.ts";
import { factsOf } from "./facts.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAccount, EngineAnswers, EngineTableAnswers } from "./types.ts";

const AMOUNTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];
const plain = (cents: number) => (cents / 100).toFixed(2);
const day = (at: number) => `${13 + at}.05.2026`;
const tableOf = (
  lines: readonly string[],
  holds: EngineAccount["holds"],
  own: EngineTableAnswers = {},
  first = "2",
) => {
  const answers: EngineAnswers = { tables: { [first]: own } };
  const input = { uploadedOn: "2026-07-01", account: { id: "acc-1", currency: null, holds } };
  return readEngineFile(new TextEncoder().encode(lines.join("\n")), input, answers, zlibUnzip).tables[0]!;
};
const factsIn = (...given: Parameters<typeof tableOf>) => tableOf(...given).facts!;
const single = (balances?: (balance: number, at: number) => number) => {
  let balance = 100000;
  return [
    "Opening balance;;;1000.00",
    "Date;Description;Amount;Balance",
    ...AMOUNTS.map((cents, at) => {
      balance += cents;
      return `${day(at)};Shop ${at};${plain(cents)};${plain(balances?.(balance, at) ?? balance)}`;
    }),
  ];
};
const pair = () => {
  let balance = 100000;
  return [
    "Opening balance;;;;1000.00",
    "Date;Description;Debit;Credit;Balance",
    ...AMOUNTS.map((cents, at) => {
      const sides = cents < 0 ? [plain(-cents), ""] : ["", plain(cents)];
      return `${day(at)};Shop ${at};${sides.join(";")};${plain((balance += cents))}`;
    }),
  ];
};

describe("ENG-09 a person's word is never told as the file's proof", () => {
  it.each(["money", "debt"] as const)(
    "ENG-09@engine FR 12: a direction that follows from the answer «%s» is the person's",
    (moneyOrDebt) => {
      const facts = factsIn(single(), "debt", { moneyOrDebt });
      const rule = moneyOrDebt === "money" ? "as-marked" : "reversed";
      expect(facts.direction).toEqual({ value: { rule }, basis: "person", columns: [2] });
      // Which column is the amount the balances prove under both answers.
      expect(facts.amount).toEqual({ value: "single", basis: "proof", columns: [2] });
    },
  );

  it.each(["money", "debt"] as const)(
    "ENG-09@engine FR 12: the outgoing one of two columns that follows from the answer «%s» is the person's",
    (moneyOrDebt) => {
      const facts = factsIn(pair(), "debt", { moneyOrDebt });
      const columns = moneyOrDebt === "money" ? [2, 3] : [3, 2];
      expect(facts.amount).toEqual({ value: "debit-credit", basis: "person", columns });
      expect(facts.balance).toEqual({ value: "printed", basis: "proof", columns: [4] });
      expect(facts.direction?.basis).toBe(moneyOrDebt === "money" ? "person" : undefined);
    },
  );

  it("ENG-09@engine FR 12: an answer the file already proves, or refuses, takes nothing from its proof", () => {
    for (const moneyOrDebt of ["money", "debt"] as const) {
      expect(factsIn(single(), "money", { moneyOrDebt }).direction?.basis).toBe("proof");
      expect(factsIn(pair(), "money", { moneyOrDebt }).amount?.basis).toBe("proof");
    }
  });

  it("ENG-09@engine FR 12: a direction of columns the person named is the person's", () => {
    const facts = factsIn(single(), "money", { roles: { amount: 2, balance: 3 } });
    expect(facts.balance).toEqual({ value: "printed", basis: "person", columns: [3] });
    expect(facts.direction).toEqual({ value: { rule: "as-marked" }, basis: "person", columns: [2] });
  });

  it("ENG-09@engine FR 12: a balance that breaks the chain proves no columns", () => {
    const facts = factsIn(
      single((balance, at) => (at === 4 ? balance + 100 : balance)),
      "money",
    );
    expect(facts).not.toHaveProperty("amount");
    expect(facts).not.toHaveProperty("balance");
    expect(facts).not.toHaveProperty("direction");
  });

  it("ENG-09@engine FR 12: two columns the balances fit equally well prove neither", () => {
    let balance = 100000;
    const mirrored = [
      "Opening balance;;;;1000.00",
      "Date;Description;Amount;Total;Balance",
      ...AMOUNTS.map(
        (cents, at) => `${day(at)};Shop ${at};${plain(cents)};${plain(-cents)};${plain((balance += cents))}`,
      ),
    ];
    const facts = factsIn(mirrored, "money");
    expect(facts).not.toHaveProperty("amount");
    expect(facts).not.toHaveProperty("direction");
  });

  it("ENG-09@engine FR 12: balances below zero that one mark breaks prove no columns, whatever is answered", () => {
    const rows = [
      "10.00;D;2010.00",
      "5.00;D;2015.00",
      "100.00;C;1915.00",
      "20.00;C;1935.00",
      "7.00;D;1942.00",
    ];
    rows.push("15.00;C;1927.00", "3.00;D;1930.00", "8.00;D;1938.00");
    const lines = [
      "Date;Description;Amount;D/C;Balance",
      ...rows.map((cells, at) => `${day(at)};Shop ${at};${cells}`),
    ];
    const facts = factsIn(lines, "money", { direction: [{ field: "table", value: "as-marked" }] }, "1");
    expect(facts).not.toHaveProperty("amount");
    expect(facts).not.toHaveProperty("balance");
  });
});

type Role = readonly [value: string | null, basis: string];
interface Parts {
  readonly cells?: readonly (readonly string[])[];
  readonly columns?: readonly Role[];
  readonly kept?: EngineTableAnswers;
  readonly [part: string]: unknown;
}
const figure = (basis = "proof", value = "dot") => ({
  excel: false,
  allows: () => false,
  rule: { basis, value },
});
const order = (value: string | null, basis = "proof") => ({ rule: { value, basis } });
/** A decided table made by hand: each guard alone, whatever else the search would have refused before it. */
const told = ({ cells, columns, kept = {}, ...parts }: Parts) => {
  const result = {
    columns: (
      columns ?? [
        ["amount", "proof"],
        ["balance", "proof"],
      ]
    ).map(([value, basis]) => ({ value, basis })),
    dataRecords: (cells ?? [["-1.50", "2.50"]]).map((_, at) => at),
    dateColumns: [],
    dates: null,
    numberColumns: new Map([
      [0, figure()],
      [1, figure()],
    ]),
    amount: 0,
    balance: 1,
    chosenBy: "proof",
    chain: "holds",
    direction: { kind: "sign", rule: { value: "as-marked", basis: "proof" } },
    feeIncluded: null,
    ...parts,
  } as unknown as SearchResult;
  return factsOf({ cells: cells ?? [["-1.50", "2.50"]], numeric: () => false }, result, kept, "proof");
};
const FEE: Parts = {
  cells: [["-1.50", "2.50", "0.10", "0.20"]],
  columns: [
    ["amount", "proof"],
    ["balance", "proof"],
    ["fee", "strong"],
    [null, "open"],
  ],
  feeIncluded: false,
};

describe("ENG-09 each guard of a fact holds alone", () => {
  it("ENG-09@engine FR 12: the hand-made table tells its facts, so the refusals below are the guards'", () => {
    expect(Object.keys(told({}).facts)).toEqual(["amount", "balance", "number", "direction"]);
    expect(told(FEE).facts.fee).toEqual({ value: "separate", basis: "proof", columns: [2] });
  });

  it("ENG-09@engine FR 12: no proven choice of columns, no amount, balance, direction or fee", () => {
    const { facts } = told({ ...FEE, chosenBy: null });
    expect(Object.keys(facts)).toEqual(["number"]);
  });

  it.each(["strong", "open"])(
    "ENG-09@engine FR 12: a role that is only %s gives no fact and no look",
    (basis) => {
      const { facts, looks } = told({
        columns: [
          ["amount", basis],
          ["balance", basis],
        ],
      });
      expect(facts).toEqual({});
      expect(looks.map((look) => look.type)).toEqual([null, null]);
    },
  );

  it("ENG-09@engine FR 12: a direction needs its own proof and proven amount columns", () => {
    const open = { kind: "sign", rule: { value: "as-marked", basis: "open" } };
    expect(told({ direction: open }).facts).not.toHaveProperty("direction");
    const amount = told({
      columns: [
        ["amount", "strong"],
        ["balance", "proof"],
      ],
    });
    expect(amount.facts).not.toHaveProperty("direction");
  });

  it("ENG-09@engine FR 12: a pair read the other way round, and a rule by type words, are not told", () => {
    const columns: Role[] = [
      ["debit", "proof"],
      ["credit", "proof"],
    ];
    const sides = { columns, amount: { out: 0, in: 1 }, balance: null };
    const rule = { value: "reversed", basis: "proof" };
    expect(told({ ...sides, direction: { kind: "columns", rule } }).facts).not.toHaveProperty("direction");
    expect(told({ direction: { kind: "type", rule } }).facts).not.toHaveProperty("direction");
  });

  it("ENG-09@engine FR 12: «no balance» is not told beside another column of figures", () => {
    expect(told({ balance: null }).facts).not.toHaveProperty("balance");
    const alone = told({ balance: null, numberColumns: new Map([[0, figure()]]) });
    expect(alone.facts.balance).toEqual({ value: "none", basis: "proof", columns: [] });
  });

  it("ENG-09@engine FR 12: a fee is told only of one column and only by a chain that holds", () => {
    const two = [...FEE.columns!.slice(0, 3), ["fee", "strong"] as const];
    expect(told({ ...FEE, columns: two }).facts).not.toHaveProperty("fee");
    expect(told({ ...FEE, chain: "broken" }).facts).not.toHaveProperty("fee");
    expect(told({ ...FEE, balance: null }).facts).not.toHaveProperty("fee");
    const answered = told({ ...FEE, chain: "broken", kept: { feeIncluded: false } });
    expect(answered.facts.fee).toEqual({ value: "separate", basis: "person", columns: [2] });
    expect(told({ ...FEE, chosenBy: "person" }).facts.fee?.basis).toBe("person");
  });

  it("ENG-09@engine FR 2: a mark nothing decides is not told, and two marks give no fact of the table", () => {
    const marks = (first: object, second: object) =>
      told({
        numberColumns: new Map([
          [0, first],
          [1, second],
        ]),
      });
    const open = marks(figure("open"), figure("open"));
    expect(open.looks.map((look) => look.decimalMark)).toEqual([null, null]);
    expect(open.facts).not.toHaveProperty("number");
    const mixed = marks(figure(), figure("proof", "comma"));
    expect(mixed.looks.map((look) => look.decimalMark)).toEqual([".", ","]);
    expect(mixed.facts).not.toHaveProperty("number");
  });

  const dates = (cells: readonly (readonly string[])[], columns: readonly object[], primary: object | null) =>
    told({
      cells,
      columns: [
        ["date", "proof"],
        ["posting-date", "proof"],
      ],
      amount: null,
      balance: null,
      dateColumns: [0, 1],
      dates: { columns, primary },
    });

  it("ENG-09@engine FR 2: an open order, and a column with a cell that is no date, tell nothing", () => {
    const both = [order("dmy", "open"), order("dmy")];
    const { looks, facts } = dates(
      [
        ["01.05.2026", "13.05.2026"],
        ["02.05.2026", "later"],
      ],
      both,
      null,
    );
    expect(looks[0]).toMatchObject({ type: "date", dateOrder: null });
    expect(looks[1]).toMatchObject({ type: null, dateOrder: null });
    expect(facts).toEqual({});
  });

  it("ENG-09@engine FR 12: a primary date the file only suggests is not told", () => {
    const both = [order("dmy"), order("dmy")];
    const primary = { value: "1", basis: "proof", because: "header" };
    expect(dates([["13.05.2026", "14.05.2026"]], both, primary).facts).not.toHaveProperty("primaryDate");
  });
});
