// An XLSX book as sheets of records (ENG-13 FR 1, FR 4–FR 6). No formula is run and no link is followed.
import { TABLE_LIMITS } from "../../table.ts";
import {
  isZip,
  openPackage,
  PACKAGE_LIMITS,
  type Package,
  type PackageLimits,
  type Unzip,
} from "./package.ts";
import { refuse, refused, type Refused } from "./refusal.ts";
import { readSheet, type BookContext, type SheetCells } from "./sheet.ts";
import { readStyles, type CellStyle } from "./styles.ts";
import { storable, unescaped } from "./values.ts";
import { XmlReader } from "./xml.ts";

export type Visibility = "visible" | "hidden" | "veryHidden";

export interface BookSheet extends SheetCells {
  readonly name: string;
  readonly visibility: Visibility;
}

/** A sheet that is no table: named, not read. */
export interface OtherSheet {
  readonly name: string;
  readonly visibility: Visibility;
  readonly type: "chart" | "dialog" | "macro";
}

export interface Book {
  readonly kind: "book";
  /** Worksheets in the order of the workbook. */
  readonly sheets: readonly BookSheet[];
  readonly otherSheets: readonly OtherSheet[];
  /** ENG-13 FR 4: hidden rows that hold anything, and hidden worksheets. */
  readonly hiddenRows: number;
  readonly hiddenSheets: number;
  readonly date1904: boolean;
  /** The styles the cells name by index. */
  readonly styles: readonly CellStyle[];
}

interface Relation {
  readonly type: string;
  readonly target: string;
  readonly external: boolean;
}

/** Far above any real book; Excel itself bounds a sheet name by 31 characters. */
const MAX_SHEETS = 1_000;
const MAX_SHEET_NAME = 255;

/** Far above any real target. Splitting many million steps would abort the whole process, not only the worker. */
const MAX_TARGET_CHARS = 4_096;

/** A target of a relation as a name in the package, from the folder of the part that names it. */
function resolved(target: string, folder: string): string {
  if (target.length > MAX_TARGET_CHARS) refuse();
  const path: string[] = target.startsWith("/") ? [] : folder.split("/").filter(Boolean);
  for (const step of target.split("/")) {
    if (step === "..") path.pop();
    else if (step !== "" && step !== ".") path.push(step);
  }
  return path.join("/");
}

/** The relations of a part by id; a target inside the package is resolved. */
function relationsOf(pkg: Package, part: string): Map<string, Relation> {
  const cut = part.lastIndexOf("/") + 1;
  const bytes = pkg.read(`${part.slice(0, cut)}_rels/${part.slice(cut)}.rels`);
  const found = new Map<string, Relation>();
  if (!bytes) return found;
  const xml = new XmlReader(bytes);
  for (let event = xml.next(); event !== null; event = xml.next()) {
    if (event !== "open" || xml.name !== "Relationship") continue;
    const id = xml.get("Id") ?? refuse();
    if (found.has(id)) refuse();
    const target = xml.get("Target") ?? "";
    const external = xml.get("TargetMode") === "External";
    const type = xml.get("Type") ?? "";
    found.set(id, {
      type: type.slice(type.lastIndexOf("/") + 1),
      target: external ? target : resolved(target, part.slice(0, cut)),
      external,
    });
  }
  return found;
}

interface Listed {
  readonly name: string;
  readonly visibility: Visibility;
  readonly id: string;
}

interface Workbook {
  readonly part: string;
  readonly sheets: readonly Listed[];
  readonly date1904: boolean;
  readonly uncounted: boolean;
}

/** The workbook of a SpreadsheetML package; null when the package holds another document. */
export function findWorkbook(pkg: Package): Workbook | null {
  const main = [...relationsOf(pkg, "").values()].find((r) => r.type === "officeDocument" && !r.external);
  const part = main?.target ?? "xl/workbook.xml";
  const bytes = part.toLowerCase().endsWith(".xml") ? pkg.read(part) : null;
  if (!bytes) return null;
  const xml = new XmlReader(bytes);
  const sheets: Listed[] = [];
  let date1904 = false;
  let uncounted = false;
  let listing = false;
  for (let event = xml.next(); event !== null; event = xml.next()) {
    if (event === "close" && xml.name === "sheets") listing = false;
    if (event !== "open") continue;
    if (xml.depth === 1 && xml.name !== "workbook") return null;
    if (xml.name === "workbookPr" && xml.depth === 2)
      // Only the workbook's own: Excel writes an `x15:workbookPr` without `date1904` in the extension list too.
      date1904 = /^(?:1|true)$/.test(xml.get("date1904") ?? "");
    else if (xml.name === "calcPr" && xml.depth === 2)
      uncounted = /^(?:1|true)$/.test(xml.get("fullCalcOnLoad") ?? "");
    else if (xml.name === "sheets" && xml.depth === 2) listing = true;
    else if (xml.name === "sheet" && listing) {
      const state = xml.get("state") ?? "visible";
      if (state !== "visible" && state !== "hidden" && state !== "veryHidden") refuse();
      const name = xml.get("name") ?? "";
      // Each listed sheet goes into the result: one relation listed millions of times would fill the memory.
      if (sheets.length >= MAX_SHEETS || name.length > MAX_SHEET_NAME) refuse("too-large");
      sheets.push({
        name: storable(name),
        visibility: state as Visibility,
        id: xml.getPrefixed("id") ?? refuse(),
      });
    }
  }
  return { part, sheets, date1904, uncounted };
}

