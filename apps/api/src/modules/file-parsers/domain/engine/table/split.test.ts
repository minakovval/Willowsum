import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROFILES } from "../../../../../../scripts/lib/corpus/profiles.ts";
import { readText, splitTable, type SplitCandidate, type TableSplit } from "../index.ts";

function split(text: string): Extract<TableSplit, { kind: "split" }> {
  const found = splitTable(text);
  if (found.kind !== "split") throw new Error(`refused: ${found.reason}`);
  return found;
}
const best = (text: string): SplitCandidate => split(text).candidates[0]!;
const cells = (text: string) => best(text).records.map((record) => record.cells);
const marked = (candidate: SplitCandidate) =>
  candidate.records.flatMap((record) => record.marks.map((mark) => [record.line, mark]));

const DAY = (i: number) => `${String((i % 28) + 1).padStart(2, "0")}.03.2026`;
const operations = (count: number, delimiter = ";") =>
  Array.from({ length: count }, (_, i) => [DAY(i), `Shop ${i}`, `-${i + 1},50`].join(delimiter));
const HEADER = "Date;Payee;Amount";

describe("ENG-02@engine FR 1: the ways to split a file", () => {
  it.each([",", ";", "\t", "|", ":"])("ENG-02@engine FR 1: «%s» is found and ordered first", (delimiter) => {
    const text = Array.from({ length: 8 }, (_, i) =>
      [DAY(i), `Shop ${i}`, `-${i + 1}.50`].join(delimiter),
    ).join("\n");
    const found = split(text);
    expect(found.candidates[0]!.delimiter).toBe(delimiter);
    expect(found.onlyOnePlausible).toBe(true);
    expect(found.candidates[0]!.records[2]!.cells).toEqual([DAY(2), "Shop 2", "-3.50"]);
  });

  it("ENG-02@engine FR 1: a decimal comma and commas in descriptions do not make the comma plausible", () => {
    const text = [HEADER, ...operations(6), "07.03.2026;Bread, milk, eggs;-4,20"].join("\n");
    expect(split(text).candidates.map((c) => c.delimiter)).toEqual([";"]);
  });

  it("ENG-02@engine FR 1: times do not make the colon plausible", () => {
    const text = Array.from({ length: 6 }, (_, i) => `${DAY(i)};12:3${i};Shop;-${i}.00`).join("\n");
    expect(split(text).candidates.map((c) => c.delimiter)).toEqual([";"]);
  });

  it("ENG-02@engine FR 1: two readings that both hold together are both returned", () => {
    const text = "2026-03-01;Shop,-45.00\n2026-03-02;Cafe,-5.00\n2026-03-03;Gym,-7.00";
    const found = split(text);
    expect(found.candidates.map((c) => c.delimiter).sort()).toEqual([",", ";"]);
    expect(found.onlyOnePlausible).toBe(false);
  });

  it("ENG-02@engine FR 1: no confidence figure, only counts", () => {
    const candidate = best([HEADER, ...operations(3)].join("\n"));
    expect(candidate.sameWidth).toEqual({ count: 4, of: 4 });
    expect(candidate.typed).toEqual({ count: 6, of: 12 });
  });

  it("ENG-02@engine AC 8: the sep= line states the delimiter and stays as the first record", () => {
    const text = ["\ufeffsep=;", ...operations(12)].join("\r\n");
    const found = split(text);
    expect(found.onlyOnePlausible).toBe(true);
    const [candidate] = found.candidates;
    expect(candidate).toMatchObject({ delimiter: ";", stated: true });
    expect(candidate!.records).toHaveLength(13);
    expect(candidate!.records[0]!.cells).toEqual(["\ufeffsep=;"]);
    expect(candidate!.records[1]).toMatchObject({ line: 2, lines: 1 });
  });

  it("ENG-02@engine FR 1: a delimiter the sep= line states may be any character", () => {
    expect(best("sep=~\na~1\nb~2").records[1]!.cells).toEqual(["a", "1"]);
  });

  it("ENG-02@engine FR 1: a sep= line the table contradicts does not hide the other reading", () => {
    const text = ["sep=,", ...operations(6)].join("\n");
    const found = split(text);
    expect(found.candidates.map((c) => c.delimiter)).toEqual([",", ";"]);
    expect(found.onlyOnePlausible).toBe(false);
  });

  const aligned = (date: string, payee: string, amount: string) =>
    `${date}  ${payee.padEnd(24)}${amount.padStart(10)}`;
  const PAYEES = ["Bakery on the corner", "Cafe", "Pharmacy  No 7", "Rent to the landlord", "Gym"];
  const COLUMNS = [
    "Statement for March",
    "",
    ...Array.from({ length: 20 }, (_, i) => aligned(DAY(i), PAYEES[i % 5]!, `-${i + 1},50`)),
  ];

  it("ENG-02@engine AC 6: text columns aligned by spaces and a colon file give the same operations", () => {
    const columns = best(COLUMNS.join("\n"));
    expect(columns.delimiter).toBeNull();
    const colon = best(
      Array.from({ length: 20 }, (_, i) => `${DAY(i)}:${PAYEES[i % 5]}:-${i + 1},50`).join("\n"),
    );
    expect(colon.delimiter).toBe(":");
    expect(columns.records.slice(2).map((r) => r.cells)).toEqual(colon.records.map((r) => r.cells));
  });

  it("ENG-02@engine FR 1: a line that breaks the text columns is marked and not cut", () => {
    const touching = `${DAY(1)}  A very long description of a  -7,00`;
    const into = `${DAY(2)}  Shop with a long long name words 9,00`;
    const candidate = best([...COLUMNS, touching, into].join("\n"));
    for (const [i, line] of [touching, into].entries()) {
      const record = candidate.records[COLUMNS.length + i]!;
      expect(record).toMatchObject({ cells: [line], marks: ["off-grid"] });
    }
  });
});

