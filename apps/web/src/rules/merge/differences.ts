import type { Condition, Rule } from "../api.ts";

/**
 * BUD-14@main-flows FR 4 (ux-guide 1.11): what the rules of a group share and what differs, for the screen only. Which
 * rules can be merged is the server's decision.
 */
export interface Part {
  text: string;
  differs: boolean;
}

const fold = (text: string) => text.trim().toLowerCase();

const valuesOf = (c: Condition): readonly string[] =>
  "values" in c && c.values ? c.values : [typeof c.value === "string" ? c.value : JSON.stringify(c.value)];

/** Two conditions that hold for the same transactions read the same: any case, values in any order. */
export const conditionId = (c: Condition): string =>
  JSON.stringify([c.field, c.operator, valuesOf(c).map(fold).sort()]);

/** The conditions every rule has, and per rule the values of the ones it does not share. */
export function splitConditions(rules: readonly Rule[]) {
  const shared = new Set(
    (rules[0]?.conditions ?? [])
      .map(conditionId)
      .filter((id) => rules.every((r) => r.conditions.some((c) => conditionId(c) === id))),
  );
  const own = (rule: Rule) =>
    rule.conditions
      .filter((c) => !shared.has(conditionId(c)))
      .flatMap(valuesOf)
      .join(", ");
  return { shared, own };
}

const bare = (word: string) => fold(word).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

/** How many words two texts share from one end. */
const run = (a: readonly string[], b: readonly string[]) => {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
};

/**
 * Each text cut into runs of words that differ and words that do not: those all the texts have, and the beginning or
 * the end shared with another text that reads differently. Texts made of the same words (another order or punctuation)
 * differ as a whole: something must be marked.
 */
export function markDiffering(texts: readonly string[]): Part[][] {
  const sets = texts.map((text) => new Set(text.split(/\s+/).map(bare)));
  const common = (word: string) => bare(word) === "" || sets.every((set) => set.has(bare(word)));
  const whole = texts.every((text) => text.split(/\s+/).every(common));
  const keys = texts.map((text) => text.trim().split(/\s+/).map(bare));
  return texts.map((text, t) => {
    const own = keys[t]!;
    const others = keys.filter((other) => other.join(" ") !== own.join(" "));
    const start = Math.max(0, ...others.map((other) => run(own, other)));
    const end = Math.max(0, ...others.map((other) => run(own.toReversed(), other.toReversed())));
    const parts: Part[] = [];
    const words = text.trim().split(/\s+/);
    const marked = (i: number) => whole || (i >= start && i < own.length - end && !common(words[i]!));
    for (const [i, word] of words.entries()) {
      const last = parts.at(-1);
      // A lone dash or sign between two marked words stays in the mark, so it does not cut it in two.
      const next = own.findIndex((key, j) => j > i && key !== "");
      const differs = bare(word) === "" ? Boolean(last?.differs) && next > i && marked(next) : marked(i);
      if (last && last.differs === differs) last.text += ` ${word}`;
      else {
        // The space between two runs belongs to neither mark.
        if (last) parts.push({ text: " ", differs: false });
        parts.push({ text: word, differs });
      }
    }
    return parts;
  });
}
