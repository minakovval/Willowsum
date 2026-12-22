// Synthetic PDFs built in code (IMP-12@import): invented text only, never a real statement.
import { createHash } from "node:crypto";
import { constants, deflateRawSync, deflateSync } from "node:zlib";

export type PdfObject = string | Buffer;

const latin = (text: string): Buffer => Buffer.from(text, "latin1");

/** A stream object with a true /Length. */
export function stream(data: PdfObject, dict = ""): Buffer {
  const body = typeof data === "string" ? latin(data) : data;
  return Buffer.concat([latin(`<< /Length ${body.length} ${dict} >>\nstream\n`), body, latin("\nendstream")]);
}

export const flate = (data: PdfObject, dict = ""): Buffer =>
  stream(deflateSync(data), `/Filter /FlateDecode ${dict}`);

/** Objects 1..n with a true cross-reference table; object 1 is the catalog. */
export function pdfFile(objects: readonly PdfObject[], trailer = ""): Buffer {
  const parts = [latin("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")];
  let at = parts[0]!.length;
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    const part = Buffer.concat([
      latin(`${i + 1} 0 obj\n`),
      typeof object === "string" ? latin(object) : object,
      latin("\nendobj\n"),
    ]);
    offsets.push(at);
    at += part.length;
    parts.push(part);
  });
  const rows = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  parts.push(
    latin(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows}trailer\n` +
        `<< /Size ${objects.length + 1} /Root 1 0 R ${trailer} >>\nstartxref\n${at}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}

/** zlib data that unpacks to `head`, `mebibytes` MiB of spaces and `tail`, built without ever holding them. */
export function bomb(mebibytes: number, head = "", tail = ""): Buffer {
  const part = (data: Buffer) => deflateRawSync(data, { finishFlush: constants.Z_FULL_FLUSH });
  const block = part(Buffer.alloc(1024 * 1024, 32));
  return Buffer.concat([
    Buffer.from([0x78, 0x9c]),
    part(latin(head)),
    ...Array.from({ length: mebibytes }, () => block),
    deflateRawSync(latin(tail)),
    Buffer.alloc(4),
  ]);
}

/**
 * The same objects as PDF 1.5 keeps them: dictionaries inside one compressed object stream, found through a
 * cross-reference stream; `padding` — MiB of spaces the object stream unpacks to before its first object.
 */
export function packedPdf(objects: readonly PdfObject[], padding = 0): Buffer {
  const parts = [latin("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")];
  let at = parts[0]!.length;
  const rows: number[][] = [[0, 0, 65535]];
  const holder = objects.length + 1;
  const put = (num: number, body: Buffer) => {
    rows[num] = [1, at, 0];
    const part = Buffer.concat([latin(`${num} 0 obj\n`), body, latin("\nendobj\n")]);
    at += part.length;
    parts.push(part);
  };
  let header = "";
  let packed = "";
  let count = 0;
  objects.forEach((object, i) => {
    if (typeof object !== "string") return put(i + 1, object);
    rows[i + 1] = [2, holder, count++];
    header += `${i + 1} ${packed.length} `;
    packed += `${object} `;
  });
  put(
    holder,
    stream(
      bomb(padding, header, packed),
      `/Type /ObjStm /N ${count} /First ${header.length + padding * 1024 * 1024} /Filter /FlateDecode`,
    ),
  );
  const start = at;
  rows[holder + 1] = [1, start, 0];
  const table = Buffer.concat(
    rows.map(([type, a, b]) => {
      const row = Buffer.alloc(7);
      row.writeUInt8(type!, 0);
      row.writeUInt32BE(a!, 1);
      row.writeUInt16BE(b!, 5);
      return row;
    }),
  );
  put(holder + 1, flate(table, `/Type /XRef /Size ${holder + 2} /W [1 4 2] /Root 1 0 R`));
  parts.push(latin(`startxref\n${start}\n%%EOF\n`));
  return Buffer.concat(parts);
}

const hex = (text: string): string =>
  [...Buffer.from(text, "utf16le").swap16()].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** Draws `text` at (x, y) from the bottom left; every character is 6 points wide at size 12. */
export const draw = (text: string, x: number, y: number): string =>
  `BT /F1 12 Tf 1 0 0 1 ${x} ${y} Tm <${hex(text)}> Tj ET\n`;

