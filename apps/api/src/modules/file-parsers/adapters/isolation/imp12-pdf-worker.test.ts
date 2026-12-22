import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  bomb,
  draw,
  encryptedPdf,
  extraAt,
  flate,
  packedPdf,
  pdfFile,
  reversed,
  stream,
  textPdf,
  textPdfObjects,
} from "../../../../../test/fixtures/file-parsers/pdf.ts";
import { PDF_LIMITS, PdfReadError, isolatedPdfReader, type PdfReader } from "../../index.ts";

const reader = isolatedPdfReader();
const LINE = draw("Оплата послуг 1 234,56", 50, 700);
const SLOW = 60_000;

async function codeOf(bytes: Uint8Array, by: PdfReader = reader): Promise<string> {
  const outcome = await by.readPdf(bytes).then(
    () => "read",
    (error: unknown) => error,
  );
  if (outcome === "read") return outcome;
  expect(outcome).toBeInstanceOf(PdfReadError);
  const { code, message } = outcome as PdfReadError;
  // The error carries its code and nothing of the file.
  expect(message).toBe(code);
  return code;
}
const pages = (count: number) => Array.from({ length: count }, () => LINE);

describe("IMP-12@import: the text layer of a PDF, read in the isolated worker", () => {
  it("IMP-12@import FR 2: the pages come as words with their places", async () => {
    const { pages: read, warnings } = await reader.readPdf(textPdf({ contents: [LINE] }));
    expect(warnings).toEqual([]);
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({ page: 1, width: 595, height: 842, verdict: "text", reason: null });
    expect(read[0]!.words[0]).toEqual({ text: "Оплата", x: 50, y: 130, width: 36, height: 12, angle: 0 });
    expect(read[0]!.words.map(({ text }) => text)).toEqual(["Оплата", "послуг", "1", "234,56"]);
  });

  it("IMP-12@import FR 2: a file whose objects are packed in an object stream reads the same", async () => {
    const objects = textPdfObjects({ contents: pages(3) });
    expect(await reader.readPdf(packedPdf(objects))).toEqual(await reader.readPdf(pdfFile(objects)));
  });

  it("IMP-12@import FR 7: right-to-left text comes in logical order", async () => {
    const drawing =
      draw("200,00", 100, 700) + draw("100,00", 200, 700) + draw(reversed("שלום עולם"), 300, 700);
    const { pages: read } = await reader.readPdf(textPdf({ contents: [drawing] }));
    expect(read[0]!.words.map(({ text }) => text)).toEqual(["שלום", "עולם", "100,00", "200,00"]);
  });

  it("IMP-12@import FR 8: a page without text is marked for scan recognition, and the document as mixed", async () => {
    const { pages: read, warnings } = await reader.readPdf(
      textPdf({ contents: [LINE, "", draw("\uE001\uE002\uE003 1", 50, 700)] }),
    );
    expect(read.map(({ verdict, reason }) => [verdict, reason])).toEqual([
      ["text", null],
      ["scan", "empty"],
      ["scan", "garbage"],
    ]);
    expect(warnings).toEqual(["mixed-pages"]);
  });

  it("IMP-12@import FR 2: a font with a predefined character map is read with the maps of the installed package", async () => {
    const objects = textPdfObjects({ contents: [draw("付款 100", 50, 700)] });
    objects[2] = String(objects[2]).replace("/Identity-H", "/UniGB-UCS2-H").replace("/ToUnicode 6 0 R", "");
    objects[3] = String(objects[3]).replace("(Identity)", "(GB1)");
    const { pages: read } = await reader.readPdf(pdfFile(objects));
    expect(read[0]!.words.map(({ text }) => text)).toEqual(["付款", "100"]);
  });

  it("IMP-12@import EC3: an Indic script in the text layer is a warning", async () => {
    const { warnings } = await reader.readPdf(textPdf({ contents: [draw("भुगतान 100,00", 50, 700)] }));
    expect(warnings).toEqual(["visual-order-script"]);
  });
});