describe("ENG-02@engine FR 3: quoted fields", () => {
  it("ENG-02@engine AC 3: a quoted description with a line break and a comma is one operation", () => {
    const text =
      'Date,Description,Amount\r\n2026-03-01,"Rent, March\r\nflat ""B""",-500.00\r\n2026-03-02,Coffee,-4.50\r\n';
    const found = split(text);
    expect(found.candidates.map((c) => c.delimiter)).toEqual([","]);
    const { records } = found.candidates[0]!;
    expect(records).toHaveLength(3);
    expect(records[1]).toEqual({
      cells: ["2026-03-01", 'Rent, March\r\nflat "B"', "-500.00"],
      line: 2,
      lines: 2,
      marks: [],
    });
    expect(records[2]!.line).toBe(4);
  });

  it.each(["\n", "\r\n", "\r"])("ENG-02@engine FR 3: a break %j inside quotes stays in the cell", (end) => {
    const text = [`a;"x${end}y";1`, "b;z;2"].join(end);
    expect(cells(text)).toEqual([
      ["a", `x${end}y`, "1"],
      ["b", "z", "2"],
    ]);
  });

  it("ENG-02@engine FR 3: a quote inside an unquoted field is text; an invisible mark before a quote is not", () => {
    expect(cells('a;12" pipe;1\n\u200e"b;c";d;2')).toEqual([
      ["a", '12" pipe', "1"],
      ["b;c", "d", "2"],
    ]);
    expect(cells('a;"";""""')).toEqual([["a", "", '"']]);
  });

  const thirty = (stray: (lines: string[]) => void) => {
    const lines = operations(30);
    stray(lines);
    return best([HEADER, ...lines].join("\n"));
  };

  it.each([
    ["no quote after it", (lines: string[]) => (lines[9] = `${DAY(9)};"Shop 9;-10,50`)],
    [
      "a later quoted field",
      (lines: string[]) => {
        lines[9] = `${DAY(9)};"Shop 9;-10,50`;
        lines[20] = `${DAY(20)};"Shop; 20";-21,50`;
      },
    ],
    [
      "the next line quoted",
      (lines: string[]) => {
        lines[9] = `${DAY(9)};"Shop 9;-10,50`;
        lines[10] = `${DAY(10)};"Shop 10";-11,50`;
      },
    ],
    [
      "a later quote at a line end",
      (lines: string[]) => {
        lines[9] = `${DAY(9)};"Shop 9;-10,50`;
        lines[20] = `${DAY(20)};Pipe 12";-21,50;12"`;
      },
    ],
  ])("ENG-02@engine edge case 6: an unclosed quote, %s, marks only its line", (_, stray) => {
    const candidate = thirty(stray);
    expect(candidate.records).toHaveLength(31);
    expect(marked(candidate)).toEqual([[11, "stray-quote"]]);
    expect(candidate.records[10]!.cells).toEqual([DAY(9), '"Shop 9', "-10,50"]);
    expect(candidate.records[11]!.cells[2]).toBe("-11,50");
  });

  it("ENG-02@engine FR 3: swallowed lines with dates above, or unquoted delimiters, are read too", () => {
    const text = [HEADER, `${DAY(1)};"Shop;-1,00`, ";Bakery;-4,20", `${DAY(2)};"Cafe";-2,00`].join("\n");
    expect(best(text).records).toHaveLength(4);
    const loose = [HEADER, `${DAY(1)};"Shop;-1,00`, `${DAY(2)};a;b;-2,00`, `${DAY(3)};"Cafe";-3,00`];
    expect(best(loose.join("\n")).records).toHaveLength(4);
  });

  it("ENG-02@engine FR 3: a long description stays one record, with a mark when a line looks like a start", () => {
    const text = [HEADER, ...operations(5), `${DAY(5)};"Invoice\nfor; two; things\nthanks";-9,00`].join("\n");
    const candidate = best(text);
    expect(candidate.records).toHaveLength(7);
    expect(candidate.records[6]).toMatchObject({ lines: 3, marks: ["doubtful-quote"] });
  });
});