export const reversed = (text: string): string => [...text].reverse().join("");

/** A font whose codes are UTF-16 units, with a character map that says so (or `null`: no map at all). */
const TO_UNICODE =
  "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapType 2 def\n" +
  "1 begincodespacerange <0000> <FFFF> endcodespacerange\n" +
  "1 beginbfrange <0000> <FFFF> <0000> endbfrange\nendcmap end end";

const FONT = 3;
const FIRST_PAGE = 7;

export interface TextPdf {
  readonly contents: readonly PdfObject[];
  /** Extra entries of the catalog, the pages and the trailer; extra objects come after the pages'. */
  readonly catalog?: string;
  readonly page?: string;
  readonly trailer?: string;
  readonly count?: number;
  readonly extra?: readonly PdfObject[];
}

/** The number of the first extra object of a `textPdf` with this many pages. */
export const extraAt = (pages: number): number => FIRST_PAGE + pages * 2;

/** A PDF of text pages (A4); each content is the page's drawing, already a stream when it is a Buffer. */
export function textPdfObjects(options: TextPdf): PdfObject[] {
  const { contents } = options;
  const kids = contents.map((_, i) => `${FIRST_PAGE + i * 2} 0 R`).join(" ");
  return [
    `<< /Type /Catalog /Pages 2 0 R ${options.catalog ?? ""} >>`,
    `<< /Type /Pages /Kids [${kids}] /Count ${options.count ?? contents.length} >>`,
    "<< /Type /Font /Subtype /Type0 /BaseFont /Synthetic /Encoding /Identity-H /DescendantFonts [4 0 R] /ToUnicode 6 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Synthetic /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 /FontDescriptor 5 0 R >>",
    "<< /Type /FontDescriptor /FontName /Synthetic /Flags 4 /FontBBox [0 -200 1000 800] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>",
    stream(TO_UNICODE),
    ...contents.flatMap((content, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${FIRST_PAGE + i * 2 + 1} 0 R ` +
        `/Resources << /Font << /F1 ${FONT} 0 R >> >> ${options.page ?? ""} >>`,
      typeof content === "string" ? flate(content) : content,
    ]),
    ...(options.extra ?? []),
  ];
}

export const textPdf = (options: TextPdf): Buffer => pdfFile(textPdfObjects(options), options.trailer);

const PAD = Buffer.from("28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A", "hex");
const md5 = (...parts: Buffer[]): Buffer => createHash("md5").update(Buffer.concat(parts)).digest();

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i]! + key[i % key.length]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
  }
  let [i, j] = [0, 0];
  return data.map((byte) => {
    i = (i + 1) & 255;
    j = (j + s[i]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
    return byte ^ s[(s[i]! + s[j]!) & 255]!;
  }) as Buffer;
}

/** One page under the 40-bit standard handler; an empty user password is what an owner-only protection leaves. */
export function encryptedPdf(drawing: string, userPassword: string): Buffer {
  const id = Buffer.alloc(16, 7);
  const owner = Buffer.alloc(32, 9);
  const permissions = Buffer.from([0xc0, 0xff, 0xff, 0xff]);
  const key = md5(Buffer.concat([latin(userPassword), PAD]).subarray(0, 32), owner, permissions, id).subarray(
    0,
    5,
  );
  const sealed = (num: number, data: string) =>
    stream(rc4(md5(key, Buffer.from([num, 0, 0, 0, 0])).subarray(0, 10), latin(data)));
  const objects = textPdfObjects({ contents: [sealed(FIRST_PAGE + 1, drawing)] });
  objects[5] = sealed(6, TO_UNICODE);
  objects[3] = String(objects[3]).replace(
    /\((Adobe|Identity)\)/g,
    (_, name: string) =>
      `<${rc4(md5(key, Buffer.from([4, 0, 0, 0, 0])).subarray(0, 10), latin(name)).toString("hex")}>`,
  );
  const encrypt =
    `/Encrypt << /Filter /Standard /V 1 /R 2 /P -64 /O <${owner.toString("hex")}> ` +
    `/U <${rc4(key, PAD).toString("hex")}> >> /ID [<${id.toString("hex")}> <${id.toString("hex")}>]`;
  return pdfFile(objects, encrypt);
}
