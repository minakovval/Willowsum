/** Comparisons shared by the corpus measures (ENG-12): amounts as exact decimals, never floats; texts normalised. */
import { Decimal } from "@willowsum/domain-kernel";

export const same = (a: string | null | undefined, b: string | null): boolean => {
  if (a === null || a === undefined || b === null) return false;
  try {
    return new Decimal(a).equals(new Decimal(b));
  } catch {
    return false;
  }
};

export const negated = (a: string | null | undefined, b: string | null): boolean =>
  a !== null && a !== undefined && same(a.startsWith("-") ? a.slice(1) : `-${a}`, b) && !same(a, b);

export const unsigned = (v: string): string => (v.startsWith("-") ? v.slice(1) : v);

/** Quotes and dashes a legacy code page lacks are written as their ASCII look-alikes (corpus/encode.ts). */
export const squash = (t: string): string =>
  t
    .normalize("NFKC")
    .replace(/[«»“”„]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/№/g, "N")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
