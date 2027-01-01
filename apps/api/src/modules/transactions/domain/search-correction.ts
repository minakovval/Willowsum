/**
 * FIN-03@PoC FR 43: the corrected query of a search that found nothing. Pure: the words come from the texts the caller
 * passes (only what the list may show), nothing is read or logged here.
 *
 * Word by word: a word that is (a part of) a known word stays; else the known word with the fewest mistakes — 1 from
 * 4 letters, 2 from 8 (Damerau-Levenshtein, a swapped pair is one; the thresholds of DAT-02) — then the most frequent,
 * then the alphabet. Case and Latin diacritics do not count; Ukrainian and Latin spellings are compared by
 * transliteration; the whole query is also read in the other keyboard layout (en↔uk).
 */

/** The most distinct words kept (the most frequent ones). */
export const MAX_WORDS = 50_000;
/** A query of more words is not corrected (the search field takes 200 characters). */
const MAX_QUERY_WORDS = 8;
/** A longer word is neither offered nor corrected: the distance costs the product of the lengths. */
export const MAX_WORD_LENGTH = 40;
/** The most distinct spellings collected before the most frequent are kept (the texts come most frequent first). */
const MAX_SPELLINGS = 4 * MAX_WORDS;

export interface SearchText {
  readonly text: string;
  /** How many records have this text. */
  readonly count: number;
}

interface Known {
  /** The most frequent spelling. */
  readonly surface: string;
  readonly count: number;
  /** Latin spelling, for the comparison across scripts. */
  readonly latin: string;
  /** The same with the word-initial form (є, ї, й, ю, я); equal to `latin` for other words. */
  readonly latinInitial: string;
  readonly cyrillic: boolean;
}

/** Folded word → what it is. */
export type Vocabulary = ReadonlyMap<string, Known>;

