// A cell over the ceiling refuses the file, as the old reader does (ENG-02 FR 3). This look comes before the text is
// split: a split of such a cell (`""a` repeated over 100 MiB) takes gigabytes.
import { TABLE_LIMITS } from "../../table.ts";

/** Doubled quotes are halved in a cell's value: a run this long leaves more than the ceiling even then. */
const MAX_RUN = 2 * TABLE_LIMITS.maxCellChars + 2;

/**
 * Whether the text holds a run that every split leaves in one cell: longer than twice the ceiling, without a line break,
 * a delimiter or two spaces in a row.
 */
export function hasOverlongRun(text: string, delimiters: readonly string[]): boolean {
  const stated = /^sep=([^"])(?:\r|\n|$)/i.exec(text.slice(0, 8))?.[1];
  const ends = new Set(["\r", "\n", ...delimiters, ...(stated ? [stated] : [])].map((c) => c.charCodeAt(0)));
  let run = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (ends.has(code) || (code === 32 && text.charCodeAt(i - 1) === 32)) run = 0;
    else if (++run > MAX_RUN) return true;
  }
  return false;
}
