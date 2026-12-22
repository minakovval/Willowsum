import { describe, expect, it } from "vitest";
import { dateCell, numberCell } from "./values.ts";
import {
  logicalOrder,
  pageVerdict,
  pdfPage,
  pdfWarnings,
  signsKept,
  wordsOf,
  type PdfRun,
  type PdfWord,
} from "./pdf.ts";

const run = (text: string, x: number, more: Partial<PdfRun> = {}): PdfRun => ({
  text,
  rtl: false,
  x,
  y: 100,
  width: [...text].length * 6,
  height: 12,
  angle: 0,
  ...more,
});
const word = (text: string, x = 0): PdfWord => ({
  text,
  x,
  y: 88,
  width: 6 * text.length,
  height: 12,
  angle: 0,
});
const read = (runs: PdfRun[]) => logicalOrder(runs.flatMap(wordsOf)).map(({ text }) => text);

describe("IMP-12@import: words of a page and their order", () => {
  it("IMP-12@import FR 8: a run gives words with their own boxes from the page's top left corner", () => {
    expect(wordsOf(run(" Оплата  послуг", 40, { width: 90 }))).toEqual([
      { text: "Оплата", x: 46.43, y: 88, width: 38.57, height: 12, angle: 0 },
      { text: "послуг", x: 91.43, y: 88, width: 38.57, height: 12, angle: 0 },
    ]);
    expect(wordsOf(run("   ", 0))).toEqual([]);
  });

  it("IMP-12@import FR 7: words are read by lines from the top, whatever order the file draws them in", () => {
    expect(read([run("третє", 20, { y: 130 }), run("друге", 200, { y: 101 }), run("перше", 20)])).toEqual([
      "перше",
      "друге",
      "третє",
    ]);
  });

  it("IMP-12@import FR 7: a right-to-left run is laid out from its right end", () => {
    const [first, second] = wordsOf(run("שלום עולם", 100, { rtl: true }));
    expect(first).toMatchObject({ text: "שלום", x: 130 });
    expect(second).toMatchObject({ text: "עולם", x: 100 });
  });

  it("IMP-12@import FR 7: a right-to-left line is read from the right; Latin phrases and numbers keep their order", () => {
    // Seen from left to right: 200,00 | 1 234,56 | ACME Shop 24 | עולם שלום
    expect(
      read([
        run("200,00", 20),
        run("1 234,56", 100),
        run("ACME Shop 24", 200),
        run("קנייה בחנות גדולה", 330, { rtl: true }),
        // A line with no right-to-left letter keeps the page's order of columns.
        run("300,00", 100, { y: 130 }),
        run("ACME", 200, { y: 130 }),
      ]),
    ).toEqual(["קנייה", "בחנות", "גדולה", "ACME", "Shop", "24", "1", "234,56", "200,00", "ACME", "300,00"]);
  });

  it("IMP-12@import FR 7: a right-to-left phrase inside a left-to-right line is turned, columns are not", () => {
    expect(
      read([
        run("Transfer to", 20),
        run("עולם", 92),
        run("שלום", 122),
        run("reference", 200),
        run("כהן", 300),
      ]),
    ).toEqual(["Transfer", "to", "שלום", "עולם", "reference", "כהן"]);
  });

  it("IMP-12@import FR 7: turned text follows the page's lines with a box around it", () => {
    const words = pdfPage(1, 595, 842, [run("збоку", 10, { angle: 90 }), run("текст", 50)]).words;
    expect(words.map(({ text }) => text)).toEqual(["текст", "збоку"]);
    expect(words[1]).toEqual({ text: "збоку", x: 10, y: 100, width: 12, height: 30, angle: 90 });
  });

  it("IMP-12@import FR 7: non-Latin digits of a date and an amount become ordinary in the engine's own reading", () => {
    const [date, amount] = read([run("٢٠٢٦-١٠-٠٥", 200), run("٢٣٤٫٥٦", 20)]);
    expect(numberCell(amount!)).toEqual(numberCell("234.56"));
    expect(dateCell(date!)).toEqual(dateCell("2026-10-05"));
    expect(dateCell(date!)).not.toBeNull();
  });
});

describe("IMP-12@import FR 8: the page's verdict", () => {
  it("IMP-12@import FR 8: an empty page needs scan recognition", () => {
    expect(pageVerdict([])).toEqual({ verdict: "scan", reason: "empty" });
  });

  it("IMP-12@import FR 8: 12 % of unreadable characters still pass, more do not", () => {
    expect(pageVerdict([word("а".repeat(88) + "\uFFFD".repeat(12))])).toEqual({
      verdict: "text",
      reason: null,
    });
    expect(pageVerdict([word("а".repeat(87) + "\uE001".repeat(13))])).toEqual({
      verdict: "scan",
      reason: "garbage",
    });
    expect(pageVerdict([word("аб\u0001")]).reason).toBe("garbage");
  });

  it("IMP-12@import FR 8: a scan page gives none of its words", () => {
    expect(pdfPage(3, 595, 842, [run("\uE001\uE002", 10)])).toEqual({
      page: 3,
      width: 595,
      height: 842,
      verdict: "scan",
      reason: "garbage",
      words: [],
    });
  });

  it("IMP-12@import FR 8, EC3: warnings for mixed pages and Indic scripts, none for an ordinary or a fully scanned file", () => {
    const text = pdfPage(1, 595, 842, [run("текст", 10)]);
    const scan = pdfPage(2, 595, 842, []);
    expect(pdfWarnings([text, scan], false)).toEqual(["mixed-pages"]);
    expect(pdfWarnings([text], false)).toEqual([]);
    expect(pdfWarnings([scan], false)).toEqual([]);
    expect(pdfWarnings([pdfPage(1, 595, 842, [run("भुगतान 100,00", 10)])], true)).toEqual([
      "active-content-ignored",
      "visual-order-script",
    ]);
  });
});

describe("IMP-12@import FR 7: a drawn sign is never lost", () => {
  it.each([
    ["\u00AD100,00", "-100,00"],
    ["100,00\u00AD", "100,00-"],
    ["\u00AD 100,00", "- 100,00"],
    ["\u00AD", "-"],
    ["UAH\u00AD100,00", "UAH-100,00"],
    ["USD\u00AD 100,00", "USD- 100,00"],
    ["пере\u00ADказ", "переказ"],
    ["\u200Fשלום", "שלום"],
    ["שלום\u200F", "שלום"],
  ])("IMP-12@import FR 7: %j is read as %j", (drawn, read) => {
    expect(signsKept(drawn)).toBe(read);
  });

  it.each(["\u200B100,00", "100,00 \u2063", "$\u2060 5", "\u200B"])(
    "IMP-12@import FR 7: an unknown format character where a sign can stand (%j) is not guessed",
    (drawn) => {
      expect(signsKept(drawn)).toBeNull();
    },
  );
});
