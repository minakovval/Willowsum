/**
 * DS-03@PoC FR 13, DS-05@PoC FR 12: a name's length is counted as the servers count it — code points
 * (`[...name].length`: goals, `oneLine` of accounts), not UTF-16 units — so a name the field takes is never refused
 * on save, and no character is ever cut in half: the field keeps whole grapheme clusters (a flag, a family emoji).
 */
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function nameLength(text: string): number {
  return [...text].length;
}

/**
 * The text the field keeps when `next` comes in with at most `max` code points allowed: `next` itself when it fits;
 * `next` too when it is shorter than `previous` (deleting from a value that came in longer); `previous` when that
 * was already full (a character typed past the limit anywhere is not added and nothing else is cut); otherwise the
 * longest start of `next` made of whole grapheme clusters that fits (a long paste), never half a character.
 */
export function limitName(previous: string, next: string, max: number): string {
  const n = nameLength(next);
  if (n <= max) return next;
  const p = nameLength(previous);
  if (n < p) return next;
  if (p >= max) return previous;
  let kept = "";
  let length = 0;
  for (const { segment } of segmenter.segment(next)) {
    const l = nameLength(segment);
    if (length + l > max) break;
    kept += segment;
    length += l;
  }
  return kept;
}
