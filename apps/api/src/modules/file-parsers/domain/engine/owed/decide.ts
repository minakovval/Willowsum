// Money or debt (ENG-05 FR 7): what the printed balance counts, settled before the direction. A balance chain fits
// both, so it never says whose money it is: the account type the person chose proves money while the file shows no
// sign of the opposite, everything else is asked. A sign only opens the field. Every pass is linear in the rows.
import { DomainError } from "@willowsum/domain-kernel";

import { rowOrder, type RowOrder } from "../direction/chain.ts";
import {
  decideDirection,
  type BalanceMeaning,
  type Direction,
  type DirectionInput,
} from "../direction/decide.ts";
import { markedSideOfHeader, sideOfHeader, sideOfWord, type Side } from "../direction/words.ts";
import { makeRule, type Because, type Rule } from "../facts/rule.ts";
import { stripInvisible } from "../text/clean.ts";
import { ACCENT_MATTERS, LINE_PHRASES, PURCHASE_PHRASES, type LineSign } from "./words.ts";

/** Rows of one piece of the chain: a balance that breaks the whole chain spoils only its own pieces. */
const PIECE_ROWS = 4;

export interface OwedInput extends Omit<DirectionInput, "balanceMeans"> {
  /** What the account type the person chose holds; null without a chosen account or type. */
  readonly chosen: BalanceMeaning | null;
  /** The type the file names: it only orders the variants. */
  readonly named?: BalanceMeaning | null;
  /** Every text of the file that is no operation: lines around the table, other records, column names. */
  readonly lines: readonly string[];
  /** The description of each row. */
  readonly descriptions: readonly (string | null)[];
}

/** Why a chosen money account does not prove money. */
export type OwedSign = LineSign | "expense-rows-come-in" | "purchase-rows-come-in";

/** `money-or-debt` of a money account or of none; `balance-sign` of a debt account. */
export type OwedField = "money-or-debt" | "balance-sign";

/** The figure the card shows: it is never zero. */
export interface OwedExample {
  readonly figure: "balance" | "opening" | "closing";
  /** Null for the opening and closing balances. */
  readonly row: number | null;
}

export interface OwedQuestion {
  readonly field: OwedField;
  /** What the shown figure may be, the likelier first; none is chosen. */
  readonly variants: readonly BalanceMeaning[];
  readonly example: OwedExample;
}

export interface Owed {
  /**
   * What a figure above zero counts. Null without any balance other than zero and no proof: nothing is asked. While
   * open, no balance proves any direction.
   */
  readonly balanceMeans: Rule<BalanceMeaning> | null;
  readonly signs: readonly OwedSign[];
  /** Asked before any direction question. */
  readonly question: OwedQuestion | null;
  readonly direction: Direction;
  readonly input: OwedInput;
}

export type OwedErrorCode = "OWED_INPUT_INVALID" | "OWED_PROVEN" | "OWED_NO_FIELD";

export class OwedError extends DomainError {
  constructor(code: OwedErrorCode) {
    super(code, "Money or debt cannot be taken as given");
  }
}

const other = (meaning: BalanceMeaning): BalanceMeaning => (meaning === "money" ? "debt" : "money");

/** Longer runs of accents are cut: normalising them takes time that grows with the square of their length. */
const LONG_ACCENTS = /(\p{M}{8})\p{M}+/gu;
const LATIN = "aceiopxy";
const CYRILLIC = "асеіорху";

/** Words only, one space apart and around, so that a phrase matches whole words. */
const words = (text: string): string =>
  ` ${stripInvisible(text)
    .replace(/\u00ad(?=\p{Ll})/gu, "")
    .replace(LONG_ACCENTS, "$1")
    .normalize("NFKC")
    .toLowerCase()
    // The Ukrainian apostrophe U+02BC is a letter to Unicode; the others are not.
    .split(/[^\p{L}\p{M}]+|\u02bc/u)
    .filter(Boolean)
    .join(" ")} `;

