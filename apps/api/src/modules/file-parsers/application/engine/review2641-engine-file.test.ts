// Review of #2641: what the composed reading must not lose, hide or let through. Every file is invented.
import { DomainError } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { book, num, row, text } from "../../domain/engine/excel/testing.ts";
import { fitting, shapedAnswers } from "./answers.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineInput, EngineRejected, EngineTableAnswers } from "./types.ts";

const INPUT: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: null, holds: "money" },
};
const AMOUNTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];
const rows = (date = (at: number) => `${13 + at}.05.2026`, start = 100000) => {
  let balance = start;
  return AMOUNTS.map((amount, at) => {
    balance += amount;
    return `${date(at)};Shop ${at};${(amount / 100).toFixed(2)};${(balance / 100).toFixed(2)}`;
  });
};
const HEADER = "Date;Description;Amount;Balance";
const PROVEN = ["Opening balance;;;1000", HEADER, ...rows()];
const readBytes = (bytes: Uint8Array, answers: unknown = {}, input = INPUT) =>
  readEngineFile(bytes, input, answers, zlibUnzip);
const read = (lines: readonly string[], answers: unknown = {}, input = INPUT) =>
  readBytes(new TextEncoder().encode(lines.join("\n")), answers, input);

const sheet = (start: number) =>
  ["Opening balance;;;" + start / 100, HEADER, ...rows(undefined, start)]
    .map((line, at) =>
      row(
        at + 1,
        ...line
          .split(";")
          .map((cell, i) => (/^-?\d+(\.\d+)?$/.test(cell) ? num : text)(`${"ABCD"[i]}${at + 1}`, cell)),
      ),
    )
    .join("");
const TWO = book({
  sheets: [
    { name: "May", rows: sheet(100000) },
    { name: "June", rows: sheet(500000) },
  ],
});

