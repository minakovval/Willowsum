import { dictionaryText } from "./dictionary.ts";

/**
 * BUD-14@main-flows: the form in which a name of the directory of known shops and the text of a row are compared —
 * `dictionaryText` without apostrophes and punctuation, «+» as the word «plus» («Disney+» is not the Disney store) and
 * «H & M» as «h&m».
 */
export function shopKey(text: string): string {
  return dictionaryText(text)
    .replace(/'/gu, "")
    .replace(/\+/gu, " plus ")
    .replace(/[^\p{L}\p{N}&]+/gu, " ")
    .replace(/ ?& ?/gu, "&")
    .trim()
    .replace(/ {2,}/gu, " ");
}
