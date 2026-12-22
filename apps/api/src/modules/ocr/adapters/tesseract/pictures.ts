// The grey PNG the engine's decoder writes back (8 or 1 bit, not interlaced) and the grey PGM it is given.
import { inflateSync } from "node:zlib";
import { OcrError, type GrayImage } from "../../domain/index.ts";

export function readGrayPng(png: Uint8Array): GrayImage {
  const file = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  const width = file.readUInt32BE(16);
  const height = file.readUInt32BE(20);
  const [bits, colour, interlace] = [file[24]!, file[25]!, file[28]!];
  if (colour !== 0 || (bits !== 8 && bits !== 1) || interlace !== 0) throw new OcrError("CORRUPTED");
  const idat: Buffer[] = [];
  for (let at = 8; at + 12 <= file.length;) {
    const length = file.readUInt32BE(at);
    if (file.toString("latin1", at + 4, at + 8) === "IDAT") idat.push(file.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const stride = bits === 8 ? width : Math.ceil(width / 8);
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * height });
  const rows = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    for (let x = 0; x < stride; x++) {
      const left = x > 0 ? rows[y * stride + x - 1]! : 0;
      const up = y > 0 ? rows[(y - 1) * stride + x]! : 0;
      const corner = x > 0 && y > 0 ? rows[(y - 1) * stride + x - 1]! : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      rows[y * stride + x] = raw[y * (stride + 1) + 1 + x]! + guess;
    }
  }
  if (bits === 8) return { width, height, data: rows };
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      data[y * width + x] = (rows[y * stride + (x >> 3)]! >> (7 - (x % 8))) & 1 ? 255 : 0;
  return { width, height, data };
}

export function pgm({ width, height, data }: GrayImage): Uint8Array {
  return Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), data]);
}
