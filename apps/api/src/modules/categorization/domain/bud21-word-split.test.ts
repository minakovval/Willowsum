import { describe, expect, it } from "vitest";
import {
  deriveSuggestions,
  wordSplit,
  descriptionWords,
  type DerivationRow,
  type WordRow,
  type WordSplit,
} from "./history-derivation.ts";

/**
 * BUD-21@PoC FR 12 / AC31 (follow-up of #761): the word search of the refinement is near-linear. Synthetic rows only.
 */
const byCodePoints = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The count of the most frequent category — all `purity` takes of a group. */
function topCount(rows: readonly WordRow[]): number {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.categoryId, (counts.get(r.categoryId) ?? 0) + 1);
  return Math.max(0, ...counts.values());
}

/** The previous implementation (words × rows), kept as the reference the new one must equal. */
function referenceWordSplit<T extends WordRow>(rows: readonly T[]): WordSplit<T> | null {
  const words = new Set<string>();
  for (const r of rows) if (r.text !== null) for (const w of descriptionWords(r.text)) words.add(w);
  let best: WordSplit<T> | null = null;
  for (const word of [...words].sort(byCodePoints)) {
    const holds = rows.filter((r) => r.text?.includes(word) === true);
    if (holds.length === rows.length) continue;
    const p = topCount(holds) + topCount(rows.filter((r) => r.text?.includes(word) !== true));
    if (!best || p > best.purity) {
      best = {
        purity: p,
        groups: [{ condition: { field: "description", operator: "contains", value: word }, rows: holds }],
      };
    }
  }
  return best;
}

/** A small deterministic generator (no Math.random: the failing seed must repeat). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const PIECES = [
  "кав",
  "кава",
  "кавун",
  "оси",
  "осбб",
  "shell",
  "shelf",
  "а-б-в",
  "'тест'",
  "ab",
  "x",
  "12",
  "a1b",
  "ïж",
  "лікар-ня",
];

function randomRows(seed: number): (WordRow & { id: number })[] {
  const rnd = lcg(seed);
  const pick = <V>(list: readonly V[]): V => list[Math.floor(rnd() * list.length)]!;
  const categories = ["c1", "c2", "c3", "c4"].slice(0, 1 + Math.floor(rnd() * 4));
  return Array.from({ length: 1 + Math.floor(rnd() * 40) }, (_, id) => {
    const parts = Array.from(
      { length: Math.floor(rnd() * 5) },
      () => pick(PIECES) + (rnd() < 0.3 ? pick(PIECES) : ""),
    );
    const text = rnd() < 0.1 ? null : parts.join(pick([" ", "  ", ", ", " / ", "-"])).toLowerCase();
    return { id, text, categoryId: pick(categories) };
  });
}

describe("BUD-21@PoC FR 12: the word search equals the scan over every word", () => {
  it("BUD-21@PoC FR 12: on 300 random synthetic inputs the indexed search returns the same word, purity and rows as the scan", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rows = randomRows(seed);
      const got = wordSplit(rows);
      const want = referenceWordSplit(rows);
      expect(got, `seed ${seed}`).toEqual(want);
      // The same rows, not copies: the evidence keeps the row order.
      if (got && want)
        expect(got.groups[0]!.rows.map((r) => r.id)).toEqual(want.groups[0]!.rows.map((r) => r.id));
    }
  });
});

describe("BUD-21@PoC FR 10: the word search scales", () => {
  // A bound of 15 s: the indexed search needs well under 2 s on a CI runner for this input, while the scan needed
  // about 108 s, so a regression to the scan fails by an order of magnitude and a slow runner does not.
  it("BUD-21@PoC AC31: one merchant of 20 000 rows with about 60 000 unique words is derived in under 15 seconds", () => {
    const rows: DerivationRow[] = Array.from({ length: 20_000 }, (_, i) => ({
      row: i + 1,
      date: new Date(Date.UTC(2025, 0, 1) + (i % 700) * 86_400_000).toISOString().slice(0, 10),
      amount: "-100.00",
      currency: "UAH",
      merchant: "Mixed",
      description: [0, 1, 2].map((k) => `слово${letters(i * 3 + k)}`).join(" "),
      accountId: null,
      categoryId:
        i % 2 === 0 ? "00000000-0000-4000-8000-000000000001" : "00000000-0000-4000-8000-000000000002",
      tags: [],
    }));
    const started = performance.now();
    const out = deriveSuggestions(rows);
    const ms = performance.now() - started;
    expect(ms).toBeLessThan(15_000);
    expect(out.length).toBeGreaterThan(0);
    // The refinement ran: a merchant at 50/50 is not confident alone, so the word search picked a word.
    expect(out.some((s) => s.conditions.some((c) => c.field === "description"))).toBe(true);
  }, 60_000);
});

/** A letters-only unique token for n (digits are not words). */
function letters(n: number): string {
  let out = "";
  let v = n;
  do {
    out += String.fromCharCode(0x430 + (v % 26));
    v = Math.floor(v / 26);
  } while (v > 0);
  return out;
}
