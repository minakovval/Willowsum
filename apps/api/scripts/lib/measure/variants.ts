/**
 * Variants of a corpus file (ENG-12@engine FR 5), all deterministic: transformations that keep the content (column
 * order, encoding, delimiter) and damaged copies. Text is rewritten only when it encodes back to the very same bytes.
 */
import { encodeText } from "../corpus/encode.ts";
import { REPRODUCTIONS } from "../corpus/repro.ts";

export type Transformation = "column-order" | "encoding" | "delimiter";
export type Damage = "cut-row" | "removed-row" | "amount-digit" | "doubled-row" | "cut-spreadsheet";

export interface Variant<K> {
  readonly kind: K;
  readonly bytes: Uint8Array;
}

export interface VariantSource {
  readonly file: string;
  readonly encoding?: string;
  readonly rows: readonly { readonly amount: string | null }[];
}

interface Record_ {
  /** The fields as written, quotes and all. */
  readonly fields: readonly string[];
  readonly eol: string;
}

const DELIMITERS = [",", ";", "\t", "|"] as const;
const DELIMITED = /\.(csv|tsv|txt)$/i;

function decode(bytes: Uint8Array, declared = "utf-8"): { text: string; encoding: string } | null {
  for (const encoding of declared === "utf-8" ? [declared, "utf-8-bom"] : [declared]) {
    try {
      const label = encoding === "utf-8-bom" ? "utf-8" : encoding;
      const text = new TextDecoder(label, { fatal: true }).decode(bytes);
      if (Buffer.from(encodeText(text, encoding)).equals(Buffer.from(bytes))) return { text, encoding };
    } catch {
      // Not this encoding.
    }
  }
  return null;
}

/** The records of a delimited text: a quote opens a field only at its start. */
function records(text: string, delimiter: string): Record_[] {
  const out: Record_[] = [];
  let fields: string[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') quoted = false;
    } else if (c === '"' && (i === start || text[i - 1] === '"')) quoted = true;
    else if (c === delimiter) {
      fields.push(text.slice(start, i));
      start = i + 1;
    } else if (c === "\n" || c === "\r") {
      const eol = c === "\r" && text[i + 1] === "\n" ? "\r\n" : c;
      out.push({ fields: [...fields, text.slice(start, i)], eol });
      fields = [];
      i += eol.length - 1;
      start = i + 1;
    }
  }
  if (start < text.length || fields.length > 0) out.push({ fields: [...fields, text.slice(start)], eol: "" });
  return out;
}

const join = (list: readonly Record_[], delimiter: string): string =>
  list.map((r) => r.fields.join(delimiter) + r.eol).join("");

interface Table {
  readonly delimiter: string;
  readonly all: readonly Record_[];
  /** The field count of the table's rows. */
  readonly width: number;
}

/** The delimiter that splits the most rows alike into the most fields; null — the text is no table. */
function tableOf(text: string): Table | null {
  let best: (Table & { score: number }) | null = null;
  for (const delimiter of DELIMITERS) {
    const all = records(text, delimiter);
    const counts = new Map<number, number>();
    for (const r of all) counts.set(r.fields.length, (counts.get(r.fields.length) ?? 0) + 1);
    for (const [width, n] of counts) {
      const score = n * (width - 1);
      if (width > 1 && n > 1 && score > (best?.score ?? 0)) best = { delimiter, all, width, score };
    }
  }
  return best;
}

