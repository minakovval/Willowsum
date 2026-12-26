// Synthetic books for the tests of this folder: a ZIP writer and the parts of a SpreadsheetML package. It imports
// nothing of Node: it stands in the domain; a test that wants packed parts passes the packer.

export interface Part {
  readonly name: string;
  readonly content: string | Uint8Array;
  /** Raw deflate; a part without it is stored as it is. */
  readonly pack?: ((plain: Buffer) => Uint8Array) | undefined;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function zip(parts: readonly Part[]): Uint8Array {
  const local: Uint8Array[] = [];
  const directory: Buffer[] = [];
  let at = 0;
  for (const { name, content, pack } of parts) {
    const plain = Buffer.from(content);
    const data = pack ? pack(plain) : plain;
    const label = Buffer.from(name);
    // Method, time, CRC, both sizes and the name length, as the two headers share them.
    const shared = Buffer.alloc(22);
    shared.writeUInt16LE(pack ? 8 : 0, 0);
    shared.writeUInt32LE(crc32(plain), 6);
    shared.writeUInt32LE(data.length, 10);
    shared.writeUInt32LE(plain.length, 14);
    shared.writeUInt16LE(label.length, 18);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    shared.copy(head, 8);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    shared.copy(entry, 10);
    entry.writeUInt32LE(at, 42);
    local.push(head, label, data);
    directory.push(entry, label);
    at += head.length + label.length + data.length;
  }
  const size = directory.reduce((sum, piece) => sum + piece.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, ...directory, end]);
}

const RELATIONS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export const escaped = (text: string): string =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export interface SheetSpec {
  readonly name: string;
  /** The `<row>` elements. */
  readonly rows: string;
  readonly state?: "hidden" | "veryHidden";
  /** What stands before `<sheetData>`. */
  readonly before?: string | undefined;
}

export interface BookSpec {
  readonly sheets: readonly SheetSpec[];
  /** The `<si>` contents. */
  readonly strings?: readonly string[];
  /** Number-format codes of the styles 1, 2, …; a number is a built-in format. Style 0 is General. */
  readonly formats?: readonly (string | number)[];
  readonly date1904?: boolean;
}

export function partsOf({ sheets, strings, formats = [], date1904 }: BookSpec): Part[] {
  const relation = (id: string, type: string, target: string) =>
    `<Relationship Id="${id}" Type="${RELATIONS}/${type}" Target="${target}"/>`;
  const custom = formats.map((code, i) =>
    typeof code === "string" ? `<numFmt numFmtId="${164 + i}" formatCode="${escaped(code)}"/>` : "",
  );
  const styles = formats.map((code, i) => `<xf numFmtId="${typeof code === "string" ? 164 + i : code}"/>`);
  const listed = sheets.map(
    ({ name, state }, i) =>
      `<sheet name="${escaped(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"${state ? ` state="${state}"` : ""}/>`,
  );
  return [
    {
      name: "_rels/.rels",
      content: `<Relationships>${relation("rId1", "officeDocument", "xl/workbook.xml")}</Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns:r="${RELATIONS}"><workbookPr${date1904 ? ' date1904="1"' : ""}/><sheets>${listed.join("")}</sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<Relationships>${sheets
        .map((_, i) => relation(`rId${i + 1}`, "worksheet", `worksheets/sheet${i + 1}.xml`))
        .join(
          "",
        )}${relation("s", "styles", "styles.xml")}${strings ? relation("t", "sharedStrings", "/xl/sharedStrings.xml") : ""}</Relationships>`,
    },
    {
      name: "xl/styles.xml",
      content: `<styleSheet><numFmts>${custom.join("")}</numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/>${styles.join("")}</cellXfs></styleSheet>`,
    },
    ...(strings
      ? [
          {
            name: "xl/sharedStrings.xml",
            content: `<sst>${strings.map((s) => `<si>${s}</si>`).join("")}</sst>`,
          },
        ]
      : []),
    ...sheets.map(({ rows, before = "" }, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      content: `<worksheet>${before}<sheetData>${rows}</sheetData></worksheet>`,
    })),
  ];
}

export const book = (spec: BookSpec): Uint8Array => zip(partsOf(spec));

/** A cell of a text written in the sheet itself. */
export const text = (reference: string, value: string): string =>
  `<c r="${reference}" t="inlineStr"><is><t>${escaped(value)}</t></is></c>`;

/** A number cell; `style` is an index of `formats` from 1. */
export const num = (reference: string, value: string, style = 0): string =>
  `<c r="${reference}" s="${style}"><v>${value}</v></c>`;

export const row = (line: number, ...cells: string[]): string => `<row r="${line}">${cells.join("")}</row>`;

export const oneSheet = (rows: string, more: Partial<BookSpec & SheetSpec> = {}): Uint8Array =>
  book({ ...more, sheets: [{ name: "Sheet1", rows, before: more.before }] });
