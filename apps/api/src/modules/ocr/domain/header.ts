// What a picture says about itself, read from its first bytes and nothing unpacked (IMP-13@import FR 1): the format,
// the size in pixels — every size the file declares, so that a false outer one does not hide a huge inner one — the
// EXIF orientation of a photo and the pictures of a TIFF. The decoder only ever sees a file that passed here.
import { checkDimensions, OCR_LIMITS, OcrError } from "./limits.ts";

export interface PictureHeader {
  readonly format: "png" | "jpeg" | "webp" | "tiff";
  readonly width: number;
  readonly height: number;
  /** EXIF orientation 1…8 of a JPEG; 1 elsewhere. */
  readonly orientation: number;
  readonly pages: number;
  /** For a TIFF: the file whose first picture is the asked one. */
  readonly bytes: Uint8Array;
}

const corrupted = (): never => {
  throw new OcrError("CORRUPTED");
};

class Reader {
  private readonly view: DataView;
  readonly length: number;
  constructor(bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.length = bytes.byteLength;
  }
  u8 = (at: number): number => (at < this.length ? this.view.getUint8(at) : corrupted());
  u16 = (at: number, little = false): number =>
    at + 2 <= this.length ? this.view.getUint16(at, little) : corrupted();
  u32 = (at: number, little = false): number =>
    at + 4 <= this.length ? this.view.getUint32(at, little) : corrupted();
  text = (at: number, length: number): string =>
    Array.from({ length }, (_, i) => String.fromCharCode(this.u8(at + i))).join("");
}

function png(file: Reader): [number, number] {
  if (file.text(12, 4) !== "IHDR") corrupted();
  return [file.u32(16), file.u32(20)];
}