/** Shared strings: the runs of each item joined, phonetic runs left out. */
function readStrings(bytes: Uint8Array): string[] {
  const xml = new XmlReader(bytes);
  const strings: string[] = [];
  let item: string[] | null = null;
  let inText = false;
  let phonetic = 0;
  for (let event = xml.next(); event !== null; event = xml.next()) {
    if (event === "text") {
      if (inText) item!.push(xml.text);
    } else if (event === "open") {
      // An element inside a text would cut it short.
      if (inText) refuse();
      if (xml.name === "si" && xml.depth === 2) item = [];
      else if (xml.name === "rPh") phonetic++;
      else inText = item !== null && xml.name === "t" && !phonetic;
    } else {
      inText = false;
      if (xml.name === "rPh") phonetic--;
      else if (xml.name === "si" && xml.depth === 1) {
        if (strings.push(unescaped(item!.join(""))) > TABLE_LIMITS.maxCells) refuse("too-large");
        item = null;
      }
    }
  }
  return strings;
}

const OTHER_SHEETS: Readonly<Record<string, OtherSheet["type"]>> = {
  chartsheet: "chart",
  dialogsheet: "dialog",
  xlMacrosheet: "macro",
  xlIntlMacrosheet: "macro",
};

function read(bytes: Uint8Array, unzip: Unzip, limits: PackageLimits): Book {
  const pkg = openPackage(bytes, unzip, limits);
  const workbook = findWorkbook(pkg) ?? refuse("unsupported-content");
  const relations = relationsOf(pkg, workbook.part);
  /** The part a relation of this type names; a named part must be there. */
  const shared = (type: string): Uint8Array | null => {
    const found = [...relations.values()].find((r) => r.type === type && !r.external);
    return found ? (pkg.read(found.target) ?? refuse()) : null;
  };
  const styleBytes = shared("styles");
  const stringBytes = shared("sharedStrings");
  const book: BookContext = {
    styles: styleBytes ? readStyles(styleBytes) : [],
    strings: stringBytes ? readStrings(stringBytes) : [],
    date1904: workbook.date1904,
    uncounted: workbook.uncounted,
    used: { rows: 0, lines: 0, cells: 0, bytes: 0, ranged: 0 },
  };
  const sheets: BookSheet[] = [];
  const otherSheets: OtherSheet[] = [];
  const parts = new Set<string>();
  for (const { name, visibility, id } of workbook.sheets) {
    const relation = relations.get(id) ?? refuse();
    if (Object.hasOwn(OTHER_SHEETS, relation.type)) {
      otherSheets.push({ name, visibility, type: OTHER_SHEETS[relation.type]! });
      continue;
    }
    // One part listed twice would be read as two sheets.
    const target = relation.target.toLowerCase();
    if (relation.type !== "worksheet" || relation.external || parts.has(target)) refuse();
    parts.add(target);
    const part = pkg.read(relation.target) ?? refuse();
    sheets.push({ name, visibility, ...readSheet(part, book) });
  }
  if (sheets.length + otherSheets.length === 0) refuse();
  return {
    kind: "book",
    sheets,
    otherSheets,
    hiddenRows: sheets.reduce((sum, sheet) => sum + sheet.hiddenRecords.length, 0),
    hiddenSheets: sheets.filter((sheet) => sheet.visibility !== "visible").length,
    date1904: book.date1904,
    styles: book.styles,
  };
}

/** Never throws: whatever the bytes, a full reading or a refusal. */
export function readWorkbook(
  bytes: Uint8Array,
  unzip: Unzip,
  limits: PackageLimits = PACKAGE_LIMITS,
): Book | Refused {
  if (!isZip(bytes)) return { kind: "refused", reason: "unsupported-content" };
  try {
    return read(bytes, unzip, limits);
  } catch (error) {
    return refused(error);
  }
}
