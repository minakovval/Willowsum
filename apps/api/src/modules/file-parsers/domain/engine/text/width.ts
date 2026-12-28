// A file aligned by spaces for a screen where CJK characters are twice as wide as Latin ones (ENG-02 FR 1). Its columns
// stand at other places when every character counts as one, so a figure may fall under the next column.

const WIDE =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1f64f}\u{1f900}-\u{1f9ff}\u{20000}-\u{3fffd}]/gu;

/** An invisible character that no reading of a cell keeps: it stands for the second place of a wide one. */
const FILLER = "\u2064";

/** The text with every wide character two places long, or null where it has none or no run of spaces. */
export function widened(text: string): string | null {
  if (!/ {2}|\u3000/.test(text) || text.search(WIDE) < 0) return null;
  // A character above U+FFFF is two code units already.
  return text.replaceAll("\u3000", "  ").replace(WIDE, (char) => (char.length > 1 ? char : char + FILLER));
}

const FILLED = new RegExp(`(${WIDE.source})${FILLER}`, "gu");

/** Takes back only what `widened` added: the same character printed between two digits still hides a break in them. */
export const narrowed = (cell: string): string =>
  cell.replace(FILLED, (pair, char: string) => (char.length > 1 ? pair : char));
