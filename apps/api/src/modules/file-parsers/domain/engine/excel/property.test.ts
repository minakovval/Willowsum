// Random books against the model they were made from, and random damage: every outcome is a full reading or a refusal.
// PROPERTY_RUNS raises the number of cases for a heavy run, PROPERTY_SEED moves it to other cases.
import { deflateRawSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../../adapters/excel/unzip.ts";
import { fileKind as kindWith, readWorkbook as readWith, type Book } from "../index.ts";
import { Refusal } from "./refusal.ts";
import { readSheet, type BookContext } from "./sheet.ts";
import { escaped, oneSheet, partsOf, zip } from "./testing.ts";
import { XmlReader } from "./xml.ts";

const fileKind = (file: Uint8Array) => kindWith(file, zlibUnzip);
const readWorkbook = (file: Uint8Array) => readWith(file, zlibUnzip);
const RUNS = Number(process.env.PROPERTY_RUNS ?? 300);
const SEED = Number(process.env.PROPERTY_SEED ?? 1);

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
  return { below, pick: <T>(list: readonly T[]): T => list[below(list.length)]! };
}
type Random = ReturnType<typeof random>;

const letter = (column: number) => String.fromCharCode(65 + column);
const WORDS = ["a", "Shop & <co>", ' "q" ', "рядок\nдругий", "0", "=1", "_x", "]]>", "x".repeat(60)];
const FIGURES = [
  ["-5", "-5"],
  ["45.099999999999994", "45.1"],
  ["1E3", "1000"],
  ["0", "0"],
  ["1234.50", "1234.5"],
] as const;

interface Made {
  readonly xml: string;
  readonly strings: string[];
  /** The filled rows: line, cells by column, hidden. */
  readonly rows: { line: number; cells: Map<number, string>; hidden: boolean }[];
}

function sheet(r: Random): Made {
  const p = r.pick(["", "x:", "main:"]);
  const strings: string[] = [];
  const made: Made["rows"] = [];
  const attributes = (...list: string[]) => {
    for (let i = list.length - 1; i > 0; i--) {
      const j = r.below(i + 1);
      [list[i], list[j]] = [list[j]!, list[i]!];
    }
    const quote = r.pick(['"', "'"]);
    return list
      .filter(Boolean)
      .map((pair) => {
        const [name, value] = pair.split("=");
        return ` ${name}=${quote}${value}${quote}`;
      })
      .join("");
  };
  let line = 0;
  let xml = "";
  for (let n = r.below(8); n > 0; n--) {
    const gap = r.pick([1, 1, 1, 2, 5]);
    line += gap;
    const hidden = r.below(5) === 0;
    const cells = new Map<number, string>();
    const writtenRow = gap > 1 || r.below(2) === 0;
    let inside = "";
    let previous = -1;
    for (let column = 0; column < 6; column++) {
      if (r.below(2) === 0) continue;
      const placed = column !== previous + 1 || r.below(2) === 0;
      previous = column;
      const reference = placed ? `r=${letter(column)}${line}` : "";
      const cell = (type: string, body: string) =>
        `<${p}c${attributes(reference, type ? `t=${type}` : "", r.below(2) ? "s=0" : "")}>${body}</${p}c>`;
      const word = r.pick(WORDS);
      const text = `<${p}t>${escaped(word)}</${p}t>`;
      switch (r.below(6)) {
        case 0: {
          const [stored, read] = r.pick(FIGURES);
          inside += cell("", `<${p}v>${stored}</${p}v>`);
          cells.set(column, read);
          break;
        }
        case 1:
          inside += cell("inlineStr", `<${p}is>${text}</${p}is>`);
          cells.set(column, word);
          break;
        case 2:
          inside += cell("s", `<${p}v>${strings.push(text) - 1}</${p}v>`);
          cells.set(column, word);
          break;
        case 3:
          inside += cell("", `<${p}f>A1*2</${p}f>`);
          cells.set(column, "=A1*2");
          break;
        case 4:
          inside += cell("str", `<${p}f>B1</${p}f><${p}v></${p}v>`);
          break;
        default:
          inside += cell("", r.below(2) ? "<!-- styled only -->" : "");
      }
    }
    const state = hidden ? r.pick(["hidden=1", "hidden=true", "ht=0"]) : "";
    xml += `<${p}row${attributes(writtenRow ? `r=${line}` : "", state, "spans=1:6")}>${inside}</${p}row>`;
    if (cells.size > 0) made.push({ line, cells, hidden });
  }
  return { xml, strings, rows: made };
}

