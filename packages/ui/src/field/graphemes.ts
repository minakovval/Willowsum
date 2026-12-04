/**
 * DS-03@PoC FR 13, DS-05@PoC FR 12: a name's length is what a person sees as characters (grapheme clusters), not
 * UTF-16 units — a flag, a family emoji or «й» written with a combining mark is one character.
 */
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (s) => s.segment);
}

export function graphemeCount(text: string): number {
  return graphemes(text).length;
}

/**
 * The text the field keeps when `next` comes in with at most `max` characters allowed: `next` itself when it fits;
 * `next` too when it is shorter than `previous` (deleting from a value that came in longer); `previous` when that
 * was already full (a 41st character typed anywhere is not added and nothing else is cut); otherwise the first
 * `max` characters of `next` (a long paste), never half a character.
 */
export function limitGraphemes(previous: string, next: string, max: number): string {
  const n = graphemeCount(next);
  if (n <= max) return next;
  const p = graphemeCount(previous);
  if (n < p) return next;
  if (p >= max) return previous;
  return graphemes(next).slice(0, max).join("");
}
