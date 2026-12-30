// ENG-01@engine over the whole file: damaged and unusual files are read right or say so. Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { chooseReading, splitTable } from "../../domain/engine/index.ts";
import { linesOf, splitByDelimiter } from "../../domain/engine/table/records.ts";
import { TABLE_LIMITS } from "../../domain/table.ts";
import { expectLinearGrowth } from "../../growth.test-helper.ts";
import { comparable, readEngineFile, uncheckedOf } from "./read-engine-file.ts";
import type { EngineAnswers, EngineInput, EngineReading } from "./types.ts";

const INPUT: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: null, holds: "money" },
};
const utf8 = (text: string) => new TextEncoder().encode(text);
const read = (bytes: Uint8Array, answers: EngineAnswers = {}): EngineReading =>
  readEngineFile(bytes, INPUT, answers, zlibUnzip);
const operationsOf = (reading: EngineReading) => reading.tables.flatMap((table) => table.operations);
const amountsOf = (reading: EngineReading) => operationsOf(reading).map((o) => o.amount);
const fieldOf = (reading: EngineReading, field: string) => reading.open.find((one) => one.field === field);

const HEADER = "Date;Payee;Amount;Balance";
const AMOUNTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];
const PRINTED = ["-10", "-5", "100", "-20", "-7", "15", "-3", "-8"];
/** An opening balance, the header and eight rows with their running balance. */
const statement = (payee: (at: number) => string): string[] => {
  let cents = 100000;
  const rows = AMOUNTS.map((amount, at) => {
    cents += amount;
    return `${13 + at}.05.2026;${payee(at)};${(amount / 100).toFixed(2)};${(cents / 100).toFixed(2)}`;
  });
  return ["Opening balance;;;1000.00", HEADER, ...rows];
};
const TABLE = statement((at) => (at % 2 ? "Café" : "Çağdaş")).join("\n");

describe("ENG-01@engine a damaged file", () => {
  it("ENG-01@engine FR 3: damaged UTF-8 blocks, offers UTF-8 first, and the answer reads the file", () => {
    const bytes = Uint8Array.from([...utf8(`${TABLE}\n21.05.2026;x`), 0x85, ...utf8("y;-1.00;1061.00\n")]);
    const asked = read(bytes);
    const field = fieldOf(asked, "encoding")!;
    expect(field.blocks).toBe(true);
    expect(field.variants[0]!.answers).toEqual({ encoding: "utf-8" });
    expect(field.variants.length).toBeGreaterThan(1);
    expect(asked.status.status).not.toBe("verified");

    const answered = read(bytes, { encoding: "utf-8" });
    expect(answered.rejected).toEqual([]);
    expect(fieldOf(answered, "encoding")).toBeUndefined();
    expect(amountsOf(answered)).toEqual([...PRINTED, "-1"]);
    expect(operationsOf(answered)[0]!.text).toBe("Çağdaş");
  });

  it("ENG-01@engine FR 3: the end mark is ignored also under an answered encoding", () => {
    // One é of a single-byte page among plain letters: an ordinary open encoding.
    const [before, after] = statement((at) => (at ? "Bar" : "Caf#"))
      .join("\n")
      .split("#");
    const rows = Uint8Array.from([...utf8(before!), 0xe9, ...utf8(`${after}\n`), 0x1a]);
    const asked = read(rows);
    const answer = fieldOf(asked, "encoding")?.variants[1]?.answers ?? {};
    for (const reading of [asked, read(rows, answer)]) {
      expect(reading.rejected).toEqual([]);
      expect(amountsOf(reading)).toEqual(PRINTED);
      expect(reading.report).toHaveLength(read(rows.subarray(0, -1)).report.length);
    }
  });
});