function modelOf({ rows }: Made) {
  const width = Math.max(0, ...rows.flatMap(({ cells }) => [...cells.keys()].map((column) => column + 1)));
  const records: [number, number, string[]][] = [];
  const hidden: number[] = [];
  let next = 1;
  for (const { line, cells, hidden: isHidden } of rows) {
    if (line > next) records.push([next, line - next, Array(width).fill("")]);
    if (isHidden) hidden.push(records.length);
    records.push([line, 1, Array.from({ length: width }, (_, i) => cells.get(i) ?? "")]);
    next = line + 1;
  }
  return { records, hidden };
}

const readingOf = ({ sheets }: Book) => ({
  records: sheets[0]!.records.map(({ line, lines, cells }) => [line, lines, cells]),
  hidden: sheets[0]!.hiddenRecords,
});

const context = (): BookContext => ({
  strings: ["a", "b"],
  styles: [],
  date1904: false,
  uncounted: false,
  used: { rows: 0, lines: 0, cells: 0, bytes: 0, ranged: 0 },
});

const PIECES = [
  "<",
  ">",
  "/",
  "&",
  '"',
  "'",
  "=",
  "<!--",
  "-->",
  "<![CDATA[",
  "]]>",
  "<?",
  "?>",
  " ",
  ":",
].concat([
  "</row>",
  "<row>",
  "<c>",
  "</c>",
  '<f t="array" ref="A1:C9">',
  'r="B2"',
  "9999999",
  "<sheetData>",
  "\0",
]);

function damaged(r: Random, source: string): string {
  let out = source;
  for (let n = 1 + r.below(4); n > 0; n--) {
    const at = r.below(out.length + 1);
    out = out.slice(0, at) + (r.below(2) ? r.pick(PIECES) : "") + out.slice(at + r.below(r.pick([1, 2, 20])));
  }
  return out;
}

describe("random books", () => {
  it(
    "ENG-13@engine FR 4, FR 6: what was written is read, and no damage throws or loses a row",
    () => {
      for (let run = 0; run < RUNS; run++) {
        const seed = SEED + run;
        const r = random(seed);
        const made = sheet(r);
        const spec = { sheets: [{ name: "S", rows: made.xml }], strings: made.strings };
        const pack = r.below(2) ? (plain: Buffer) => deflateRawSync(plain, { level: 1 }) : undefined;
        const file = zip(partsOf(spec).map((part) => ({ ...part, pack })));
        const expected = modelOf(made);
        const found = readWorkbook(file);
        expect(found.kind, `seed ${seed}`).toBe("book");
        expect(readingOf(found as Book), `seed ${seed}`).toEqual(expected);

        // Damage of the file's bytes: whatever still reads is the whole sheet.
        const bytes = Uint8Array.from(file);
        for (let n = 1 + r.below(3); n > 0; n--) bytes[r.below(bytes.length)] = r.below(256);
        const cut = r.below(4) === 0 ? bytes.subarray(0, r.below(bytes.length)) : bytes;
        expect(["book", "text", "refused"], `seed ${seed}`).toContain(fileKind(cut).kind);
        const after = readWorkbook(cut);
        if (after.kind === "book" && after.sheets.length > 0) {
          const filled = (reading: ReturnType<typeof modelOf>["records"]) =>
            reading.filter(([, , cells]) => cells.some(Boolean)).length;
          expect(filled(readingOf(after).records as never), `seed ${seed}`).toBeGreaterThanOrEqual(
            filled(expected.records),
          );
        }

        // Damage of the XML itself, past the CRC: only a refusal of the reader is ever thrown.
        const xml = Buffer.from(damaged(r, `<worksheet><sheetData>${made.xml}</sheetData></worksheet>`));
        try {
          readSheet(xml, context());
        } catch (error) {
          if (!(error instanceof Refusal)) throw new Error(`seed ${seed}`, { cause: error });
        }
        // A sheet cut anywhere is never a shorter sheet.
        const whole = `<worksheet><sheetData>${made.xml}</sheetData></worksheet>`;
        const short = Buffer.from(whole.slice(0, r.below(whole.length)));
        expect(() => readSheet(short, context()), `seed ${seed}`).toThrow(Refusal);
      }
    },
    30_000 + RUNS * 20,
  );
});