export function transformations(source: VariantSource, bytes: Uint8Array): Variant<Transformation>[] {
  const repro = REPRODUCTIONS.find((r) => `${r.id}.${r.extension}` === source.file);
  if (repro?.reordered && Buffer.from(repro.bytes).equals(Buffer.from(bytes)))
    return [{ kind: "column-order", bytes: repro.reordered }];
  const read = /\.xlsx$/i.test(source.file) ? null : decode(bytes, source.encoding);
  if (!read) return [];
  const { text, encoding } = read;
  const out: Variant<Transformation>[] = [];
  const table = DELIMITED.test(source.file) ? tableOf(text) : null;
  if (table) {
    const turned = table.all.map((r) =>
      r.fields.length === table.width ? { ...r, fields: [...r.fields.slice(1), r.fields[0]!] } : r,
    );
    out.push({ kind: "column-order", bytes: encodeText(join(turned, table.delimiter), encoding) });
    const other = table.delimiter === ";" ? "," : ";";
    const requoted = table.all.map((r) => ({
      ...r,
      fields: r.fields.map((f) =>
        !f.startsWith('"') && f.includes(other) ? `"${f.replace(/"/g, '""')}"` : f,
      ),
    }));
    out.push({ kind: "delimiter", bytes: encodeText(join(requoted, other), encoding) });
  }
  // A file that names its own character set would contradict itself in another one.
  if (encoding.startsWith("utf-8") || !/encoding=|CHARSET:/i.test(text))
    out.push({ kind: "encoding", bytes: encodeText(text, encoding === "utf-8" ? "utf-8-bom" : "utf-8") });
  return out;
}

const ZEROS = [0x30, 0x660, 0x6f0, 0x966, 0x9e6, 0xe50, 0xff10];
const zeroOf = (code: number): number | undefined => ZEROS.find((z) => code >= z && code <= z + 9);

/** The digits of a number as printed or as the truth writes it, without the zeros that only pad it. */
const digits = (text: string): string =>
  [...text]
    .flatMap((c) => {
      const code = c.codePointAt(0)!;
      const zero = zeroOf(code);
      return zero === undefined ? [] : [String(code - zero)];
    })
    .join("")
    .replace(/^0+|0+$/g, "");

/** The first digit of the text made another one, in the same script. */
const otherDigit = (text: string): string =>
  text.replace(/\p{Nd}/u, (c) => {
    const code = c.codePointAt(0)!;
    const zero = zeroOf(code)!;
    return String.fromCodePoint(zero + (((code - zero) % 9) + 1));
  });

export function damaged(source: VariantSource, bytes: Uint8Array): Variant<Damage>[] {
  if (/\.xlsx$/i.test(source.file))
    return [{ kind: "cut-spreadsheet", bytes: bytes.slice(0, Math.floor(bytes.length / 2)) }];
  const read = decode(bytes, source.encoding);
  if (!read) return [];
  const { text, encoding } = read;
  const table = DELIMITED.test(source.file) ? tableOf(text) : null;
  const variant = (kind: Damage, damagedText: string): Variant<Damage> => ({
    kind,
    bytes: encodeText(damagedText, encoding),
  });
  const cut = (before: string, row: string): Variant<Damage> =>
    variant("cut-row", before + row.slice(0, Math.floor(row.length / 2)));
  const amounts = new Set(source.rows.flatMap((r) => (r.amount === null ? [] : [digits(r.amount)])));
  amounts.delete("");
  // The operation rows: those of the table holding an amount of the truth.
  const found = (table?.all ?? []).flatMap((r, index) => {
    if (r.fields.length !== table!.width) return [];
    const field = r.fields.findIndex((f) => amounts.has(digits(f)));
    return field < 0 ? [] : [{ index, field }];
  });
  let out: Variant<Damage>[];
  if (found.length === 0) {
    const lines = text.split(/(?<=\n)/);
    const middle = Math.floor(lines.length / 2);
    out = [cut(lines.slice(0, middle).join(""), lines[middle] ?? "")];
  } else {
    const { index, field } = found[Math.floor(found.length / 2)]!;
    const { delimiter, all } = table!;
    const row = all[index]!;
    const replaced = (...by: Record_[]): string =>
      join([...all.slice(0, index), ...by, ...all.slice(index + 1)], delimiter);
    const fields = row.fields.map((f, i) => (i === field ? otherDigit(f) : f));
    out = [
      cut(join(all.slice(0, index), delimiter), row.fields.join(delimiter)),
      variant("removed-row", replaced()),
      variant("amount-digit", replaced({ ...row, fields })),
      variant("doubled-row", replaced({ ...row, eol: row.eol || "\n" }, row)),
    ];
  }
  // A damage that left the content as it was is none.
  return out.filter((v) => !Buffer.from(v.bytes).equals(Buffer.from(bytes)));
}
