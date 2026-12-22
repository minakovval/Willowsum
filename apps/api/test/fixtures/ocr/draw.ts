// Synthetic pages drawn in code: a stroke font on grey pixels, and the picture files a test needs. No real document.
import { deflateSync } from "node:zlib";
import type { GrayImage } from "../../../src/modules/ocr/domain/index.ts";

/** Glyphs on a 4×6 grid: polylines, points as two digits «xy», strokes separated by spaces. */
const GLYPHS: Readonly<Record<string, string>> = {
  "0": "10-30-41-45-36-16-05-01-10",
  "1": "11-20-26 16-36",
  "2": "01-10-30-41-42-06-46",
  "3": "01-10-30-41-42-33-23 33-44-45-36-16-05",
  "4": "36-30-04-44",
  "5": "40-00-02-32-43-45-36-06",
  "6": "30-10-01-05-16-36-45-44-33-03",
  "7": "00-40-16",
  "8": "10-30-41-42-33-13-02-01-10 13-04-05-16-36-45-44-33",
  "9": "43-13-02-01-10-30-41-45-36-16",
  A: "06-02-20-42-46 04-44",
  B: "06-00-30-41-42-33-03 33-44-45-36-06",
  C: "41-30-10-01-05-16-36-45",
  D: "00-20-42-44-26-06-00",
  E: "40-00-06-46 03-33",
  F: "40-00-06 03-33",
  G: "41-30-10-01-05-16-36-45-43-23",
  H: "00-06 40-46 03-43",
  I: "10-30 20-26 16-36",
  K: "00-06 40-04 13-46",
  L: "00-06-46",
  M: "06-00-23-40-46",
  N: "06-00-46-40",
  O: "10-30-41-45-36-16-05-01-10",
  P: "06-00-30-41-42-33-03",
  R: "06-00-30-41-42-33-03 23-46",
  S: "41-30-10-01-02-13-33-44-45-36-16-05",
  T: "00-40 20-26",
  U: "00-05-16-36-45-40",
  V: "00-26-40",
  Y: "00-23-40 23-26",
  // Cyrillic
  И: "00-06-40-46",
  Ї: "20-22 23-26 16-36 00-00 40-40",
  В: "06-00-30-41-42-33-03 33-44-45-36-06",
  П: "06-00-40-46",
  Л: "06-20-30-36",
  Т: "00-40 20-26",
  Ю: "00-06 03-13 20-30-41-45-36-26-15-11-20",
  О: "10-30-41-45-36-16-05-01-10",
  А: "06-02-20-42-46 04-44",
  Р: "06-00-30-41-42-33-03",
  К: "00-06 40-04 13-46",
  Е: "40-00-06-46 03-33",
  С: "41-30-10-01-05-16-36-45",
  "-": "13-33",
  "+": "13-33 22-24",
  ".": "15-16",
  ",": "15-16-07",
};

export interface Canvas extends GrayImage {
  readonly data: Uint8Array;
}

export function canvas(width: number, height: number, level = 255): Canvas {
  return { width, height, data: new Uint8Array(width * height).fill(level) };
}

/** A straight stroke with round ends. */
export function stroke(
  page: Canvas,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thick: number,
  level = 0,
): void {
  const radius = thick / 2;
  const [dx, dy] = [x1 - x0, y1 - y0];
  const length = dx * dx + dy * dy || 1;
  for (let y = Math.floor(Math.min(y0, y1) - radius); y <= Math.ceil(Math.max(y0, y1) + radius); y++)
    for (let x = Math.floor(Math.min(x0, x1) - radius); x <= Math.ceil(Math.max(x0, x1) + radius); x++) {
      if (x < 0 || y < 0 || x >= page.width || y >= page.height) continue;
      const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / length));
      const distance = Math.hypot(x - x0 - t * dx, y - y0 - t * dy);
      const cover = Math.max(0, Math.min(1, radius + 0.5 - distance));
      if (cover > 0) {
        const at = y * page.width + x;
        page.data[at] = Math.min(page.data[at]!, Math.round(255 - cover * (255 - level)));
      }
    }
}

/** Draws a line of text; `unit` is one step of the grid (the capital height is 6 units). */
export function text(page: Canvas, value: string, x: number, y: number, unit = 8): void {
  let at = x;
  for (const char of value) {
    if (char === " ") {
      at += unit * 5;
      continue;
    }
    const glyph = GLYPHS[char];
    if (!glyph) throw new Error(`no glyph: ${char}`);
    for (const line of glyph.split(" ")) {
      const points = line.split("-").map((p) => [at + Number(p[0]) * unit, y + Number(p[1]) * unit] as const);
      for (let i = 1; i < points.length; i++) stroke(page, ...points[i - 1]!, ...points[i]!, unit * 0.9);
    }
    at += unit * (char === "." || char === "," ? 3.5 : 6.2);
  }
}

