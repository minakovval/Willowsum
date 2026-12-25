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

  it.each([
    ["many text columns", (i: number) => `${DAY(i)};a;b;c;d;e;f;g;h;i;-${i + 1},50`],
    ["a date in words with a comma", (i: number) => `Mar ${i + 1}, 2026;Shop;Food;x;Card;-${i + 1},50`],
  ])("ENG-02@engine FR 1: the semicolon comes before a comma that cuts the amounts, %s", (_, row) => {
    const rows = Array.from({ length: 12 }, (_, i) => row(i));
    const [first] = split(["Date;Texts", ...rows].join("\n")).candidates;
    expect(first!.delimiter).toBe(";");
    expect(first!.records[1]!.cells.at(-1)).toBe("-1,50");
  });

  const TEXTS = "Card;Shop;Food;Main;Kyiv;Ann;Paid;Web;Note";
  const INTRO = ["Account;x", "Period;y", "Owner;z", `Date;${TEXTS};Amount`];
  it.each([
    ["an intro", [...INTRO, ...Array.from({ length: 20 }, (_, i) => `${DAY(i)};${TEXTS};-1,50`)]],
    [
      "a thousands comma",
      [...INTRO, ...Array.from({ length: 20 }, (_, i) => `${DAY(i)};${TEXTS};-1,234.50`)],
    ],
    [
      "a comma before the time",
      [...INTRO, ...Array.from({ length: 20 }, (_, i) => `${DAY(i)}, 12:30;${TEXTS};-1,50`)],
    ],
    [
      "three tables",
      [1, 2, 3].flatMap((texts) =>
        Array.from({ length: 8 }, (_, i) => `${DAY(i)}, 12:30;${"x;".repeat(texts)}-1,50`),
      ),
    ],
  ])("ENG-02@engine FR 1: a comma that cuts the rows is not the only reading, %s", (_, rows) => {
    const found = split(rows.join("\n"));
    const right = found.candidates.find((c) => c.delimiter === ";");
    expect(right).toMatchObject({ plausible: true });
    expect(right!.records.at(-1)!.cells.at(-1)).toMatch(/^-1,(50|234\.50)$/);
    expect(found.onlyOnePlausible).toBe(false);
  });

  it("ENG-02@engine AC 3: quotes hold their commas, so the comma is the only reading", () => {
    const rows = Array.from({ length: 6 }, (_, i) => `${DAY(i)},"Rent; flat ${i},\nKyiv","-${i + 1},50"`);
    const { candidates } = split(rows.join("\n"));
    expect(candidates.map((c) => c.delimiter)).toEqual([","]);
    expect(candidates[0]!.records[0]!.cells).toEqual([DAY(0), "Rent; flat 0,\nKyiv", "-1,50"]);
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

  it("ENG-02@engine FR 1: a line pushed right by a long text is marked, a longer figure is not", () => {
    const lines = (push: string, last: string, left: boolean): string =>
      Array.from({ length: 24 }, (_, i) => {
        const debit = i % 2 === 0 ? "-1,50" : "";
        const credit = i % 2 === 0 ? "" : "20,00";
        if (i === 10 && !left)
          return `${DAY(i)}  Shop${push}  ${"-1,50".padStart(8)}  ${"".padStart(8)}  ${last.padStart(8)}`;
        return `${DAY(i)}  Shop  ${debit.padStart(8)}  ${credit.padStart(8)}  ${left ? (i === 10 ? last : "90,00") : "90,00".padStart(8)}`;
      }).join("\n");
    const read = (text: string) => split(text).candidates.find((c) => c.delimiter === null)!.records;
    const pushed = read(lines(" of long name", "90,00", false));
    expect(pushed[10]!.marks).toEqual(["off-grid"]);
    expect(pushed.filter((r) => r.marks.length > 0)).toHaveLength(1);
    const longer = read(lines("", "190 000,00", true));
    expect(longer[10]).toMatchObject({ marks: [] });
    expect(longer[10]!.cells.at(-1)).toBe("190 000,00");
  });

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

describe("ENG-02@engine FR 1: a debit and a credit column one space apart", () => {
  const line = (date: string, payee: string, debit: string, credit: string) =>
    `${date}  ${payee.padEnd(20)} ${debit.padStart(10)} ${credit.padStart(10)}`;
  const rows = (last: string) =>
    Array.from({ length: 20 }, (_, i) =>
      i % 4 === 3
        ? line(DAY(i), "Salary", "", i === 19 ? last : "100 000,00")
        : line(DAY(i), `Shop ${i}`, `${i + 1},50`, ""),
    );

  it.each(["100 000,00", "5,00"])(
    "ENG-02@engine FR 1: the figure keeps its column, last credit %s",
    (last) => {
      const { records } = best(rows(last).join("\n"));
      expect(records[0]).toMatchObject({ cells: [DAY(0), "Shop 0", "1,50", ""], marks: [] });
      expect(records[3]).toMatchObject({ cells: [DAY(3), "Salary", "", "100 000,00"], marks: [] });
      expect(records[19]).toMatchObject({ cells: [DAY(19), "Salary", "", last], marks: [] });
    },
  );

  it("ENG-02@engine FR 1: a line with both figures one space apart is marked and not cut", () => {
    const both = line(DAY(20), "Correction", "7,00", "100 000,00");
    expect(best([...rows("5,00"), both].join("\n")).records[20]).toMatchObject({
      cells: [both],
      marks: ["off-grid"],
    });
  });
});

describe("ENG-01@engine FR 7: a ceiling and the other readings", () => {
  it.each(["-1,50", "-1,234.56"])(
    "ENG-01@engine FR 7: a row over 512 columns refuses the file, amounts %s are not cut at the comma",
    (amount) => {
      const rows = Array.from({ length: 12 }, (_, i) => `${DAY(i)};Shop;${amount}`);
      expect(splitTable([...rows, `x${";".repeat(600)}`].join("\n"))).toEqual({
        kind: "refused",
        reason: "too-many-columns",
      });
    },
  );

  it("ENG-01@engine FR 7: many commas in one description do not refuse a file the semicolon reads", () => {
    const text = [...operations(12), `${DAY(12)};${"a,".repeat(600)};-1,50`].join("\n");
    expect(best(text)).toMatchObject({ delimiter: ";", plausible: true });
  });
});

describe("ENG-01@engine FR 7: ceilings of the table", () => {
  it("ENG-01@engine FR 7: a reading that swallows the rows with quotes does not hide the ceiling", () => {
    const rows = Array.from({ length: 100_001 }, () => '"01.03.2026","Shop: a",5');
    rows.push('"01.03.2026","Shop","5"');
    expect(splitTable(rows.join("\n"))).toEqual({ kind: "refused", reason: "too-many-rows" });
  }, 30_000);

  it("ENG-01@engine AC 6: 100 000 rows are read, 100 001 are refused with no partial result", () => {
    const rows = (count: number) => "2026-03-01;a;1\n".repeat(count);
    expect(best(rows(100_000)).records).toHaveLength(100_000);
    expect(splitTable(rows(100_001))).toEqual({ kind: "refused", reason: "too-many-rows" });
    expect(splitTable("word\n".repeat(100_001))).toEqual({ kind: "refused", reason: "too-many-rows" });
    expect(splitTable("\n".repeat(300_000))).toEqual({ kind: "refused", reason: "too-many-rows" });
  }, 30_000);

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