/** The orientation tag of an EXIF block that starts at `at` (the TIFF header inside APP1). */
function exifOrientation(file: Reader, at: number, end: number): number {
  const little = file.text(at, 2) === "II";
  const ifd = at + file.u32(at + 4, little);
  if (ifd + 2 > end) return 1;
  const entries = file.u16(ifd, little);
  for (let i = 0; i < entries && ifd + 14 + i * 12 <= end; i++) {
    const entry = ifd + 2 + i * 12;
    if (file.u16(entry, little) !== 0x0112) continue;
    const value = file.u16(entry + 8, little);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

function jpeg(file: Reader): { size: [number, number]; orientation: number } {
  let at = 2;
  let orientation = 1;
  while (at + 4 <= file.length) {
    if (file.u8(at) !== 0xff) corrupted();
    const marker = file.u8(at + 1);
    if (marker === 0xff) {
      at++;
      continue;
    }
    const length = file.u16(at + 2);
    if (length < 2) corrupted();
    if (marker === 0xe1 && length >= 16 && file.text(at + 4, 6) === "Exif\0\0")
      orientation = exifOrientation(file, at + 10, Math.min(file.length, at + 2 + length));
    // SOF0…SOF15, but not DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { size: [file.u16(at + 7), file.u16(at + 5)], orientation };
    if (marker === 0xda) break;
    at += 2 + length;
  }
  return corrupted();
}

/** The canvas of an extended WebP and the size of every picture inside it. */
function webp(file: Reader): [number, number][] {
  const sizes: [number, number][] = [];
  const u24 = (at: number) => file.u8(at) | (file.u8(at + 1) << 8) | (file.u8(at + 2) << 16);
  let at = 12;
  while (at + 8 <= file.length) {
    const kind = file.text(at, 4);
    const length = file.u32(at + 4, true);
    const data = at + 8;
    if (kind === "VP8X") sizes.push([u24(data + 4) + 1, u24(data + 7) + 1]);
    else if (kind === "VP8 ")
      sizes.push([file.u16(data + 6, true) & 0x3fff, file.u16(data + 8, true) & 0x3fff]);
    else if (kind === "VP8L") {
      const bits = file.u32(data + 1, true);
      sizes.push([(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1]);
    } else if (kind === "ANIM" || kind === "ANMF") throw new OcrError("UNSUPPORTED_FORMAT");
    at = data + length + (length % 2);
  }
  return sizes.length > 0 ? sizes : corrupted();
}

/** TIFF compressions the decoder reads by the picture's own size: none, fax, LZW, deflate, PackBits. */
const TIFF_COMPRESSIONS = new Set([1, 2, 3, 4, 5, 8, 32946, 32773]);
const TIFF_WIDTH = [256, 322];
const TIFF_HEIGHT = [257, 323];

interface Ifd {
  readonly at: number;
  readonly width: number;
  readonly height: number;
}

function tiffPages(file: Reader, little: boolean): Ifd[] {
  const pages: Ifd[] = [];
  const seen = new Set<number>();
  let at = file.u32(4, little);
  while (at !== 0) {
    if (seen.has(at)) corrupted();
    if (seen.size >= OCR_LIMITS.tiffPages) throw new OcrError("IMAGE_TOO_LARGE");
    seen.add(at);
    const entries = file.u16(at, little);
    let width = 0;
    let height = 0;
    for (let i = 0; i < entries; i++) {
      const entry = at + 2 + i * 12;
      const tag = file.u16(entry, little);
      const type = file.u16(entry + 2, little);
      const count = file.u32(entry + 4, little);
      const value = type === 3 ? file.u16(entry + 8, little) : file.u32(entry + 8, little);
      // A repeated tag: the largest value counts, whichever the decoder takes.
      if (TIFF_WIDTH.includes(tag)) width = Math.max(width, value);
      if (TIFF_HEIGHT.includes(tag)) height = Math.max(height, value);
      if (tag === 259 && !TIFF_COMPRESSIONS.has(value)) throw new OcrError("UNSUPPORTED_FORMAT");
      // Bits per sample and samples per pixel multiply the memory of a decoded row.
      if (tag === 258 && count === 1 && value > 16) throw new OcrError("UNSUPPORTED_FORMAT");
      if (tag === 277 && value > 4) throw new OcrError("UNSUPPORTED_FORMAT");
      // Strip and tile positions and lengths: the data they point to must be in the file.
      if ((tag === 279 || tag === 325) && !tiffDataFits(file, little, at, entries, tag, type, count))
        corrupted();
    }
    pages.push({ at, width, height });
    at = file.u32(at + 2 + entries * 12, little);
  }
  return pages.length > 0 ? pages : corrupted();
}

/** Whether every strip (tile) ends inside the file: a cut file is refused before the decoder sees it. */
function tiffDataFits(
  file: Reader,
  little: boolean,
  ifd: number,
  entries: number,
  countsTag: number,
  type: number,
  count: number,
): boolean {
  const offsetsTag = countsTag === 279 ? 273 : 324;
  const list = (entry: number, kind: number, items: number): number[] => {
    const size = kind === 3 ? 2 : 4;
    const at = items * size <= 4 ? entry + 8 : file.u32(entry + 8, little);
    if (at + items * size > file.length) corrupted();
    return Array.from({ length: items }, (_, i) =>
      size === 2 ? file.u16(at + i * 2, little) : file.u32(at + i * 4, little),
    );
  };
  let offsets: number[] | null = null;
  let lengths: number[] = [];
  for (let i = 0; i < entries; i++) {
    const entry = ifd + 2 + i * 12;
    const tag = file.u16(entry, little);
    if (tag === countsTag) lengths = list(entry, type, count);
    if (tag === offsetsTag) offsets = list(entry, file.u16(entry + 2, little), file.u32(entry + 4, little));
  }
  return offsets !== null && lengths.every((length, i) => (offsets[i] ?? Infinity) + length <= file.length);
}

/**
 * The header of the `page`-th picture (from 1) of a file, or a refusal: an unknown or unsupported format (HEIC among
 * them), a cut header, or a declared size over the ceilings.
 */
export function pictureHeader(bytes: Uint8Array, page = 1): PictureHeader {
  if (bytes.byteLength > OCR_LIMITS.fileBytes) throw new OcrError("FILE_TOO_LARGE");
  if (bytes.byteLength < 12) corrupted();
  const file = new Reader(bytes);
  const checked = (header: Omit<PictureHeader, "bytes">, asked: Uint8Array = bytes): PictureHeader => {
    checkDimensions(header.width, header.height);
    if (page < 1 || page > header.pages) corrupted();
    return { ...header, bytes: asked };
  };
  const single = (format: PictureHeader["format"], [width, height]: [number, number], orientation = 1) =>
    checked({ format, width, height, orientation, pages: 1 });

  if (file.u32(0) === 0x89504e47 && file.u32(4) === 0x0d0a1a0a) return single("png", png(file));
  if (file.u16(0) === 0xffd8) {
    const read = jpeg(file);
    return single("jpeg", read.size, read.orientation);
  }
  if (file.text(0, 4) === "RIFF" && file.text(8, 4) === "WEBP") {
    const sizes = webp(file);
    for (const [width, height] of sizes) checkDimensions(width, height);
    return single("webp", sizes[0]!);
  }
  const order = file.text(0, 2);
  if ((order === "II" || order === "MM") && file.u16(2, order === "II") === 42) {
    const little = order === "II";
    const pages = tiffPages(file, little);
    for (const { width, height } of pages) checkDimensions(width, height);
    const asked = pages[page - 1] ?? corrupted();
    // A copy: `slice` of a Buffer is a view, and the patch must not reach the caller's file.
    const copy = new Uint8Array(bytes);
    new DataView(copy.buffer).setUint32(4, asked.at, little);
    return checked(
      { format: "tiff", width: asked.width, height: asked.height, orientation: 1, pages: pages.length },
      copy,
    );
  }
  throw new OcrError("UNSUPPORTED_FORMAT");
}