/**
 * The best of five runs, in CPU time of this process: on busy cores the wall clock of a long run grows several times
 * while that of a short one does not, and the ratio says nothing about the reader.
 */
function time(work: () => void): number {
  let best = Infinity;
  for (let i = 0; i < 5; i++) {
    const from = process.cpuUsage();
    work();
    const { user, system } = process.cpuUsage(from);
    best = Math.min(best, (user + system) / 1000);
  }
  return best;
}

const drain = (xml: Uint8Array) => {
  try {
    const reader = new XmlReader(xml);
    while (reader.next() !== null);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
  }
};

const HOSTILE: Record<string, (n: number) => string> = {
  "many <": (n) => `<a>${"<".repeat(n)}`,
  "an unclosed comment": (n) => `<a><!--${"-".repeat(n)}`,
  "deep nesting": (n) => "<a>".repeat(n / 3),
  "many ampersands": (n) => `<a>${"&amp;".repeat(n / 5)}</a>`,
  "an ampersand without an end": (n) => `<a>${"&".repeat(n)}</a>`,
  "many attributes": (n) => `<a ${Array.from({ length: n / 10 }, (_, i) => `a${i}=""`).join(" ")}/>`,
  "an unclosed quote": (n) => `<a b="${"x".repeat(n)}`,
  "blanks in a declaration": (n) => `<?xml encoding${" ".repeat(n)}?><a/>`,
  "many declarations": (n) => `${'<?xml encoding="x"'.repeat(n / 18)}`,
  "many comments": (n) => `${"<!---->".repeat(n / 7)}<a/>`,
};

describe("hostile XML", () => {
  it("is read in time that grows with its size", { timeout: 30_000 }, () => {
    const small = 100_000;
    for (const [name, make] of Object.entries(HOSTILE)) {
      const [a, b] = [Buffer.from(make(small)), Buffer.from(make(small * 4))];
      // 4 times the size: linear work takes about 4 times as long, quadratic 16 times. 2 ms absorbs the timer.
      expect(
        time(() => drain(b)),
        name,
      ).toBeLessThan(
        10 *
          Math.max(
            time(() => drain(a)),
            2,
          ),
      );
      expect(
        time(() => fileKind(b)),
        name,
      ).toBeLessThan(
        10 *
          Math.max(
            time(() => fileKind(a)),
            2,
          ),
      );
    }
  });

  it("a file of blank lines or comments before its first tag is sorted in linear time", () => {
    const start = (n: number) => Buffer.from(`${"<!---->".repeat(n)}<html>`);
    const [a, b] = [start(20_000), start(80_000)];
    expect(fileKind(b)).toEqual({ kind: "refused", reason: "web-page" });
    expect(time(() => fileKind(b))).toBeLessThan(
      10 *
        Math.max(
          time(() => fileKind(a)),
          2,
        ),
    );
  });

  it("formula ranges over many rows cost no more than the ceiling", () => {
    const ranges = Array.from(
      { length: 2_001 },
      (_, i) => `<row><c><f t="array" ref="A1:E1000">1</f><v>${i}</v></c></row>`,
    ).join("");
    const file = oneSheet(ranges);
    expect(readWorkbook(file)).toEqual({ kind: "refused", reason: "too-many-cells" });
    expect(time(() => readWorkbook(file))).toBeLessThan(2_000);
  });

  it("a part that unpacks far past its ceiling is refused while unpacking", { timeout: 30_000 }, () => {
    const content = new Uint8Array(210 * 1024 * 1024);
    const bomb = zip([{ name: "xl/workbook.xml", content, pack: (plain) => deflateRawSync(plain) }]);
    expect(fileKind(bomb)).toEqual({ kind: "refused", reason: "too-large" });
  });
});