const WORD = /[\p{L}\p{N}\p{M}]+(?:['’ʼ][\p{L}\p{M}]+)*/gu;

/** Lower case, one apostrophe, no diacritics on Latin letters (й and ї stay letters of their own). */
function fold(word: string): string {
  return word
    .toLowerCase()
    .normalize("NFD")
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .normalize("NFC")
    .replace(/[’ʼ]/g, "'")
    .replace(/ł/g, "l")
    .replace(/ø/g, "o")
    .replace(/đ/g, "d");
}

// The national transliteration (CMU № 55, 2010); the Russian letters for old records.
const LATIN: Readonly<Record<string, string>> = {
  а: "a", б: "b", в: "v", г: "h", ґ: "g", д: "d", е: "e", є: "ie", ж: "zh", з: "z", и: "y", і: "i", ї: "i", й: "i",
  к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch",
  ш: "sh", щ: "shch", ь: "", ю: "iu", я: "ia", ы: "y", э: "e", ё: "e", ъ: "", "'": "",
}; // prettier-ignore

/** The same letters at the start of a word: «Йогурт» is «Yohurt», though people write «Iohurt» too. */
const LATIN_INITIAL: Readonly<Record<string, string>> = { є: "ye", ї: "yi", й: "y", ю: "yu", я: "ya" };

const latinOf = (folded: string): string => [...folded].map((c) => LATIN[c] ?? c).join("");
/** The spelling with the word-initial form; the same as `latinOf` when the first letter has none. */
const latinInitialOf = (folded: string): string => {
  const first = LATIN_INITIAL[folded[0] ?? ""];
  return first === undefined ? latinOf(folded) : first + latinOf(folded.slice(1));
};
const isCyrillic = (text: string): boolean => /\p{Script=Cyrillic}/u.test(text);

const EN_KEYS = "`qwertyuiop[]asdfghjkl;'zxcvbnm,.";
const UK_KEYS = "'йцукенгшщзхїфівапролджєячсмитьбю";
const layout = (from: string, to: string) => (text: string): string =>
  [...text.toLowerCase()].map((c) => (from.includes(c) ? to[from.indexOf(c)]! : c)).join(""); // prettier-ignore
const toUkLayout = layout(EN_KEYS, UK_KEYS);
const toEnLayout = layout(UK_KEYS, EN_KEYS);

export function vocabularyOf(texts: readonly SearchText[]): Vocabulary {
  const seen = new Map<string, number>();
  for (const { text, count } of texts) {
    if (seen.size >= MAX_SPELLINGS) break;
    for (const word of new Set(text.match(WORD) ?? []))
      if (word.length <= MAX_WORD_LENGTH) seen.set(word, (seen.get(word) ?? 0) + count);
  }
  // Each distinct spelling is folded once.
  const spellings = new Map<string, Map<string, number>>();
  for (const [word, count] of seen) {
    const key = fold(word);
    spellings.set(key, (spellings.get(key) ?? new Map<string, number>()).set(word, count));
  }
  const known = [...spellings].map(([key, forms]) => {
    const sorted = [...forms].sort((a, b) => b[1] - a[1] || order(a[0], b[0]));
    const count = sorted.reduce((n, [, c]) => n + c, 0);
    const latin = { latin: latinOf(key), latinInitial: latinInitialOf(key) };
    return [key, { surface: sorted[0]![0], count, ...latin, cyrillic: isCyrillic(key) }] as const;
  });
  known.sort((a, b) => b[1].count - a[1].count || order(a[0], b[0]));
  return new Map(known.slice(0, MAX_WORDS));
}

/** Code-point order: the same on every machine. */
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const allowed = (word: string): number => {
  if (/\p{N}/u.test(word)) return 0;
  const length = [...word].length;
  return length >= 8 ? 2 : length >= 4 ? 1 : 0;
};

/** The rows of `distance`, reused: it runs for every known word. */
const ROWS = [0, 1, 2].map(() => new Uint8Array(256));

/** Damerau-Levenshtein (a swapped pair is one mistake); more than `max` is `max + 1`. */
function distance(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  // What both begin and end with costs nothing.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let n = a.length - start;
  let m = b.length - start;
  while (n > 0 && m > 0 && a[start + n - 1] === b[start + m - 1]) {
    n--;
    m--;
  }
  const over = max + 1;
  if (m >= ROWS[0]!.length) return over;
  let [before, previous, row] = ROWS as [Uint8Array, Uint8Array, Uint8Array];
  for (let j = 0; j <= m; j++) previous[j] = Math.min(j, over);
  for (let i = 1; i <= n; i++) {
    // Cells further than `max` from the diagonal are over it: only the band is counted.
    const from = Math.max(1, i - max);
    const to = Math.min(m, i + max);
    row[from - 1] = from === 1 ? Math.min(i, over) : over;
    let least = row[from - 1]!;
    const x = a[start + i - 1];
    for (let j = from; j <= to; j++) {
      const y = b[start + j - 1];
      let d = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (x === y ? 0 : 1), over);
      if (i > 1 && j > 1 && x === b[start + j - 2] && a[start + i - 2] === y)
        d = Math.min(d, before[j - 2]! + 1);
      row[j] = d;
      if (d < least) least = d;
    }
    if (to < m) row[to + 1] = over;
    if (least > max) return over;
    [before, previous, row] = [previous, row, before];
  }
  return Math.min(previous[m]!, over);
}

interface Match {
  readonly word: string;
  readonly mistakes: number;
  readonly count: number;
}

function matchWord(typed: string, vocabulary: Vocabulary): Match | null {
  const word = fold(typed);
  const exact = vocabulary.get(word);
  if (exact) return { word: exact.surface, mistakes: 0, count: exact.count };
  // A part of a known word: the search finds it as typed — unless the spelling differs by diacritics.
  let part: Known | undefined;
  for (const [key, known] of vocabulary) {
    if (!key.includes(word)) continue;
    if (known.surface.toLowerCase().includes(typed.toLowerCase()))
      return { word: typed, mistakes: 0, count: known.count };
    part ??= known;
  }
  if (part) return { word: part.surface, mistakes: 0, count: part.count };
  if (word.length > MAX_WORD_LENGTH) return null;
  const max = allowed(word);
  const latin = latinOf(word);
  const latinInitial = latinInitialOf(word);
  const cyrillic = isCyrillic(word);
  let best: (Match & { readonly key: string }) | null = null;
  for (const [key, known] of vocabulary) {
    let mistakes = distance(word, key, max);
    if (known.cyrillic !== cyrillic && latin !== "") {
      mistakes = Math.min(mistakes, distance(latin, known.latin, max));
      if (latinInitial !== latin || known.latinInitial !== known.latin)
        mistakes = Math.min(mistakes, distance(latinInitial, known.latinInitial, max));
    }
    if (mistakes > max) continue;
    if (
      !best ||
      mistakes < best.mistakes ||
      (mistakes === best.mistakes &&
        (known.count > best.count || (known.count === best.count && order(key, best.key) < 0)))
    )
      best = { word: known.surface, mistakes, count: known.count, key };
  }
  return best;
}

/**
 * The corrected queries to try, the best first (fewest mistakes, then the most frequent words, then the alphabet):
 * one of the typed text and one of each other keyboard layout, each only when every word of it is found. What stands
 * between the words stays as typed.
 */
export function correctedSearches(term: string, vocabulary: Vocabulary): string[] {
  if (vocabulary.size === 0) return [];
  const readings = [term];
  if (/\p{Script=Latin}/u.test(term)) readings.push(toUkLayout(term));
  if (isCyrillic(term)) readings.push(toEnLayout(term));
  const found: { text: string; mistakes: number; count: number }[] = [];
  for (const reading of readings) {
    const words = reading.match(WORD) ?? [];
    if (words.length === 0 || words.length > MAX_QUERY_WORDS) continue;
    const matches = words.map((w) => matchWord(w, vocabulary));
    if (!matches.every((m): m is Match => m !== null)) continue;
    let next = 0;
    const text = reading.replace(WORD, () => matches[next++]!.word);
    if (text.toLowerCase() === term.toLowerCase()) continue;
    found.push({
      text,
      mistakes: matches.reduce((n, m) => n + m.mistakes, 0),
      count: Math.min(...matches.map((m) => m.count)),
    });
  }
  found.sort((a, b) => a.mistakes - b.mistakes || b.count - a.count || order(a.text, b.text));
  return [...new Set(found.map((f) => f.text))];
}