/** The same without accents, and with Latin letters inside a Cyrillic word read as the Cyrillic ones they look like. */
const plain = (spaced: string): string =>
  spaced
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ł/gu, "l")
    .replace(/ø/gu, "o")
    .replace(/ς/gu, "σ")
    .replace(/[^ ]+/gu, (word) =>
      /\p{Script=Cyrillic}/u.test(word)
        ? word.replace(/[aceiopxy]/gu, (letter) => CYRILLIC[LATIN.indexOf(letter)]!)
        : word,
    );

/** Whether a text names one of the phrases: as written, or without accents where that makes no other word. */
function phrases(list: readonly string[]): (text: string) => boolean {
  const any = (spaced: readonly string[]) => new RegExp(`(?:${spaced.join("|")})`, "u");
  const exact = any(list.map(words));
  const loose = any(
    list.filter((phrase) => !ACCENT_MATTERS.has(phrase)).map((phrase) => plain(words(phrase))),
  );
  return (text) => {
    const spaced = words(text);
    return exact.test(spaced) || loose.test(plain(spaced));
  };
}

const LINE_SIGNS = Object.entries(LINE_PHRASES).map(
  ([sign, list]) => [sign as LineSign, phrases(list)] as const,
);
const isPurchase = phrases(PURCHASE_PHRASES);

/** Whether a text names a purchase of the dictionary. */
export const namesPurchase = (text: string): boolean => isPurchase(text);

const lineSigns = (lines: readonly string[]): LineSign[] =>
  LINE_SIGNS.filter(([, named]) => lines.some(named)).map(([sign]) => sign);

/** Whether a line of the file or a header is a sign of a debt (ENG-05 FR 7). */
export const namesDebt = (lines: readonly string[]): boolean => lineSigns(lines).length > 0;

/** Where a row would fall under the rule of the table, or else its own: the proven value, else the likelier one. */
function likelySide(direction: Direction, index: number): Side | null {
  const row = direction.rows[index]!;
  const rule = direction.rule ?? row.rule;
  const choice = rule.value ?? rule.alive[0];
  if (choice === "in" || choice === "out") return choice;
  return choice === "reversed" && row.side ? (row.side === "in" ? "out" : "in") : row.side;
}

interface Tally {
  rows: number;
  in: number;
}

/** Each way a file shows spending has its own majority: rows shown one way never outvote those shown another. */
interface Tallies {
  /** Marked as spending: a minus, a mark beside the amount, the column of expenses. */
  readonly marked: Tally;
  /** Named as spending by the type or by the header of the filled column. */
  readonly named: Tally;
  readonly purchase: Tally;
}

const tallies = (): Tallies => ({
  marked: { rows: 0, in: 0 },
  named: { rows: 0, in: 0 },
  purchase: { rows: 0, in: 0 },
});

const count = (tally: Tally, side: Side | null): void => {
  tally.rows++;
  if (side === "in") tally.in++;
};

/** What the words of each row say, whatever the direction is read from. */
interface Shown {
  /** The type, or the header of the filled column, names an expense. */
  readonly spent: readonly boolean[];
  /** The description, the type, or the header of the filled one of two columns names a purchase. */
  readonly bought: readonly boolean[];
}

function shownBy(input: OwedInput): Shown {
  const pair = input.headers.length === 2;
  const sides = input.headerSides ?? input.headers.map(sideOfHeader);
  const outHeader = sides.map((side) => pair && side === "out");
  const buyHeader = input.headers.map((header) => pair && isPurchase(header));
  const filled = input.rows.map(({ cells }) => cells.findIndex((cell) => cell && !cell.value.isZero()));
  return {
    spent: input.rows.map(({ type }, i) => (!!type && sideOfWord(type) === "out") || !!outHeader[filled[i]!]),
    bought: input.rows.map(
      ({ type }, i) =>
        !!buyHeader[filled[i]!] || [input.descriptions[i], type].some((text) => !!text && isPurchase(text)),
    ),
  };
}