describe("review of #2641: money and operations are never lost in silence", () => {
  it("ENG-08: a dated sum in one cell outside the table removes verified", () => {
    const reading = read(["12.05.2026 Refund 250", "", ...PROVEN]);
    expect(reading.unplaced).toEqual([0]);
    expect(reading.status.status).toBe("unverified");
  });

  it.each(["Refund;250", "Refund;-250"])("ENG-08: an undated sum outside the table is told: %s", (line) => {
    expect(read([line, "", ...PROVEN]).unplaced).toEqual([0]);
  });

  it("ENG-08: ordinary header and footer lines are not told", () => {
    const reading = read([
      "Report year;2026",
      "Page 1 of 2",
      "Period;01.05.2026 - 31.05.2026",
      "Statement;No 12",
      ...PROVEN,
    ]);
    expect(reading.unplaced).toEqual([]);
    expect(reading.status.status).toBe("verified");
  });

  it("ENG-08: rows the search calls operations and nobody counts are told", () => {
    const lines = [HEADER, ...rows((at) => `${13 + at}.05`)];
    expect(read(lines).unplaced).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("ENG-08: a replaced character marks its row for review", () => {
    const reading = read(PROVEN.map((line) => line.replace("Shop 2", "Sh\ufffdp 2")));
    expect(reading.replaced).toEqual([4]);
    expect(reading.review).toBe(true);
  });
});

describe("review of #2641: the file status", () => {
  const owners = (second: string) => ({
    accounts: { split: "several", owners: { "0": "acc-1", "1": second } },
  });

  it("ENG-05@engine FR 5: an open owner keeps the file from verified", () => {
    expect(readBytes(TWO, owners("acc-2")).status.status).toBe("verified");
    expect(readBytes(TWO, { accounts: { split: "several" } }).status.status).toBe("unverified");
  });

  it("ENG-05@engine FR 5: a skipped block has no status in the file", () => {
    const reading = readBytes(TWO, owners("skip"));
    expect(reading.status.groups.map((group) => group.account)).toEqual(["acc-1"]);
    expect(reading.status.status).toBe("verified");
  });

  const cellsOf = (lines: readonly string[]) =>
    lines
      .map((line, at) =>
        row(
          at + 1,
          ...line
            .split(";")
            .map((cell, i) => (/^-?\d+(\.\d+)?$/.test(cell) ? num : text)(`${"ABCDE"[i]}${at + 1}`, cell)),
        ),
      )
      .join("");
  const pair = (copy: readonly string[]) =>
    book({
      sheets: [
        { name: "May", rows: cellsOf(PROVEN) },
        { name: "Copy", rows: cellsOf(copy) },
      ],
    });
  const NAMED = PROVEN.map((line, at) => (at === 0 ? line : `${line};${at === 1 ? "Currency" : "UAH"}`));
  const TOTALS = [
    "Opening balance;;1000",
    "Date;Description;Amount",
    ...rows().map((line) => line.slice(0, line.lastIndexOf(";"))),
    "Closing balance;;1062",
  ];
  const ROLES = { tables: { "12": { roles: { amount: 2, balance: null } } } };

  it.each([
    ["a currency", NAMED, {}],
    ["no balance", TOTALS, ROLES],
  ])("ENG-07@engine FR 2: a copy that prints %s is not verified in the same account", (_, copy, more) => {
    const file = pair(copy);
    const apart = readBytes(file, { ...more, ...owners("skip") });
    expect(apart.status.status).toBe("verified");
    for (const accounts of [owners("acc-1").accounts, { split: "one", owners: { "0": "acc-1" } }]) {
      const reading = readBytes(file, { ...more, accounts });
      expect(reading.rejected).toEqual([]);
      expect(reading.status.status).toBe("unverified");
    }
  });

  it("ENG-07@engine FR 2: an equal row with another balance in the next sheet stays verified", () => {
    const next = ["Opening balance;;;1062", HEADER, "20.05.2026;Shop 7;-8.00;1054.00"];
    const june = rows((at) => `${13 + at}.06.2026`, 105400);
    expect(readBytes(pair([...next, ...june])).status.status).toBe("verified");
  });

  const UTF = [HEADER + ";Currency", ...rows().map((line) => `${line};UAH`)];
  const before = (closing: string): EngineInput => ({
    ...INPUT,
    account: { id: "acc-1", currency: "UAH", holds: "money" },
    previous: { account: "acc-1", currency: "UAH", closing, lastDate: "2026-04-30", rows: [] },
  });

  it("ENG-07@engine FR 2: the statement before of another owner proves nothing", () => {
    expect(read(UTF, {}, before("1000.00")).status.status).toBe("verified");
    const other = read(UTF, { accounts: { owners: { "0": "acc-2" } } }, before("1000.00"));
    expect(other.status.status).toBe("unverified");
  });

  it("ENG-07@engine FR 8: a mismatch tells its difference and what to look at", () => {
    const { status } = read(UTF, {}, before("5.00"));
    expect(status.status).toBe("mismatch");
    expect(status.groups[0]!.difference).toEqual({ kind: "previous-closing-balance", value: "-995" });
    expect(status.groups[0]!.review).toHaveLength(1);
  });

  const withNames = (high: readonly number[]) =>
    new Uint8Array(
      Buffer.from(PROVEN.join("\n").replace("Shop 0", `a${String.fromCharCode(...high)}b`), "latin1"),
    );

  it("ENG-08@engine FR 8: an encoding only the descriptions depend on does not block", () => {
    const reading = readBytes(withNames([128, 138]));
    expect(reading.open.find((one) => one.field === "encoding")).toMatchObject({ blocks: false });
    expect(reading.status.status).toBe("verified");
  });

  it("ENG-08@engine FR 8: under an encoding the figures hang on nothing is verified", () => {
    const lines = PROVEN.map((line, at) => (at > 1 ? line.replace(/;([\d.]+)$/, ";\u00a3$1") : line));
    const reading = readBytes(new Uint8Array(Buffer.from(lines.join("\n"), "latin1")));
    expect(reading.open.find((one) => one.field === "encoding")).toMatchObject({ blocks: true });
    expect(reading.status.status).toBe("unverified");
    expect(reading.review).toBe(true);
  });
});

describe("review of #2641: answers and what is shown back", () => {
  it("ENG-08@engine FR 6: each old year is asked, and confirming one does not confirm another", () => {
    const lines = [
      HEADER,
      ...rows((at) => `${13 + at}.05.2015`),
      "",
      "Posted;Payee;Sum;Rest",
      ...rows((at) => `${13 + at}.06.1996`, 50000),
    ];
    const asked = read(lines).open.filter((one) => one.field === "old-year");
    expect(asked.map((one) => one.variants[0]!.answers.oldYear)).toEqual([2015, 1996]);
    const half = read(lines, asked[0]!.variants[0]!.answers);
    const rest = half.open.filter((one) => one.field === "old-year");
    expect(rest.map((one) => one.variants[0]!.answers.oldYear)).toEqual([[2015, 1996]]);
    const all = read(lines, rest[0]!.variants[0]!.answers);
    expect(all.open.map((one) => one.field)).not.toContain("old-year");
    expect(all.rejected).toEqual([]);
  });

  it("ENG-05@engine FR 6: a column heading shows 4 digits", () => {
    const reading = read([
      ...PROVEN,
      "",
      `${HEADER};Card 4111111111111111`,
      ...rows((at) => `${13 + at}.06.2026`, 50000).map((line) => `${line};a`),
    ]);
    expect(reading.tables[1]!.columns[4]!.header).toBe("Card \u20261111");
  });

  it("ENG-05@engine FR 6: a state value with an account number is not shown whole, and is still answerable", () => {
    const iban = "UA213223130000026007233566001";
    const lines = [
      `${HEADER};Status`,
      ...rows().map((line, at) => `${line};${at ? "Done" : `Pending ${iban}`}`),
    ];
    const reading = read(lines);
    expect(JSON.stringify(reading)).not.toContain(iban.slice(4, -4));
    const asked = (of: typeof reading) =>
      of.open
        .filter((one) => one.field === "state")
        .map((one) => one.variants[0]!.answers.tables!["1"]!.states!.at(-1)!.value);
    const field = reading.open.find((one) => one.field === "state")!;
    expect(asked(reading)[0]).toBe("#1");
    for (const variant of field.variants) {
      const after = read(lines, variant.answers);
      expect(after.rejected).toEqual([]);
      expect(asked(after)).not.toContain("#1");
      expect(JSON.stringify(after)).not.toContain(iban.slice(4, -4));
    }
  });

  it("ENG-08@engine FR 7: a state written «#3» is not taken for the state of record 3", () => {
    const states = ["#3", "Done", "Hold UA213223130000026007233566001"];
    const lines = [`${HEADER};Status`, ...rows().map((line, at) => `${line};${states[at] ?? "Done"}`)];
    const offered = read(lines).open.flatMap((one) =>
      one.field === "state" ? [one.variants[0]!.answers.tables!["1"]!.states![0]!.value] : [],
    );
    expect(offered).toEqual(["#1", "Done", "#3"]);
  });

  const shaped = (answers: unknown) => {
    const rejected: EngineRejected[] = [];
    return { answers: shapedAnswers(answers, rejected), rejected };
  };

  it("ENG-08@engine FR 9: a rate date is an ISO date and a list is bounded", () => {
    const table = (field: string, value: unknown) => shaped({ tables: { "1": { [field]: value } } });
    for (const rateDate of [5, "", "01.05.2026", "2026-02-30"]) {
      expect(table("debited", [{ record: 1, value: "1", rateDate }]).rejected).toEqual([
        { code: "ANSWER_SHAPE", table: 1, field: "debited" },
      ]);
    }
    expect(table("debited", [{ record: 1, value: "1", rateDate: "2026-05-01" }]).rejected).toEqual([]);
    const long = Array.from({ length: 1001 }, () => ({ value: "x", meaning: "passed" }));
    expect(table("states", long).rejected).toHaveLength(1);
  });

  it("ENG-08: nothing of the caller's own comes back: an unknown key, a free-text owner", () => {
    expect(shaped({ tables: { "1": { "Jane Roe": 1 } } }).rejected).toEqual([
      { code: "ANSWER_SHAPE", table: 1, field: "unknown" },
    ]);
    const owner = shaped({ accounts: { owners: { "0": "Jane Roe, savings" } } });
    expect(owner.rejected).toEqual([{ code: "ANSWER_SHAPE", table: null, field: "owners" }]);
    expect(owner.answers.accounts?.owners).toBeUndefined();
  });

  const states = (count: number): EngineTableAnswers => ({
    states: Array.from({ length: count }, (_, at) => ({ value: `v${at}`, meaning: "passed" })),
  });

  it("ENG-08: a fault of the code is not told as the person's wrong answer", () => {
    const fault = () => {
      throw new TypeError("fault");
    };
    expect(() => fitting(1, states(1), (own) => (own.states ? fault() : null), [])).toThrow(TypeError);
    expect(() => fitting(1, states(4), (own) => (own.states?.length === 2 ? fault() : bad(own)), [])).toThrow(
      TypeError,
    );
  });

  const bad = (own: EngineTableAnswers) => {
    if (own.states?.length) throw new DomainError("ANSWER_INVALID", "no such state");
    return null;
  };

  it("ENG-08: a long list of refused items costs a few tries, and every item is listed", () => {
    let tries = 0;
    const rejected: EngineRejected[] = [];
    fitting(1, states(1000), (own) => (tries++, bad(own)), rejected);
    expect(tries).toBeLessThan(60);
    expect(rejected).toHaveLength(1000);
  });
});