/** A page of lines of text. */
export function page(lines: readonly string[], width = 1600, height = 900, unit = 8): Canvas {
  const out = canvas(width, height);
  lines.forEach((line, i) => text(out, line, 80, 100 + i * unit * 14, unit));
  return out;
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}

/** An 8-bit grey PNG; `declared` overrides the size the header states. */
export function png(image: GrayImage, declared: { width?: number; height?: number } = {}): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(declared.width ?? image.width, 0);
  header.writeUInt32BE(declared.height ?? image.height, 4);
  header[8] = 8;
  const raw = Buffer.alloc((image.width + 1) * image.height);
  for (let y = 0; y < image.height; y++)
    raw.set(image.data.subarray(y * image.width, (y + 1) * image.width), y * (image.width + 1) + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** An uncompressed grey TIFF, one strip per picture. */
export function tiff(pictures: readonly GrayImage[], compression = 1): Uint8Array {
  const parts: Buffer[] = [Buffer.from([0x49, 0x49, 42, 0, 0, 0, 0, 0])];
  let at = 8;
  let link = { part: parts[0]!, offset: 4 };
  for (const image of pictures) {
    const data = Buffer.from(image.data.length % 2 ? [...image.data, 0] : image.data);
    const strip = at;
    parts.push(data);
    at += data.length;
    const tags: [number, number, number][] = [
      [256, 4, image.width],
      [257, 4, image.height],
      [258, 3, 8],
      [259, 3, compression],
      [262, 3, 1],
      [273, 4, strip],
      [277, 3, 1],
      [278, 4, image.height],
      [279, 4, image.data.length],
    ];
    const ifd = Buffer.alloc(2 + tags.length * 12 + 4);
    ifd.writeUInt16LE(tags.length, 0);
    tags.forEach(([tag, type, value], i) => {
      ifd.writeUInt16LE(tag, 2 + i * 12);
      ifd.writeUInt16LE(type, 4 + i * 12);
      ifd.writeUInt32LE(1, 6 + i * 12);
      ifd.writeUInt32LE(value, 10 + i * 12);
    });
    link.part.writeUInt32LE(at, link.offset);
    link = { part: ifd, offset: ifd.length - 4 };
    parts.push(ifd);
    at += ifd.length;
  }
  return Buffer.concat(parts);
}

/** A 48×24 white picture with a black square at (4…20, 4…20), made with a script; `jpegTurned` carries EXIF orientation 6. */
export const SQUARE = {
  jpeg: "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAAYADABAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/AO/+JvxN/wCFc/2X/wASj+0Pt/m/8vPlbNmz/YbOd/t0rz//AIaa/wCpR/8AKl/9qrsPhx8YP+FgeIbjSf7C+weTaNc+b9r83OHRduNi/wB/Oc9q9Qoor5//AGmv+ZW/7e//AGjXgFewfs4/8lD1D/sFSf8Ao2Kvp+iivL/jB8ONY+IH9jf2Tc2MP2Hz/M+1u653+XjG1W/uHrjtXmH/AAzj4w/6CWh/9/5v/jVd38JvhNr3gPxVdapql3ps0Etk9uq2sjswYujZO5FGMIe/pXslFFf/2Q==",
  webp: "UklGRlwAAABXRUJQVlA4IFAAAADQAwCdASowABgAPmUmj0WkIiEapABABkS0gAA9EAriufVPNdtJTwAA/v6Txf//lYhifLr/4ut/+Yz/+wEQX2cf/9Of/dKv/2AjrO5kHQAAAA==",
  jpegTurned:
    "/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAAYADABAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/AO/+JvxN/wCFc/2X/wASj+0Pt/m/8vPlbNmz/YbOd/t0rz//AIaa/wCpR/8AKl/9qrsPhx8YP+FgeIbjSf7C+weTaNc+b9r83OHRduNi/wB/Oc9q9Qoor5//AGmv+ZW/7e//AGjXgFewfs4/8lD1D/sFSf8Ao2Kvp+iivL/jB8ONY+IH9jf2Tc2MP2Hz/M+1u653+XjG1W/uHrjtXmH/AAzj4w/6CWh/9/5v/jVd38JvhNr3gPxVdapql3ps0Etk9uq2sjswYujZO5FGMIe/pXslFFf/2Q==",
} as const;