/**
 * Which rows that the file itself shows as spending (a minus, a mark, a word or a column of expenses), or that name a
 * purchase, a money reading takes as income.
 */
function tally(to: Tallies, direction: Direction, shown: Shown, first: number): void {
  // Rows the balances have checked vote, and so does every row whose amount is proven: those are the amounts applied
  // without a question. When none is checked, as with opening and closing balances alone, every row a table rule reads
  // votes.
  const none = direction.unlinked.length === direction.rows.length;
  const silent = new Set(none && direction.rule ? [] : direction.unlinked);
  direction.rows.forEach((row, i) => {
    if (silent.has(i) && (row.amount === null || row.rule.basis !== "proof")) return;
    // A row whose marks contradict each other is always asked about, so it never votes against those applied unasked.
    if (!row.magnitude || row.magnitude.isZero() || row.side === null) return;
    const side = likelySide(direction, i);
    if (row.side === "out") count(to.marked, side);
    if (shown.spent[first + i]) count(to.named, side);
    if (shown.bought[first + i]) count(to.purchase, side);
  });
}

function incomeSigns({ marked, named, purchase }: Tallies): OwedSign[] {
  const most = ({ rows, in: came }: Tally) => came * 2 > rows;
  return [
    ...(most(marked) || most(named) ? (["expense-rows-come-in"] as const) : []),
    ...(most(purchase) ? (["purchase-rows-come-in"] as const) : []),
  ];
}

/** A few rows as their own table, in the order the whole file proves. */
function pieceOf(input: OwedInput, first: number, order: RowOrder | null): DirectionInput {
  const rows = input.rows.slice(first, first + PIECE_ROWS);
  const dates = rows.map((_, i) => `2000-01-0${order === "newest-first" ? rows.length - i : i + 1}`);
  return {
    rows,
    headers: input.headers,
    ...(input.headerSides ? { headerSides: input.headerSides } : {}),
    balanceMeans: "money",
    opening: null,
    closing: null,
    headerContradicts: false,
    dateColumns: order ? [[dates]] : [],
    others: [],
  };
}

/**
 * The signs a money reading of the balances gives. The whole table is read first; when it shows none, so are its
 * pieces, since one balance that breaks the chain would otherwise hide what every other link says.
 */
function balanceSigns(input: OwedInput, whole: Direction): OwedSign[] {
  const shown = shownBy(input);
  const all = tallies();
  tally(all, whole, shown, 0);
  const found = incomeSigns(all);
  if (found.length > 0 || input.rows.length <= PIECE_ROWS) return found;
  const order = rowOrder(input.dateColumns);
  const pieces = tallies();
  // Neighbouring pieces share a row, so that no link is left out.
  for (let first = 0; first + 1 < input.rows.length; first += PIECE_ROWS - 1) {
    const piece = decideDirection(pieceOf(input, first, order));
    // A piece in which no link holds reads nothing: its default reading must not outvote the others.
    if (piece.unlinked.length < piece.rows.length) tally(pieces, piece, shown, first);
  }
  return incomeSigns(pieces);
}

/**
 * The signs of both ways to take the sides of a pair: with the header dictionaries and without them. A header word may
 * so only add a sign, never hide one.
 */
function moneySigns(input: OwedInput, whole: Direction): OwedSign[] {
  const signs = balanceSigns(input, whole);
  if (input.headers.length !== 2) return signs;
  const marked = { ...input, headerSides: input.headers.map(markedSideOfHeader) };
  const before = balanceSigns(marked, decideDirection({ ...marked, balanceMeans: "money" }));
  return [...new Set([...signs, ...before])];
}

