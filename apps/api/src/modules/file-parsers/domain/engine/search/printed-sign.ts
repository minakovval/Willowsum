// On an account with the person's own money, of two variants that differ only by the direction the one that keeps the
// sign of the printed balances comes first (ENG-03 FR 5: an order only). Nothing is added, dropped or chosen. Only
// where the marks are words nobody reads: marks the file's words or signs give order the variants themselves (FR 5).
import type { Shown, Variant } from "./variants.ts";

/** The answers without the direction of the table: equal for variants of the same columns. */
const besidesDirection = ({ answers }: Variant): string =>
  JSON.stringify({ ...answers, direction: answers.direction?.filter(({ field }) => field !== "table") });

/**
 * Whether `a` shows as printed the balances `b` turns below zero. The search only ever turns a balance printed without
 * a minus (`search.ts`, `asMarked`), so of a pair that are each other's negation the one not below zero is the print.
 */
function keepsPrintedSign(a: Variant, b: Variant): boolean {
  let differs = false;
  const rest = a.reads.every((read, i) => {
    const own = read?.balance;
    const theirs = b.reads[i]?.balance;
    if (!own || !theirs || own.equals(theirs)) return true;
    differs = true;
    return !own.isNegative() && own.negated().equals(theirs);
  });
  return differs && rest;
}

/** Stable: such a variant moves before the one that turns its balances, and nothing else moves. */
function printedFirst(variants: readonly Variant[]): Variant[] {
  const shown: Variant[] = [];
  for (const variant of variants) {
    const key = besidesDirection(variant);
    const at = !variant.unreadMarks
      ? -1
      : shown.findIndex((other) => besidesDirection(other) === key && keepsPrintedSign(variant, other));
    shown.splice(at < 0 ? shown.length : at, 0, variant);
  }
  return shown;
}

export function printedSignFirst(shown: Shown): Shown {
  if (shown.kind === "rows") return { ...shown, variants: printedFirst(shown.variants) };
  if (shown.kind !== "fields") return shown;
  return {
    ...shown,
    fields: shown.fields.map((own) => ({ ...own, variants: printedFirst(own.variants) })),
  };
}