describe("ENG-02@engine FR 3: what a quote may have swallowed is never silent", () => {
  it("ENG-02@engine FR 3: a swallowed line of another width with a date or a figure leaves a mark", () => {
    const text = [HEADER, ...operations(5), `;"Stray;-1,00`, `x;${DAY(6)};Shop;-7,00`, `;"Cafe";-2,00;;`];
    const { records } = best(text.join("\n"));
    expect(records.slice(6).some((r) => r.marks.length > 0)).toBe(true);
    expect(records.slice(6).every((r) => r.lines === 1 || r.marks.length > 0)).toBe(true);
  });

  it("ENG-02@engine FR 3: a description holding a line that starts with a date leaves no unmarked operation", () => {
    const text = [HEADER, ...operations(5), `${DAY(5)};"Booking`, `${DAY(6)};Hotel;-12,50`, `end";-5,00`];
    const { records } = best(text.join("\n"));
    expect(records.slice(6).map((r) => r.marks)).toEqual([
      ["stray-quote"],
      ["doubtful-quote"],
      ["doubtful-quote"],
    ]);
  });
});

/** A small seeded generator: the same files on every run. */
function random(seed: number) {
  return (below: number): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % below;
  };
}

describe("ENG-02@engine FR 3: round trip", () => {
  it("ENG-02@engine FR 3: cells with delimiters, quotes and breaks are written and read back equal", () => {
    const next = random(7);
    const pieces = ["a", "b", " ", ",", ";", "\t", "|", ":", '"', "\n", "\r\n", "\r", "ї"];
    for (let round = 0; round < 300; round++) {
      const delimiter = [",", ";", "\t", "|", ":"][next(5)]!;
      const width = 2 + next(4);
      const rows = Array.from({ length: 1 + next(6) }, () =>
        Array.from({ length: width }, () =>
          Array.from({ length: next(8) }, () => pieces[next(pieces.length)]!).join(""),
        ),
      );
      const write = (cell: string) =>
        /["\r\n \t]|[,;|:]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
      const end = ["\n", "\r\n"][next(2)]!;
      const text = `sep=${delimiter}${end}${rows.map((r) => r.map(write).join(delimiter) + end).join("")}`;
      const candidate = split(text).candidates.find((c) => c.delimiter === delimiter)!;
      expect(candidate.records.slice(1).map((r) => r.cells)).toEqual(rows);
    }
  });
});

describe("ENG-01@engine FR 7: ceilings of the table", () => {
  it("ENG-01@engine FR 7: a reading that swallows the rows with quotes does not hide the ceiling", () => {
    const rows = Array.from({ length: 100_001 }, () => '"01.03.2026","Shop: a",5');
    rows.push('"01.03.2026","Shop","5"');
    expect(splitTable(rows.join("\n"))).toEqual({ kind: "refused", reason: "too-many-rows" });
  });

  it("ENG-01@engine AC 6: 100 000 rows are read, 100 001 are refused with no partial result", () => {
    const rows = (count: number) => "2026-03-01;a;1\n".repeat(count);
    expect(best(rows(100_000)).records).toHaveLength(100_000);
    expect(splitTable(rows(100_001))).toEqual({ kind: "refused", reason: "too-many-rows" });
    expect(splitTable("word\n".repeat(100_001))).toEqual({ kind: "refused", reason: "too-many-rows" });
    expect(splitTable("\n".repeat(300_000))).toEqual({ kind: "refused", reason: "too-many-rows" });
  });

  it("ENG-01@engine FR 7: too many columns are refused", () => {
    expect(splitTable("1;".repeat(600))).toEqual({ kind: "refused", reason: "too-many-columns" });
  });
});

describe("ENG-02@engine FR 1: the repository's synthetic corpus", () => {
  it("ENG-02@engine FR 1: the delimiter a file was written with is among its readings", () => {
    const folder = new URL("../../../../../../import-corpus/files/", import.meta.url);
    const written = new Map<string, string>(
      PROFILES.flatMap((p) =>
        "delimiter" in p.layout ? [[`${p.id}.csv`, p.layout.delimiter] as const] : [],
      ),
    );
    let checked = 0;
    let first = 0;
    const missed: string[] = [];
    for (const name of readdirSync(folder)) {
      const delimiter = written.get(name);
      if (delimiter === undefined) continue;
      const file = readText(readFileSync(new URL(name, folder)));
      if (file.kind !== "text") continue;
      const { candidates } = split(file.text);
      checked++;
      if (candidates[0]?.delimiter === delimiter) first++;
      if (!candidates.some((c) => c.delimiter === delimiter)) missed.push(name);
    }
    expect(missed).toEqual([]);
    expect(checked).toBeGreaterThanOrEqual(50);
    expect(first).toBeGreaterThanOrEqual(checked);
  });
});
