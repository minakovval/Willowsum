// The state of a row (ENG-07 FR 10): taken from a state column alone. A known word only orders the variants; only
// «booked» is taken without a question. Values are file content: they never go into an error or a log.
import type { Decimal } from "@willowsum/domain-kernel";

import type { DirectionCell } from "../direction/decide.ts";
import { DICTIONARIES, normalizeHeader } from "../words/roles.ts";
import type { Dictionary, OperationState } from "../words/types.ts";

/** The money passed; has not passed yet; will not pass. */
export const STATE_MEANINGS = ["passed", "pending", "void"] as const;
export type StateMeaning = (typeof STATE_MEANINGS)[number];

/** Every way of this many open values is tried (16 readings); past it nothing is proven. */
export const MAX_PROVEN_STATES = 4;

/** The values of several state columns of one row stand as one value. */
export const STATE_JOINT = " | ";

/** Case, outer and repeated spaces and one final full stop: all that a printed word may differ by and stay itself. */
const asWritten = (value: string): string =>
  value.normalize("NFC").toLowerCase().trim().replace(/\s+/g, " ").replace(/\.$/, "");

const WORDS = new Map<string, Set<OperationState>>();
const PRINTED = new Set<string>();
for (const dictionary of Object.values(DICTIONARIES) as Dictionary[]) {
  for (const [state, words] of Object.entries(dictionary.states) as [OperationState, readonly string[]][]) {
    for (const word of words.map(normalizeHeader)) WORDS.set(word, (WORDS.get(word) ?? new Set()).add(state));
    if (state === "booked") for (const word of words) PRINTED.add(asWritten(word));
  }
}

const statesOfWord = (value: string): readonly OperationState[] => [
  ...(WORDS.get(normalizeHeader(value)) ?? []),
];

export const isStateWord = (value: string): boolean => statesOfWord(value).length > 0;

/** What the words of a value suggest; «passed» only where every part is a word of «booked» as written. */
export function knownMeaning(value: string): StateMeaning | null {
  const texts = value.split(STATE_JOINT);
  const all = texts.flatMap(statesOfWord);
  // «Booked?», «-Booked» and «Booked*» only look like the word: the dictionaries drop what tells them apart.
  const sure = (text: string) =>
    PRINTED.has(asWritten(text)) && statesOfWord(text).every((state) => state === "booked");
  if (texts.every(sure)) return "passed";
  if (all.includes("declined") || all.includes("cancelled")) return "void";
  return all.includes("pending") ? "pending" : null;
}

/** The variants of an open value, the likely one first; `outside`: the chain proves the money did not move. */
export function stateVariants(value: string, outside: boolean): readonly StateMeaning[] {
  const known = knownMeaning(value);
  const order: readonly StateMeaning[] =
    known === "void"
      ? ["void", "pending", "passed"]
      : known === "pending"
        ? ["pending", "void", "passed"]
        : STATE_MEANINGS;
  return outside ? order.filter((meaning) => meaning !== "passed") : order;
}

interface SignedRow {
  readonly cells: readonly (DirectionCell | null)[];
  readonly type: string | null;
}

/** What tells the direction of a row beside its size: the filled column, the sign, the word and the type. */
function marksOf({ cells, type }: SignedRow) {
  const column = cells.findIndex((cell) => cell && !cell.value.isZero());
  const cell = column < 0 ? null : cells[column]!;
  const shown = !!(cell?.sign || cell?.word || type?.trim());
  return { column, cell, shown, key: JSON.stringify([column, cell?.sign, cell?.word, type?.trim()]) };
}

/**
 * The amounts of the rows outside the direction, signed as rows of the same marks are among those inside it. Without a
 * mark of its own and of its column a row stays unsigned: nothing is guessed.
 */
export function signOutside(
  inside: readonly SignedRow[],
  amounts: readonly (Decimal | null)[],
  outside: readonly SignedRow[],
): (Decimal | null)[] {
  const byKey = new Map<string, Set<number>>();
  const byColumn = new Map<number, { turns: Set<number>; shown: boolean }>();
  inside.forEach((row, i) => {
    const { column, cell, shown, key } = marksOf(row);
    const amount = amounts[i];
    if (!cell || !amount) return;
    const turn = amount.equals(cell.value) ? 1 : -1;
    byKey.set(key, (byKey.get(key) ?? new Set()).add(turn));
    const own = byColumn.get(column) ?? { turns: new Set<number>(), shown: false };
    byColumn.set(column, { turns: own.turns.add(turn), shown: own.shown || shown });
  });
  const pair = (inside[0] ?? outside[0])?.cells.length === 2;
  return outside.map((row) => {
    const { column, cell, key } = marksOf(row);
    if (!cell) return row.cells.find((own) => own)?.value ?? null;
    const own = byColumn.get(column);
    if (!own || !(pair || own.shown)) return null;
    // A sign not seen inside follows the column only where the whole column is read one way.
    const turns = byKey.get(key) ?? (cell.word || row.type?.trim() ? null : own.turns);
    if (turns?.size !== 1) return null;
    return turns.has(1) ? cell.value : cell.value.negated();
  });
}
