// The encodings of ENG-01 FR 2 and their single-byte code tables. Sources: the platform decoder (WHATWG «Encoding»)
// where it equals the code page; the rows written here are the output of Python's codecs
// (`python3 -B -c "print(bytes(range(128,256)).decode('cp437'))"`, the same for cp850, cp852, cp1125, mac_latin2), and
// the Latin-1 and Latin-5 rows follow ISO/IEC 8859-1 and 8859-9. tables.test.ts compares all 256 positions of every
// table with a checksum of the Python codec.
export const SINGLE_BYTE_ENCODINGS = [
  "windows-1250",
  "windows-1251",
  "windows-1252",
  "windows-1253",
  "windows-1254",
  "windows-1257",
  "iso-8859-1",
  "iso-8859-2",
  "iso-8859-5",
  "iso-8859-7",
  "iso-8859-9",
  "iso-8859-15",
  "koi8-u",
  "koi8-r",
  "cp437",
  "cp850",
  "cp852",
  "cp866",
  "cp1125",
  "mac-roman",
  "mac-centraleurope",
  "mac-cyrillic",
] as const;
export type SingleByteEncoding = (typeof SINGLE_BYTE_ENCODINGS)[number];

export const TEXT_ENCODINGS = ["utf-8", "utf-16le", "utf-16be", ...SINGLE_BYTE_ENCODINGS] as const;
export type TextEncoding = (typeof TEXT_ENCODINGS)[number];

const CP437 =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";
const CP850 =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0";
const CP852 =
  "ÇüéâäůćçłëŐőîŹÄĆÉĹĺôöĽľŚśÖÜŤťŁ×čáíóúĄąŽžĘę¬źČş«»░▒▓│┤ÁÂĚŞ╣║╗╝Żż┐└┴┬├─┼Ăă╚╔╩╦╠═╬¤đĐĎËďŇÍÎě┘┌█▄ŢŮ▀ÓßÔŃńňŠšŔÚŕŰýÝţ´\u00ad˝˛ˇ˘§÷¸°¨˙űŘř■\u00a0";
const MAC_CENTRAL_EUROPE =
  "ÄĀāÉĄÖÜáąČäčĆćéŹźĎíďĒēĖóėôöõúĚěü†°Ę£§•¶ß®©™ę¨≠ģĮįĪ≤≥īĶ∂∑łĻļĽľĹĺŅņŃ¬√ńŇ∆«»…\u00a0ňŐÕőŌ–—“”‘’÷◊ōŔŕŘ‹›řŖŗŠ‚„šŚśÁŤťÍŽžŪÓÔūŮÚůŰűŲųÝýķŻŁżĢˇ";
/** CP1125 (RST 2018-91) is CP866 with these letters at 0xF2–0xF9. */
const CP1125_F2 = "ҐґЄєІіЇї";

/** The platform decoder that holds the code page's upper half. */
const PLATFORM: Partial<Record<SingleByteEncoding, string>> = {
  "windows-1250": "windows-1250",
  "windows-1251": "windows-1251",
  "windows-1252": "windows-1252",
  "windows-1253": "windows-1253",
  "windows-1254": "windows-1254",
  "windows-1257": "windows-1257",
  "iso-8859-2": "iso-8859-2",
  "iso-8859-5": "iso-8859-5",
  "iso-8859-7": "iso-8859-7",
  "iso-8859-15": "iso-8859-15",
  "koi8-u": "koi8-u",
  "koi8-r": "koi8-r",
  cp866: "ibm866",
  cp1125: "ibm866",
  "mac-roman": "macintosh",
  "mac-cyrillic": "x-mac-cyrillic",
};

const HIGH: Partial<Record<SingleByteEncoding, string>> = {
  cp437: CP437,
  cp850: CP850,
  cp852: CP852,
  "mac-centraleurope": MAC_CENTRAL_EUROPE,
};

/** ISO-8859-9 differs from ISO-8859-1 in six letters. */
const LATIN5: Readonly<Record<number, string>> = {
  0xd0: "Ğ",
  0xdd: "İ",
  0xde: "Ş",
  0xf0: "ğ",
  0xfd: "ı",
  0xfe: "ş",
};

/** Undefined bytes, C1 controls, private use and replacement marks: a byte with no text. */
const noText = (code: number): boolean =>
  (code >= 0x80 && code <= 0x9f) || (code >= 0xe000 && code <= 0xf8ff) || code === 0xfffd;

const built = new Map<SingleByteEncoding, Int32Array>();

/** The 256 code points of an encoding; -1 where the byte has no text. The lower half is ASCII. */
export function codeTable(encoding: SingleByteEncoding): Int32Array {
  let table = built.get(encoding);
  if (table) return table;
  const high = Uint8Array.from({ length: 128 }, (_, i) => 128 + i);
  const platform = PLATFORM[encoding];
  const chars = Array.from(
    HIGH[encoding] ?? (platform ? new TextDecoder(platform).decode(high) : String.fromCharCode(...high)),
  );
  if (encoding === "cp1125") chars.splice(0xf2 - 128, CP1125_F2.length, ...CP1125_F2);
  if (encoding === "iso-8859-9") for (const [b, c] of Object.entries(LATIN5)) chars[Number(b) - 128] = c;
  // The platform follows KOI8-RU at two bytes where RFC 2319 (KOI8-U) has box drawing.
  if (encoding === "koi8-u") {
    chars[0xae - 128] = "╝";
    chars[0xbe - 128] = "╬";
  }
  // The platform maps the undefined 0xAA of Windows-1253 to «ª».
  if (encoding === "windows-1253") chars[0xaa - 128] = "\ufffd";
  table = Int32Array.from({ length: 256 }, (_, b) => {
    const code = b < 128 ? b : chars[b - 128]!.codePointAt(0)!;
    return noText(code) ? -1 : code;
  });
  built.set(encoding, table);
  return table;
}

/** The text of the bytes in a single-byte encoding; a byte with no text becomes U+FFFD. */
export function decodeSingleByte(bytes: Uint8Array, encoding: SingleByteEncoding): string {
  const table = codeTable(encoding);
  const units = new Uint16Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) units[i] = table[bytes[i]!]! < 0 ? 0xfffd : table[bytes[i]!]!;
  return new TextDecoder("utf-16le", { ignoreBOM: true }).decode(units);
}