describe("IMP-12@import AC12: active content is never run", () => {
  const script = "<< /S /JavaScript /JS (this.submitForm\\(1\\)) >>";
  const file = extraAt(1);
  it.each([
    ["a script on opening", { catalog: `/OpenAction ${script}` }],
    ["a named script", { catalog: `/Names << /JavaScript << /Names [(a) ${script}] >> >>` }],
    ["a script of a page", { page: `/AA << /O ${script} >>` }],
    [
      "an attached file",
      {
        catalog: `/Names << /EmbeddedFiles << /Names [(a.js) ${file} 0 R] >> >>`,
        extra: [
          `<< /Type /Filespec /F (a.js) /EF << /F ${file + 1} 0 R >> >>`,
          stream("while(1);", "/Type /EmbeddedFile"),
        ],
      },
    ],
    [
      "a file attached to a page",
      {
        page: `/Annots [<< /Type /Annot /Subtype /FileAttachment /Rect [0 0 9 9] /FS ${file} 0 R >>]`,
        extra: [
          `<< /Type /Filespec /F (a.js) /EF << /F ${file + 1} 0 R >> >>`,
          stream("while(1);", "/Type /EmbeddedFile"),
        ],
      },
    ],
  ])("IMP-12@import AC12: %s gives the warning and the text", async (_, more) => {
    const { pages: read, warnings } = await reader.readPdf(textPdf({ contents: [LINE], ...more }));
    expect(warnings).toEqual(["active-content-ignored"]);
    expect(read[0]!.words).toHaveLength(4);
  });

  it("IMP-12@import FR 2: no link, remote font or remote stream of the file is ever fetched", async () => {
    let asked = 0;
    const server = createServer((_, response) => {
      asked++;
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
      const objects = textPdfObjects({
        contents: [LINE],
        catalog: `/OpenAction << /S /URI /URI (${url}open) >>`,
        page: `/Annots [<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /URI /URI (${url}link) >> >>]`,
        extra: [stream("", `/F << /FS /URL /F (${url}font) >>`)],
      });
      const { pages: read } = await reader.readPdf(pdfFile(objects));
      expect(read[0]!.words).toHaveLength(4);
      // A font kept elsewhere: its text cannot be read, so the file is refused rather than read without it.
      objects[4] = String(objects[4]).replace(">>", `/FontFile2 ${file} 0 R >>`);
      expect(await codeOf(pdfFile(objects))).toBe("CORRUPTED");
      expect(asked).toBe(0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("IMP-12@import FR 12: a damaged file is refused whole", () => {
  it("IMP-12@import AC7: a cut file, a broken body and a broken compressed page are CORRUPTED", async () => {
    const whole = textPdf({ contents: pages(3) });
    expect(await codeOf(whole.subarray(0, whole.length - 200))).toBe("CORRUPTED");
    expect(await codeOf(whole.subarray(0, whole.length >> 1))).toBe("CORRUPTED");
    expect(await codeOf(Buffer.from("%PDF-1.7\nnothing\n%%EOF"))).toBe("CORRUPTED");
    const packed = deflateSync(Buffer.from(LINE.repeat(200)));
    const half = stream(packed.subarray(0, packed.length >> 1), "/Filter /FlateDecode");
    expect(await codeOf(textPdf({ contents: [half] }))).toBe("CORRUPTED");
  });

  it("IMP-12@import FR 12: a page whose text names a font the file does not have is refused, not read without it", async () => {
    const drawing = LINE + LINE.replace("/F1", "/F2");
    expect(await codeOf(textPdf({ contents: [drawing] }))).toBe("CORRUPTED");
  });

  it("IMP-12@import FR 12: a page tree that goes in a circle is CORRUPTED", async () => {
    const catalog = "<< /Type /Catalog /Pages 2 0 R >>";
    const self = "<< /Type /Pages /Parent 2 0 R /Kids [2 0 R] /Count 1 >>";
    expect(await codeOf(pdfFile([catalog, self]))).toBe("CORRUPTED");
    const down = "<< /Type /Pages /Kids [3 0 R] /Count 2 >>";
    const up = "<< /Type /Pages /Parent 2 0 R /Kids [2 0 R] /Count 2 >>";
    expect(await codeOf(pdfFile([catalog, down, up]))).toBe("CORRUPTED");
  });

  it("IMP-12@import FR 12: a file that declares fewer pages than it has is refused, not cut", async () => {
    expect(await codeOf(textPdf({ contents: pages(5), count: 2 }))).toBe("CORRUPTED");
    expect(await codeOf(packedPdf(textPdfObjects({ contents: pages(5), count: 2 })))).toBe("CORRUPTED");
    expect(await codeOf(textPdf({ contents: pages(5), count: -1 }))).toBe("CORRUPTED");
  });

  it("IMP-12@import FR 13: a file that declares a billion pages is read by the pages it has", async () => {
    const { pages: read } = await reader.readPdf(textPdf({ contents: pages(3), count: 1_000_000_000 }));
    expect(read).toHaveLength(3);
  });

  it("IMP-12@import FR 12: a password is not damage; an owner's restriction alone opens", async () => {
    expect(await codeOf(encryptedPdf(LINE, "synthetic"))).toBe("ENCRYPTED");
    const { pages: read } = await reader.readPdf(encryptedPdf(LINE, ""));
    expect(read[0]!.words).toHaveLength(4);
  });
});

describe("IMP-12@import FR 13, IMP-01@import FR 16: the ceilings refuse, never cut", () => {
  it("IMP-12@import FR 13: the ceilings are 25 MB, 60 pages and 180 s", () => {
    expect(PDF_LIMITS).toMatchObject({ fileBytes: 25 * 1024 * 1024, pages: 60, timeoutMs: 180_000 });
  });

  it("IMP-12@import AC8: 75 pages are refused, 60 are read", { timeout: SLOW }, async () => {
    expect(await codeOf(textPdf({ contents: pages(75) }))).toBe("TOO_MANY_PAGES");
    expect(await codeOf(textPdf({ contents: pages(61) }))).toBe("TOO_MANY_PAGES");
    expect((await reader.readPdf(textPdf({ contents: pages(60) }))).pages).toHaveLength(60);
  });

  it("IMP-12@import AC8: 75 pages declared as one are refused before any text is read", async () => {
    // Every page is broken: reading one would answer CORRUPTED.
    const broken = stream("zz", "/Filter /FlateDecode");
    expect(await codeOf(textPdf({ contents: Array(75).fill(broken), count: 1 }))).toBe("TOO_MANY_PAGES");
  });

  it("IMP-12@import FR 13: a file over 25 MB is refused before a worker starts", async () => {
    const none = isolatedPdfReader({ workerUrl: new URL("file:///nowhere/worker.ts") });
    expect(await codeOf(new Uint8Array(PDF_LIMITS.fileBytes + 1), none)).toBe("FILE_TOO_LARGE");
    expect(await codeOf(new Uint8Array(PDF_LIMITS.fileBytes), none)).toBe("CORRUPTED");
  });

  it("IMP-01@import FR 16: a reading past its time is stopped", async () => {
    expect(await codeOf(textPdf({ contents: [LINE] }), isolatedPdfReader({ timeoutMs: 20 }))).toBe("TIMEOUT");
  });

  it(
    "IMP-12@import FR 2: a compressed bomb in a page ends at the memory limit",
    { timeout: SLOW },
    async () => {
      expect(await codeOf(textPdf({ contents: [stream(bomb(4096), "/Filter /FlateDecode")] }))).toBe(
        "MEMORY",
      );
    },
  );

  it("IMP-12@import FR 2: a huge object stream ends at the memory limit", { timeout: SLOW }, async () => {
    expect(await codeOf(packedPdf(textPdfObjects({ contents: [LINE] }), 4096))).toBe("MEMORY");
  });

  it(
    "IMP-12@import FR 13: more text or objects than the ceilings is TOO_COMPLEX",
    { timeout: SLOW },
    async () => {
      const flood = flate(draw("a".repeat(80), 50, 700).repeat(PDF_LIMITS.characters / 80 + 1));
      expect(await codeOf(textPdf({ contents: [flood] }))).toBe("TOO_COMPLEX");
      const many = Array.from({ length: PDF_LIMITS.objects }, () => "1");
      expect(await codeOf(textPdf({ contents: [LINE], extra: many }))).toBe("TOO_COMPLEX");
    },
  );
});