describe("ENG-01@engine a cell over the ceiling", () => {
  const file = (cell: string) => utf8(`Date;Payee;Amount\n01.03.2026;${cell};-4.00\n`);
  const over = TABLE_LIMITS.maxCellChars + 1;

  it("ENG-01@engine FR 7: refuses the file, and a cell at the ceiling does not", () => {
    expect(read(file("a".repeat(over))).refused).toBe("cell-too-long");
    expect(read(file(`"${";".repeat(over)}"`)).refused).toBe("cell-too-long");
    expect(read(file("a".repeat(TABLE_LIMITS.maxCellChars))).refused).toBeNull();
  });

  it("ENG-01@engine FR 7: a huge run of doubled quotes is refused before the split", () => {
    const bytes = file(`"${'""a'.repeat(3_000_000)}"`);
    const from = performance.now();
    expect(read(bytes).refused).toBe("cell-too-long");
    expect(performance.now() - from).toBeLessThan(2000);
  });

  it("ENG-02@engine FR 3: a quoted cell of repeated quotes over the ceiling is refused, not unquoted", () => {
    // The delimiters inside keep the run short for the look before the split.
    const text = `a;"${'"";'.repeat(TABLE_LIMITS.maxCellChars)}"\n`;
    const lines = linesOf(text);
    if (typeof lines === "string") throw new Error(lines);
    expect(splitByDelimiter(text, lines, ";", false)).toBe("cell-too-long");
    expect(read(utf8(text)).refused).toBe("cell-too-long");
  });

  it("ENG-02@engine FR 1: rows of many cut cells are split in time that grows with the size", () => {
    const text = (rows: number) =>
      Array.from({ length: rows }, () => Array(500).fill('a"').join(";")).join("\n");
    const [few, many] = [text(375), text(1500)];
    expectLinearGrowth(
      4,
      () => splitTable(few),
      () => expect(splitTable(many).kind).toBe("split"),
    );
  });

  it("ENG-02@engine FR 1: a row of many cut cells is split in time that grows with its cells", () => {
    const text = (cells: number) =>
      Array.from({ length: 1500 }, () => Array(cells).fill('a"').join(";")).join("\n");
    const [narrow, wide] = [text(64), text(512)];
    expectLinearGrowth(
      8,
      () => splitTable(narrow),
      () => expect(splitTable(wide).kind).toBe("split"),
    );
  }, 60_000);
});

describe("ENG-02@engine a false sep= line", () => {
  const rows = statement((at) => `Shop, ${at}, Kyiv`);

  it("ENG-02@engine FR 1: does not hide the reading the file has", () => {
    const reading = read(utf8(["sep=,", ...rows].join("\n")));
    const delimiter = fieldOf(reading, "delimiter");
    if (delimiter) {
      expect(delimiter.variants.map((v) => v.answers.delimiter)).toContain(";");
      expect(reading.status.status).not.toBe("verified");
    }
    const answered = delimiter ? read(utf8(["sep=,", ...rows].join("\n")), { delimiter: ";" }) : reading;
    expect(amountsOf(answered)).toEqual(PRINTED);
  });

  it("ENG-02@engine FR 1: a true sep= line asks nothing", () => {
    const reading = read(utf8(["sep=;", ...rows].join("\n")));
    expect(fieldOf(reading, "delimiter")).toBeUndefined();
    expect(amountsOf(reading)).toEqual(PRINTED);
  });
});

describe("ENG-02@engine a file where nothing splits", () => {
  it.each([
    ["two words", "hello\nworld"],
    ["one line", "hello"],
    ["only blank lines", "\n \n"],
  ])("ENG-02@engine FR 1: %s are refused with a reason", (_, text) => {
    expect(read(utf8(text)).refused).toBe("no-transactions");
    expect(read(utf8(text), { delimiter: ";" }).refused).toBe("no-transactions");
  });
});

describe("ENG-02@engine readings that differ only in the description", () => {
  // No opening balance: the oldest row, record 1, is checked by nothing before it.
  const rows = statement(() => "A").slice(1);
  const base = read(utf8(rows.join("\n")));
  const other = (record: number, change: { text?: string; amount?: string }): EngineReading => ({
    ...base,
    tables: base.tables.map((table) => ({
      ...table,
      operations: table.operations.map((o) => (o.record === record ? { ...o, ...change } : o)),
    })),
  });
  const choose = (...readings: EngineReading[]) =>
    chooseReading(readings.map((reading) => comparable(reading, rows.length)));
  const unproven = (reading: EngineReading): EngineReading => ({
    ...reading,
    status: { ...reading.status, status: "unverified" },
  });

  it("ENG-02@engine FR 2: are a question, and equal words are none", () => {
    expect(choose(unproven(base), unproven(other(2, { text: "Shop" })))).toMatchObject({ kind: "open" });
    expect(choose(unproven(base), unproven(other(2, {}))).kind).toBe("decided");
  });

  it("ENG-02@engine FR 2: other words do not decide for a proof over another unchecked row", () => {
    const rival = unproven({ ...other(1, { amount: "-11" }) });
    const worded = {
      ...rival,
      tables: rival.tables.map((table) => ({
        ...table,
        operations: table.operations.map((o) => (o.record === 2 ? { ...o, text: "Shop" } : o)),
      })),
    };
    const proven: EngineReading = { ...base, status: { ...base.status, status: "verified", groups: [] } };
    expect(uncheckedOf(proven)).toEqual([1]);
    expect(choose(proven, worded).kind).toBe("open");
  });
});

