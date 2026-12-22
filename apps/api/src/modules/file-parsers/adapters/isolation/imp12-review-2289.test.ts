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
import { isolatedPdfReader, type PdfReadError } from "../../index.ts";

const A = draw("Оплата 100,00", 50, 700);
const B = draw("Зарплата 900,00", 50, 650);
const outcome = (bytes: Uint8Array): Promise<string> =>
  isolatedPdfReader()
    .readPdf(bytes)
    .then(
      ({ pages }) => pages.flatMap(({ words }) => words.map(({ text }) => text)).join(" "),
      (error: unknown) => (error as PdfReadError).code,
    );
const twoContents = (second: string, extra: (string | Buffer)[] = []) => {
  const objects = textPdfObjects({ contents: [A], extra });
  objects[6] = String(objects[6]).replace("/Contents 8 0 R", `/Contents [8 0 R ${second}]`);
  return pdfFile(objects);
};

describe("IMP-12@import FR 7, FR 12: no sign and no row disappears without a refusal", () => {
  it("IMP-12@import FR 7: a minus that the font maps to a soft hyphen (U+00AD) keeps the amount negative", async () => {
    // Either the sign is kept (any minus character) or the file is refused; never «Оплата 100,00».
    expect(await outcome(textPdf({ contents: [draw("Оплата \u00AD100,00", 50, 700)] }))).not.toBe(
      "Оплата 100,00",
    );
  });

  it.each([
    ["an unknown text operator", textPdf({ contents: [flate(A + B.replace("Tj", "Tq"))] })],
    ["an operator without its text", textPdf({ contents: [flate(A + B.replace(/<[^>]*>/, ""))] })],
    ["an unterminated string", textPdf({ contents: [flate(A + "BT /F1 12 Tf (abc Tj ET\n" + B)] })],
    ["a part of the page that is not in the file", twoContents("99 0 R")],
    ["a part of the page that is not a stream", twoContents(`${extraAt(1)} 0 R`, ["<< >>"])],
  ])("IMP-12@import FR 12: %s is CORRUPTED, not a page without its second row", async (_, bytes) => {
    expect(await outcome(bytes)).toBe("CORRUPTED");
  });

  it("IMP-12@import FR 2: the size of an attached file is not a count of objects", async () => {
    const file = extraAt(1);
    const bytes = textPdf({
      contents: [A],
      catalog: `/Names << /EmbeddedFiles << /Names [(a.xml) ${file} 0 R] >> >>`,
      extra: [
        `<< /Type /Filespec /F (a.xml) /EF << /F ${file + 1} 0 R >> >>`,
        stream("x".repeat(300_000), "/Type /EmbeddedFile /Params << /Size 300000 >>"),
      ],
    });
    expect(await outcome(bytes)).toBe("Оплата 100,00");
  });
});