/** The figure to show: one above zero if any, so the answer reads as it is; else one below. */
function exampleOf(input: OwedInput): (OwedExample & { readonly below: boolean }) | null {
  const figures = [
    ...input.rows.map((row, i) => ({ figure: "balance" as const, row: i, value: row.balance })),
    { figure: "closing" as const, row: null, value: input.closing },
    { figure: "opening" as const, row: null, value: input.opening },
  ];
  const shown = figures.filter(({ value }) => value && !value.isZero());
  const found = shown.find(({ value }) => !value!.isNegative()) ?? shown[0];
  return found ? { figure: found.figure, row: found.row, below: found.value!.isNegative() } : null;
}

const meansRule = (
  value: BalanceMeaning | null,
  basis: "proof" | "person" | "open",
  because: Because,
  first: BalanceMeaning,
): Rule<BalanceMeaning> =>
  makeRule<BalanceMeaning>({
    field: "balance-meaning",
    value,
    basis,
    because,
    alive: value === null ? [first, other(first)] : [],
  });

const freeze = (owed: Owed): Owed => Object.freeze({ ...owed, signs: Object.freeze([...owed.signs]) });

export function decideOwed(given: OwedInput): Owed {
  // The answer reads the same figures the question showed, whatever the caller does with its list of rows.
  const input: OwedInput = Object.freeze({ ...given, rows: Object.freeze([...given.rows]) });
  if (input.descriptions.length !== input.rows.length) throw new OwedError("OWED_INPUT_INVALID");
  const { chosen, named = null } = input;
  const texts = lineSigns([...input.lines, ...input.headers]);
  const example = exampleOf(input);
  const balances =
    input.opening !== null || input.closing !== null || input.rows.some((row) => row.balance !== null);
  let signs: OwedSign[] = [];
  let direction: Direction | null = null;
  if (chosen === "money" && balances) {
    const asMoney = decideDirection({ ...input, balanceMeans: "money" });
    signs = [...texts, ...moneySigns(input, asMoney)];
    if (signs.length === 0) direction = asMoney;
  }
  const proven = direction !== null;
  if (proven || !example) {
    return freeze({
      balanceMeans: proven ? meansRule("money", "proof", "chosen-account", "money") : null,
      signs,
      question: null,
      direction: direction ?? decideDirection({ ...input, balanceMeans: null }),
      input,
    });
  }
  // The order of the variants is all that types, names and lines say here.
  const said: BalanceMeaning = texts.length > 0 ? "debt" : "money";
  let first: BalanceMeaning = chosen ?? named ?? said;
  if (chosen === "debt") first = named === "money" && texts.length === 0 ? "money" : "debt";
  const variants = Object.freeze([first, other(first)]);
  // A figure below zero that is a debt stands in a column that counts money, and the other way round.
  const counted = example.below ? other(first) : first;
  return freeze({
    balanceMeans: meansRule(null, "open", "no-proof", counted),
    signs,
    question: Object.freeze({
      field: chosen === "debt" ? "balance-sign" : "money-or-debt",
      variants,
      example: Object.freeze({ figure: example.figure, row: example.row }),
    }),
    direction: decideDirection({ ...input, balanceMeans: null }),
    input,
  });
}

/**
 * The person's answer: what the shown figure is. The direction is read again with it. A proof is never overridden: an
 * answer against it is refused. An earlier answer may be changed; answers about the direction are then given anew.
 */
export function answerOwed(owed: Owed, value: BalanceMeaning): Owed {
  const { balanceMeans, input } = owed;
  if (!balanceMeans) throw new OwedError("OWED_NO_FIELD");
  if (value !== "money" && value !== "debt") throw new OwedError("OWED_INPUT_INVALID");
  if (balanceMeans.basis === "proof") {
    if (balanceMeans.value !== value) throw new OwedError("OWED_PROVEN");
    return owed;
  }
  const meaning = exampleOf(input)!.below ? other(value) : value;
  return freeze({
    balanceMeans: meansRule(meaning, "person", "person-answer", meaning),
    signs: owed.signs,
    question: null,
    direction: decideDirection({ ...input, balanceMeans: meaning }),
    input,
  });
}
