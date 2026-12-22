import { describe, expect, it } from "vitest";
import { canvas, png, SQUARE, tiff } from "../../../../test/fixtures/ocr/draw.ts";
import { pictureHeader } from "./header.ts";
import { OCR_LIMITS } from "./limits.ts";

const small = canvas(48, 24);
const b64 = (value: string) => new Uint8Array(Buffer.from(value, "base64"));
const codeOf = (job: () => unknown): string => {
  try {
    job();
    return "accepted";
  } catch (error) {
    return (error as { code: string }).code;
  }
};

describe("IMP-13@import FR 1: a picture's header is read before anything is unpacked", () => {
  it("IMP-13@import FR 1: names the format and the size of PNG, JPEG, WebP and TIFF", () => {
    expect(pictureHeader(png(small))).toMatchObject({ format: "png", width: 48, height: 24, pages: 1 });
    expect(pictureHeader(b64(SQUARE.jpeg))).toMatchObject({ format: "jpeg", width: 48, height: 24 });
    expect(pictureHeader(b64(SQUARE.webp))).toMatchObject({ format: "webp", width: 48, height: 24 });
    expect(pictureHeader(tiff([small, canvas(10, 20)]), 2)).toMatchObject({
      format: "tiff",
      width: 10,
      height: 20,
      pages: 2,
    });
  });

  it("IMP-13@import FR 1: choosing a TIFF picture leaves the caller's bytes as they were", () => {
    const file = Buffer.from(tiff([small, canvas(10, 20)]));
    const before = Buffer.from(file);
    pictureHeader(file, 2);
    expect(file.equals(before)).toBe(true);
    expect(pictureHeader(file, 1).width).toBe(48);
  });

  it("IMP-13@import FR 2: reads the EXIF orientation of a phone photo", () => {
    expect(pictureHeader(b64(SQUARE.jpeg)).orientation).toBe(1);
    expect(pictureHeader(b64(SQUARE.jpegTurned)).orientation).toBe(6);
  });

  it("IMP-13@import FR 1: a declared size over the ceiling is refused before decoding", () => {
    const { side, pixels } = OCR_LIMITS;
    expect(codeOf(() => pictureHeader(png(small, { width: side + 1 })))).toBe("IMAGE_TOO_LARGE");
    expect(codeOf(() => pictureHeader(png(small, { width: 9000, height: pixels / 8000 })))).toBe(
      "IMAGE_TOO_LARGE",
    );
    // A huge second picture hides behind a small first one.
    const two = Buffer.from(tiff([small, canvas(10, 20)]));
    two.writeUInt32LE(60_000, two.length - 9 * 12 - 4 + 8);
    expect(codeOf(() => pictureHeader(two))).toBe("IMAGE_TOO_LARGE");
    // A small WebP canvas over a frame that declares 16383 × 16383.
    const frame = Buffer.alloc(30 + 18);
    frame.write("RIFF", 0);
    frame.write("WEBPVP8X", 8);
    frame.writeUInt32LE(10, 16);
    frame.write("VP8 ", 30);
    frame.writeUInt32LE(10, 34);
    frame.writeUInt16LE(16_383, 44);
    frame.writeUInt16LE(16_383, 46);
    expect(codeOf(() => pictureHeader(frame))).toBe("IMAGE_TOO_LARGE");
  });

  it("IMP-13@import FR 1: a cut file, a looping TIFF and an empty size are damage", () => {
    for (const bytes of [png(small), b64(SQUARE.jpeg), b64(SQUARE.webp), tiff([small])])
      expect(codeOf(() => pictureHeader(bytes.subarray(0, 14)))).toBe("CORRUPTED");
    expect(codeOf(() => pictureHeader(tiff([small]).subarray(0, 200)))).toBe("CORRUPTED");
    expect(codeOf(() => pictureHeader(png(small, { width: 0 })))).toBe("CORRUPTED");
    const loop = Buffer.from(tiff([small]));
    loop.writeUInt32LE(loop.readUInt32LE(4), loop.length - 4);
    expect(codeOf(() => pictureHeader(loop))).toBe("CORRUPTED");
  });

  it("IMP-13@import FR 1: HEIC, other formats and JPEG inside TIFF are not supported", () => {
    const heic = Buffer.from("\0\0\0\x18ftypheic\0\0\0\0mif1heic", "latin1");
    expect(codeOf(() => pictureHeader(heic))).toBe("UNSUPPORTED_FORMAT");
    expect(codeOf(() => pictureHeader(Buffer.from("GIF89a0000000000")))).toBe("UNSUPPORTED_FORMAT");
    expect(codeOf(() => pictureHeader(tiff([small], 7)))).toBe("UNSUPPORTED_FORMAT");
    expect(codeOf(() => pictureHeader(new Uint8Array(OCR_LIMITS.fileBytes + 1)))).toBe("FILE_TOO_LARGE");
  });
});
