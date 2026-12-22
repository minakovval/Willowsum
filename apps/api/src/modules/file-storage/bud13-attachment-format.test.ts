import { describe, expect, it } from "vitest";
import { attachmentFormat } from "./domain/index.ts";
import { pdf } from "./synthetic-files.ts";

const heif = (brand: string) =>
  Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${brand}`), Buffer.alloc(16)]);

describe("BUD-13@import FR 4: the types of an attachment, by the bytes", () => {
  it("BUD-13@import FR 4: JPG, PNG, HEIC and PDF", () => {
    expect(attachmentFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0]))).toBe("jpg");
    expect(attachmentFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("png");
    for (const brand of ["heic", "heix", "mif1"]) expect(attachmentFormat(heif(brand)), brand).toBe("heic");
    expect(attachmentFormat(pdf())).toBe("pdf");
  });

  it("BUD-13@import FR 4: anything else is none of them", () => {
    for (const bytes of [Buffer.alloc(0), Buffer.from("a,b\n1,2\n"), Buffer.from("GIF89a"), heif("avif")])
      expect(attachmentFormat(bytes), bytes.toString("latin1")).toBeNull();
  });
});
