// ENG-05@engine FR 3: what a file shows of its currency where nothing proves it: which codes are offered first. An order
// only — nothing is proven, filled or selected by it. Linear in the mentions.
import type { Mention } from "./mention.ts";

/**
 * The currencies to offer first. `levels` go from the strongest evidence to the weakest; the first one that says anything
 * decides alone. One currency all its texts fit comes back; a sign several currencies share gives its group, `preferred`
 * of it first; texts that fit no one currency give nothing.
 */
export function offeredFirst(
  levels: readonly (readonly Mention[])[],
  preferred: readonly (string | null)[],
): readonly string[] {
  for (const level of levels) {
    let left: readonly string[] | null = null;
    for (const { codes, shared } of level) {
      // A sign the list does not know has no candidates: it says nothing.
      for (const candidates of [...codes.map((code) => [code]), ...shared]) {
        if (candidates.length === 0) continue;
        const fit: ReadonlySet<string> = new Set(candidates);
        left = left === null ? [...fit] : left.filter((code) => fit.has(code));
      }
    }
    if (left === null) continue;
    const fitting = left;
    return [...new Set([...preferred.filter((c): c is string => !!c && fitting.includes(c)), ...fitting])];
  }
  return [];
}