describe("ENG-02@engine a file aligned for wide characters", () => {
  /** Pads by the width on a screen: a CJK character takes two places. */
  const pad = (cell: string, width: number) =>
    cell + " ".repeat(width - cell.length - (cell.match(/[\u3040-\u9fff]/g)?.length ?? 0));
  const file = (rows: readonly (readonly [string, string, string, string, string])[]) =>
    utf8(rows.map(([a, b, c, d, e]) => `${pad(a, 12)}${pad(b, 20)}${pad(c, 9)}${pad(d, 9)}${e}`).join("\n"));
  let cents = 100000;
  const bytes = file([
    ["Date", "Payee", "Debit", "Credit", "Balance"],
    ["", "Opening balance", "", "", "1000.00"],
    ...AMOUNTS.map((amount, at) => {
      cents += amount;
      const figure = (Math.abs(amount) / 100).toFixed(2);
      const payee = at % 2 ? "Shop" : "東京電力株式会社";
      const [debit, credit] = amount < 0 ? [figure, ""] : ["", figure];
      return [`${13 + at}.05.2026`, payee, debit, credit, (cents / 100).toFixed(2)] as const;
    }),
  ]);

  it("ENG-02@engine FR 1: the figures stay in their columns, and the cut is not proven", () => {
    const reading = read(bytes);
    expect(reading.refused).toBeNull();
    expect(amountsOf(reading)).toEqual(PRINTED);
    expect(reading.review).toBe(true);
    expect(reading.status.status).not.toBe("verified");
    expect(JSON.stringify(reading)).not.toContain("\u2064");
  });

  it("ENG-02@engine FR 2: columns padded by characters stay, when the balances prove them", () => {
    let cents = 100000;
    const pad = (cell: string, width: number) => cell + " ".repeat(Math.max(width - cell.length, 2));
    const rows = [
      ["Date", "Payee", "Amount", "Fee", "Balance"],
      ["", "Opening balance", "", "", "1000.00"],
      ...AMOUNTS.map((amount, at) => {
        cents += amount;
        const fee = at % 3 ? "" : "1.00";
        return [
          `${13 + at}.05.2026`,
          at % 2 ? "Shop" : "東",
          (amount / 100).toFixed(2),
          fee,
          (cents / 100).toFixed(2),
        ];
      }),
    ];
    const text = rows
      .map((r) => r.map((c, i) => (i < 4 ? pad(c, [12, 14, 7, 7][i]!) : c)).join(""))
      .join("\n");
    const reading = read(utf8(text));
    expect(amountsOf(reading)).toEqual(PRINTED);
    expect(reading.status.status).toBe("verified");
  });

  const byCharacters = (rows: readonly (readonly string[])[]) =>
    rows
      .map((r) =>
        r.map((c, i) => (i < 3 ? c + " ".repeat(Math.max([12, 14, 9][i]! - c.length, 2)) : c)).join(""),
      )
      .join("\n");
  const ledger = () => {
    let cents = 100000;
    return AMOUNTS.map((amount, at) => {
      cents += amount;
      const payee = at % 2 ? "Shop" : "東京電力";
      return [`${13 + at}.05.2026`, payee, (amount / 100).toFixed(2), (cents / 100).toFixed(2)];
    });
  };

  it("ENG-02@engine FR 2: columns padded by characters stay unproven, when the other cut reads fewer operations", () => {
    const reading = read(utf8(byCharacters([["Date", "Payee", "Amount", "Balance"], ...ledger()])));
    expect(amountsOf(reading)).toEqual(PRINTED);
    expect(reading.status.status).toBe("unverified");
    expect(reading.review).toBe(true);
  });

  it("ENG-01@engine FR 7: a cell over the limit is refused before the columns are read", () => {
    const text = `${byCharacters([["Date", "Payee", "Amount", "Balance"], ...ledger()])}\n\n01.06.2026  ${"a,".repeat(50_000)}`;
    const from = performance.now();
    expect(read(utf8(text)).refused).toBe("cell-too-long");
    expect(performance.now() - from).toBeLessThan(3_000);
  }, 60_000);
});
