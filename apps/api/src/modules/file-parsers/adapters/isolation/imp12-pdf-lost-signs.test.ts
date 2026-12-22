// What the page shows is what is read (IMP-12@import FR 7, FR 12): a minus kept as a soft hyphen, the parts of a page's
// drawing, and the object counts a file declares.
import { describe, expect, it } from "vitest";
import {
  draw,
  extraAt,
  flate,
  pdfFile,
  stream,
  textPdf,
  textPdfObjects,
} from "../../../../../test/fixtures/file-parsers/pdf.ts";
import { isolatedPdfReader } from "../../index.ts";

const LINE = draw("Оплата 100,00", 50, 700);
const outcome = (bytes: Uint8Array): Promise<string> =>
  isolatedPdfReader()
    .readPdf(bytes)
    .then(
      ({ pages }) => pages.flatMap(({ words }) => words.map(({ text }) => text)).join(" "),
      (error: { code: string }) => error.code,
    );
/** The page's `/Contents` replaced by `value` (`null` — the page has none). */
const contents = (value: string | null): Buffer => {
  const objects = textPdfObjects({ contents: [LINE] });
  objects[6] = String(objects[6]).replace("/Contents 8 0 R", value === null ? "" : `/Contents ${value}`);
  return pdfFile(objects);
};

describe("IMP-12@import FR 7: a minus kept as a soft hyphen stays in the text", () => {
  it.each([
    ["before the number", draw("\u00AD100,00", 50, 700), "-100,00"],
    ["after the number", draw("100,00\u00AD", 50, 700), "100,00-"],
    ["as its own piece of text", draw("\u00AD", 50, 700) + draw("100,00", 56, 700), "-100,00"],
    ["with a space before the digit", draw("\u00AD 100,00", 50, 700), "- 100,00"],
  ])("IMP-12@import FR 7: %s", async (_, drawing, read) => {
    expect(await outcome(textPdf({ contents: [drawing] }))).toBe(read);
  });

  it("IMP-12@import FR 7: inside a form drawn on the page", async () => {
    const form = extraAt(1);
    const objects = textPdfObjects({
      contents: ["/X1 Do\n"],
      extra: [
        stream(
          draw("\u00AD100,00", 50, 700),
          "/Type /XObject /Subtype /Form /BBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >>",
        ),
      ],
    });
    objects[6] = String(objects[6]).replace("/Font <<", `/XObject << /X1 ${form} 0 R >> /Font <<`);
    expect(await outcome(pdfFile(objects))).toBe("-100,00");
  });

  it("IMP-12@import FR 7: a break inside a word is neither a minus nor a refusal", async () => {
    expect(await outcome(textPdf({ contents: [draw("пере\u00ADказ 5,00", 50, 700)] }))).toBe("переказ 5,00");
  });

  it("IMP-12@import FR 12: another drawn format character by a number is CORRUPTED, not dropped", async () => {
    expect(await outcome(textPdf({ contents: [draw("\u200B100,00", 50, 700)] }))).toBe("CORRUPTED");
  });
});

describe("IMP-12@import FR 12: the parts of a page and its box", () => {
  it.each([
    ["an empty list of parts", "[]"],
    ["a list without a single stream", "[99 0 R]"],
    ["one part that points nowhere", "99 0 R"],
  ])("IMP-12@import FR 12: %s is CORRUPTED", async (_, value) => {
    expect(await outcome(contents(value))).toBe("CORRUPTED");
  });

  it("IMP-12@import FR 12: a page without contents is an empty page", async () => {
    expect(await outcome(contents(null))).toBe("");
  });

  it("IMP-12@import FR 12: a page whose box is empty is CORRUPTED, not read without what falls outside", async () => {
    const file = textPdf({ contents: [LINE] })
      .toString("latin1")
      .replace("/MediaBox [0 0 595 842]", "/MediaBox [0 0 000 000]");
    expect(await outcome(Buffer.from(file, "latin1"))).toBe("CORRUPTED");
  });

  it("IMP-12@import FR 12: digits of a hex string that are not digits are CORRUPTED", async () => {
    const broken = LINE + draw("900,00", 50, 650).replace("<0039", "<00G39");
    expect(await outcome(textPdf({ contents: [flate(broken)] }))).toBe("CORRUPTED");
  });
});

describe("IMP-12@import FR 13: only a trailer or a cross-reference table declares objects", () => {
  it("IMP-12@import FR 2: a /Size in a separate dictionary of an attached file is not a count", async () => {
    expect(await outcome(textPdf({ contents: [LINE], extra: ["<< /Size 300000 >>"] }))).toBe("Оплата 100,00");
  });

  it("IMP-12@import FR 13: a trailer that declares more objects than the ceiling is TOO_COMPLEX", async () => {
    const file = textPdf({ contents: [LINE] })
      .toString("latin1")
      .replace(/trailer\n<< \/Size \d+/, "trailer\n<< /ID [(>>) <00>] /Size 300000");
    expect(await outcome(Buffer.from(file, "latin1"))).toBe("TOO_COMPLEX");
  });
});

describe("IMP-12@import FR 7: a standard font that the file does not embed", () => {
  it.each(["/Type1 /BaseFont /Helvetica", "/TrueType /BaseFont /ArialMT"])(
    "IMP-12@import FR 7: %s with WinAnsi is read, with its minus",
    async (kind) => {
      const objects = textPdfObjects({
        contents: ["BT /F1 12 Tf 1 0 0 1 50 700 Tm (Payment -100.00 \\255 7.50) Tj ET\n"],
      });
      objects[2] = `<< /Type /Font /Subtype ${kind} /Encoding /WinAnsiEncoding >>`;
      expect(await outcome(pdfFile(objects))).toBe("Payment -100.00 - 7.50");
    },
  );
});
