/**
 * Text to bytes in the legacy encodings banks still export (Shift_JIS, GBK, Big5, EUC-KR, Windows-125x, TIS-620 …).
 * Node's `TextDecoder` (full ICU) reads them all but nothing encodes them, so the encoder is the decoder turned round:
 * every one- and two-byte sequence is decoded once and the first sequence for each character is kept. No dependency.
 */
const UTF = new Set(["utf-8", "utf-8-bom", "utf-16le", "utf-16be"]);
const DOUBLE_BYTE = new Set(["shift_jis", "gbk", "gb18030", "big5", "euc-kr"]);
const tables = new Map<string, Map<string, number[]>>();

function tableOf(encoding: string): Map<string, number[]> {
  const known = tables.get(encoding);
  if (known) return known;
  const decoder = new TextDecoder(encoding, { fatal: true });
  const table = new Map<string, number[]>();
  const keep = (bytes: number[]): void => {
    let text: string;
    try {
      text = decoder.decode(new Uint8Array(bytes));
    } catch {
      return;
    }
    if ([...text].length === 1 && text !== "\uFFFD" && !table.has(text)) table.set(text, bytes);
  };
  for (let b = 0; b < 0x80; b++) keep([b]);
  if (DOUBLE_BYTE.has(encoding)) {
    for (let lead = 0x81; lead <= 0xfe; lead++)
      for (let trail = 0x40; trail <= 0xfe; trail++) keep([lead, trail]);
    for (let b = 0xa1; b <= 0xdf; b++) keep([b]); // Shift_JIS half-width katakana
  } else for (let b = 0x80; b <= 0xff; b++) keep([b]);
  tables.set(encoding, table);
  return table;
}

/** What a bank's export writes when the legacy code page has no such character (typographic quotes and dashes). */
const FALLBACK: Record<string, string> = {
  "«": '"',
  "»": '"',
  "“": '"',
  "”": '"',
  "„": '"',
  "‘": "'",
  "’": "'",
  "–": "-",
  "—": "-",
  "№": "N",
  "\u00A0": " ",
};

/** The text as the encoding will hold it: characters it lacks become their fallback, so the answer matches the bytes. */
export function representable(text: string, encoding: string): string {
  if (UTF.has(encoding)) return text;
  const table = tableOf(encoding);
  return [...text].map((ch) => (table.has(ch) ? ch : (FALLBACK[ch] ?? ch))).join("");
}

export function encodeText(text: string, encoding: string): Uint8Array {
  if (UTF.has(encoding)) {
    if (encoding === "utf-8") return new TextEncoder().encode(text);
    if (encoding === "utf-8-bom") return new TextEncoder().encode(`\uFEFF${text}`);
    const units = `\uFEFF${text}`;
    const out = new Uint8Array(units.length * 2);
    for (let i = 0; i < units.length; i++) {
      const u = units.charCodeAt(i);
      const [hi, lo] = [u >> 8, u & 0xff];
      out[i * 2] = encoding === "utf-16le" ? lo : hi;
      out[i * 2 + 1] = encoding === "utf-16le" ? hi : lo;
    }
    return out;
  }
  const table = tableOf(encoding);
  const out: number[] = [];
  for (const ch of text) {
    const bytes = table.get(ch) ?? table.get(FALLBACK[ch] ?? "");
    if (!bytes) throw new Error(`${encoding} cannot hold U+${ch.codePointAt(0)!.toString(16).toUpperCase()}`);
    out.push(...bytes);
  }
  return new Uint8Array(out);
}
