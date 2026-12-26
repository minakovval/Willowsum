// The number format of each cell style, and whether it shows a date or a time. ENG-13 part 2 reads the code for signs.
import { refuse } from "./refusal.ts";
import { XmlReader } from "./xml.ts";

export type Shows = "date" | "time" | "elapsed" | null;

export interface CellStyle {
  /** The number-format code; null when the file names a format this reader does not know. */
  readonly code: string | null;
  readonly shows: Shows;
}

/** Built-in formats by id (ECMA-376 18.8.30); the dates of other locales read as a date. */
const BUILTIN: Readonly<Record<number, string>> = {
  0: "General",
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  5: '"$"#,##0_);\\("$"#,##0\\)',
  6: '"$"#,##0_);[Red]\\("$"#,##0\\)',
  7: '"$"#,##0.00_);\\("$"#,##0.00\\)',
  8: '"$"#,##0.00_);[Red]\\("$"#,##0.00\\)',
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  12: "# ?/?",
  13: "# ??/??",
  14: "mm-dd-yy",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "m/d/yy h:mm",
  37: "#,##0 ;(#,##0)",
  38: "#,##0 ;[Red](#,##0)",
  39: "#,##0.00;(#,##0.00)",
  40: "#,##0.00;[Red](#,##0.00)",
  41: '_(* #,##0_);_(* \\(#,##0\\);_(* "-"_);_(@_)',
  42: '_("$"* #,##0_);_("$"* \\(#,##0\\);_("$"* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)',
  44: '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)',
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mmss.0",
  48: "##0.0E+0",
  49: "@",
};
for (const id of [27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 57, 58])
  Object.assign(BUILTIN, { [id]: "yyyy-mm-dd" });
for (const id of [32, 33, 55, 56]) Object.assign(BUILTIN, { [id]: "h:mm:ss" });

/** Excel's own bound of a format code. */
const MAX_CODE = 255;
/** As many as there may be cell styles. */
const MAX_FORMATS = 65_535;

/** What the first section of a code shows: quoted, escaped, bracketed and padding parts are no tokens. */
export function showsOf(code: string): Shows {
  if (code.length > MAX_CODE) return null;
  let tokens = "";
  let elapsed = false;
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    if (c === ";") break;
    if (c === '"' || c === "[") {
      const end = code.indexOf(c === '"' ? '"' : "]", i + 1);
      if (end < 0) return null;
      const inside = code.slice(i + 1, end).toLowerCase();
      if (c === "[" && /^(?:h+|m+|s+)$/.test(inside)) {
        elapsed = true;
        tokens += inside;
      }
      i = end;
    } else if (c === "\\" || c === "_" || c === "*") {
      // An escaped dot or comma still opens the fraction of a second.
      if (c === "\\" && /[.,]/.test(code[i + 1] ?? "")) tokens += code[i + 1];
      i++;
    } else tokens += c.toLowerCase();
  }
  const clock = /am\/pm|a\/p/.test(tokens);
  tokens = tokens.replace(/general|am\/pm|a\/p/g, "").replace(/(s)[.,]0+/g, "$1");
  const day = /[yd]/.test(tokens);
  const time = clock || elapsed || /[hs]/.test(tokens);
  if (!day && !time && !tokens.includes("m")) return null;
  if (/[0#?]/.test(tokens)) return null;
  if (day || !time) return "date";
  return elapsed ? "elapsed" : "time";
}

const idOf = (value: string | undefined): number =>
  value === undefined ? 0 : /^\d{1,9}$/.test(value) ? Number(value) : refuse();

/** The styles of `cellXfs`, by the index a cell names. */
export function readStyles(bytes: Uint8Array): CellStyle[] {
  const xml = new XmlReader(bytes);
  const custom = new Map<number, string>();
  /** Ids the file gives two codes: which one the screen shows cannot be told. */
  const doubled = new Set<number>();
  const ids: number[] = [];
  const parents: string[] = [];
  /** How many open elements are `numFmts`: looking through all the open ones would cost their depth each time. */
  let formats = 0;
  for (let event = xml.next(); event !== null; event = xml.next()) {
    if (event === "open") {
      const parent = parents.at(-1);
      // Newer Excel wraps some formats in `mc:AlternateContent`.
      if (xml.name === "numFmt" && formats > 0) {
        const code = xml.get("formatCode") ?? "";
        const id = idOf(xml.get("numFmtId"));
        if (custom.has(id) && custom.get(id) !== code) doubled.add(id);
        custom.set(id, code);
        if (code.length > MAX_CODE || custom.size > MAX_FORMATS) refuse("too-large");
      } else if (xml.name === "xf" && parent === "cellXfs") {
        // Excel's own bound of cell styles.
        if (ids.push(idOf(xml.get("numFmtId"))) > 65_535) refuse("too-large");
      }
      if (xml.name === "numFmts") formats++;
      parents.push(xml.name);
    } else if (event === "close" && parents.pop() === "numFmts") formats--;
  }
  const known = new Map<number, CellStyle>();
  return ids.map((id) => {
    let style = known.get(id);
    if (!style) {
      const code = custom.get(id) ?? BUILTIN[id] ?? null;
      // A date stays a date: only the code, which gives the signs, is not known.
      const shows = code === null ? null : showsOf(code);
      known.set(id, (style = { code: doubled.has(id) ? null : code, shows }));
    }
    return style;
  });
}
