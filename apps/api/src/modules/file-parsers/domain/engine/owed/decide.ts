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
import type { Side } from "../direction/words.ts";
import { makeRule, type Because, type Rule } from "../facts/rule.ts";
import { stripInvisible } from "../text/clean.ts";
import { LINE_PHRASES, PURCHASE_PHRASES, type LineSign } from "./words.ts";

/** Rows of one piece of the chain: a balance that breaks the whole chain spoils only its own pieces. */
const PIECE_ROWS = 4;

export interface OwedInput extends Omit<DirectionInput, "balanceMeans"> {
  /** What the account type the person chose holds; null without a chosen account or type. */
  readonly chosen: BalanceMeaning | null;
  /** The type the file names: it only orders the variants. */
  readonly named?: BalanceMeaning | null;
  /** Every text of the file that is no operation: lines around the table, other records, column names. */
  readonly lines?: readonly string[];
  /** The description of each row. */
  readonly descriptions?: readonly (string | null)[];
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

/** Words only, one space apart and around, so that a phrase matches whole words. */
const words = (text: string): string =>
  ` ${stripInvisible(text)
    .normalize("NFC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}]+/u)
    .filter(Boolean)
    .join(" ")} `;

const phrases = (list: readonly string[]): RegExp =>
  new RegExp(`(?:${list.map((phrase) => words(phrase)).join("|")})`, "u");

const LINE_SIGNS = Object.entries(LINE_PHRASES).map(
  ([sign, list]) => [sign as LineSign, phrases(list)] as const,
);
const PURCHASE = phrases(PURCHASE_PHRASES);

function lineSigns(lines: readonly string[]): LineSign[] {
  const texts = lines.map(words);
  return LINE_SIGNS.filter(([, pattern]) => texts.some((text) => pattern.test(text))).map(([sign]) => sign);
}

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

interface Tallies {
  readonly expense: Tally;
  readonly purchase: Tally;
}

const count = (tally: Tally, side: Side | null): void => {
  tally.rows++;
  if (side === "in") tally.in++;
};

/**
 * Which rows that the file itself shows as spending (a minus, a mark, a word or a column of expenses), or that name a
 * purchase, a money reading takes as income.
 */
function tally(to: Tallies, direction: Direction, bought: readonly boolean[], first: number): void {
  // Only rows the balances have checked vote: what a rule says of the others could outvote them. When none is checked,
  // as with opening and closing balances alone, every row a table rule reads votes.
  const none = direction.unlinked.length === direction.rows.length;
  const silent = new Set(none && direction.rule ? [] : direction.unlinked);
  direction.rows.forEach((row, i) => {
    if (silent.has(i)) return;
    if (!row.magnitude || row.magnitude.isZero()) return;
    // `side` is the file's own «spent»: a minus, a mark, a word or a column of expenses.
    const expense = row.side === "out";
    if (!expense && !bought[first + i]) return;
    const side = likelySide(direction, i);
    if (expense) count(to.expense, side);
    if (bought[first + i]) count(to.purchase, side);
  });
}

function incomeSigns({ expense, purchase }: Tallies): OwedSign[] {
  const most = ({ rows, in: came }: Tally) => came * 2 > rows;
  return [
    ...(most(expense) ? (["expense-rows-come-in"] as const) : []),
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
  const bought = input.rows.map((row, i) =>
    [input.descriptions?.[i], row.type].some((text) => !!text && PURCHASE.test(words(text))),
  );
  const all: Tallies = { expense: { rows: 0, in: 0 }, purchase: { rows: 0, in: 0 } };
  tally(all, whole, bought, 0);
  const found = incomeSigns(all);
  if (found.length > 0 || input.rows.length <= PIECE_ROWS) return found;
  const order = rowOrder(input.dateColumns);
  const pieces: Tallies = { expense: { rows: 0, in: 0 }, purchase: { rows: 0, in: 0 } };
  // Neighbouring pieces share a row, so that no link is left out.
  for (let first = 0; first + 1 < input.rows.length; first += PIECE_ROWS - 1) {
    const piece = decideDirection(pieceOf(input, first, order));
    // A piece in which no link holds reads nothing: its default reading must not outvote the others.
    if (piece.unlinked.length < piece.rows.length) tally(pieces, piece, bought, first);
  }
  return incomeSigns(pieces);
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

export function decideOwed(input: OwedInput): Owed {
  if (input.descriptions && input.descriptions.length !== input.rows.length)
    throw new OwedError("OWED_INPUT_INVALID");
  const { chosen, named = null } = input;
  const texts = lineSigns(input.lines ?? []);
  const example = exampleOf(input);
  const balances =
    input.opening !== null || input.closing !== null || input.rows.some((row) => row.balance !== null);
  let signs: OwedSign[] = [];
  let direction: Direction | null = null;
  if (chosen === "money" && balances) {
    const asMoney = decideDirection({ ...input, balanceMeans: "money" });
    signs = [...texts, ...balanceSigns(input, asMoney)];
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
