/**
 * JSON as the repository's Prettier writes it (printWidth 110): objects expanded, an array of plain values on one line
 * when it fits. The corpus files then pass `prettier --check` without a Prettier run in the scripts.
 */
const WIDTH = 110;
const WIDE =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u;
const MARK = /\p{M}/u;
/** Columns a string takes, as Prettier counts them: East Asian wide characters 2, combining marks 0. */
const width = (s: string): number =>
  [...s].reduce((n, c) => n + (MARK.test(c) ? 0 : WIDE.test(c) ? 2 : 1), 0);

function value(v: unknown, indent: string, used: number): string {
  if (Array.isArray(v)) {
    if (v.length === 0) return "[]";
    if (v.every((x) => x === null || typeof x !== "object")) {
      const one = `[${v.map((x) => JSON.stringify(x)).join(", ")}]`;
      if (used + width(one) + 1 <= WIDTH) return one;
    }
    const inner = `${indent}  `;
    return `[\n${v.map((x) => inner + value(x, inner, inner.length)).join(",\n")}\n${indent}]`;
  }
  if (v !== null && typeof v === "object") {
    const entries = Object.entries(v).filter(([, x]) => x !== undefined);
    if (entries.length === 0) return "{}";
    const inner = `${indent}  `;
    const body = entries.map(([k, x]) => {
      const key = `${inner}${JSON.stringify(k)}: `;
      return key + value(x, inner, width(key));
    });
    return `{\n${body.join(",\n")}\n${indent}}`;
  }
  return JSON.stringify(v);
}

export const prettyJson = (v: unknown): string => `${value(v, "", 0)}\n`;
