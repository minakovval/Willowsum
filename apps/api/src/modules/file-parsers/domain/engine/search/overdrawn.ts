// Marks of the amounts against balances printed without a sign (ENG-06 FR 3; ENG-05 FR 7). An account in the red prints
// its balances as sizes: their arithmetic then «proves» the opposite of every mark. Every pass is linear in the rows.
import type { Decimal } from "@willowsum/domain-kernel";

import { rowOrder } from "../direction/chain.ts";
import { chainOf, type ChainState, type DirectionInput, type DirectionRow } from "../direction/decide.ts";
import { sideOfBalanceMark, sideOfWord, type Side } from "../direction/words.ts";
import { orderTies } from "../facts/ties.ts";
import { isStateWord } from "./state.ts";

/** A text column of the table: its cell in each row of the direction, and whether it stands beside the amount. */
export interface MarkColumn {
  readonly marks: readonly string[];
  readonly beside: boolean;
}

export interface Marked {
  /** The direction with the marks read, the balances as printed. */
  readonly input: DirectionInput;
  readonly chain: ChainState;
  /**
   * `against`: every link, or most of those that tell, fits the opposite of the marks. `with`: the balances prove the
   * marks.
   */
  readonly says: "against" | "with";
  /** The marks are two texts of which neither is a word of a side: which of them is money out is unknown. */
  readonly unread?: true;
}

const moving = ({ cells }: DirectionRow): boolean => !!cells[0] && !cells[0].value.isZero();
const sideIn = (text: string | null | undefined, side: typeof sideOfWord): Side | null => {
  const found = text ? side(text) : null;
  return found === "in" || found === "out" ? found : null;
};
const sided = (text: string | null | undefined, side: typeof sideOfWord): boolean =>
  sideIn(text, side) !== null;

/** The rows with each mark of the column as the word of its amount; null unless every row that moves has a side. */
function withColumn(direction: DirectionInput, marks: readonly string[]): DirectionInput | null {
  if (!direction.rows.every((row, i) => !moving(row) || sided(marks[i], sideOfBalanceMark))) return null;
  return {
    ...direction,
    rows: direction.rows.map((row, i) => {
      const side = sideOfBalanceMark(marks[i]!);
      const word = side === "in" ? "CR" : side === "out" ? "DR" : null;
      return { ...row, type: null, cells: row.cells.map((cell) => cell && { ...cell, word }) };
    }),
  };
}

function read(input: DirectionInput, adopts: boolean): Marked | null {
  const chain = chainOf(input);
  if (chain.state !== "holds") return null;
  if (chain.holding.every((way) => way.choice === "reversed")) return { input, chain, says: "against" };
  const proves = chain.evidential && chain.holding.every((way) => way.choice === "as-marked");
  return adopts && proves ? { input, chain, says: "with" } : null;
}

/** A balance or an amount with a sign of its own: the marks are then not the only thing that tells. */
const signed = ({ rows }: DirectionInput): boolean =>
  rows.some(({ balance }) => balance?.isNegative() && !balance.isZero()) ||
  rows.some(
    ({ cells: [cell] }) =>
      cell && ((cell.sign !== null && cell.sign !== "plus-sign") || cell.value.isNegative()),
  );

/**
 * The side each row is marked with: by its own words, else by a column of marks, one beside the amount first. A row may
 * have none.
 * Null where nothing is marked, or the figures carry signs.
 */
export function markedSides(
  direction: DirectionInput,
  columns: readonly MarkColumn[],
): readonly (Side | null)[] | null {
  if (direction.balanceMeans === null || direction.headers.length !== 1 || signed(direction)) return null;
  const own = direction.rows.map((row) => sideIn(row.cells[0]?.word ?? row.type, sideOfWord));
  // A printed plus is a side of its own: no row turns it without a question.
  const plus = direction.rows.map((row): Side | null => (row.cells[0]?.sign === "plus-sign" ? "in" : null));
  if (own.some(Boolean)) return own.map((side, i) => side ?? plus[i]!);
  // Mostly marks among the filled cells is enough: one odd cell, or one side left blank, must not let a row turn its
  // mark unasked.
  const mostly = ({ marks }: MarkColumn) => {
    const filled = marks.filter((mark) => mark.trim());
    return 2 * filled.filter((mark) => sided(mark, sideOfBalanceMark)).length > filled.length;
  };
  const column = columns.find((one) => one.beside && mostly(one)) ?? columns.find(mostly);
  if (column) return column.marks.map((mark, i) => sideIn(mark, sideOfBalanceMark) ?? plus[i]!);
  return plus.some(Boolean) ? plus : null;
}

/**
 * Whether most links between two printed balances fit the opposite of the marked side of their row: a link that fits
 * neither tells nothing. Where the dates do not give the order, both orders must say so.
 */
function mostAgainst(direction: DirectionInput, sides: readonly (Side | null)[]): boolean {
  const { rows, balanceMeans } = direction;
  const known = rowOrder(direction.dateColumns);
  const file = [...rows.keys()];
  const orders =
    known === "oldest-first"
      ? [file]
      : known === "newest-first"
        ? [[...file].reverse()]
        : [file, [...file].reverse()];
  return orders.every((listed) => {
    // Rows of one moment in the order their balances follow, the marks taken as they stand.
    const order = orderTies(listed, (at) => {
      const { balance, cells, fee, part, moment } = rows[at]!;
      const value = cells[0]?.value;
      const debt = (change: Decimal) => (balanceMeans === "debt" ? change.negated() : change);
      const changes = value ? [value, value.negated()].map((v) => debt(fee ? v.minus(fee) : v)) : [];
      return { moment, part: part ?? "", balance, changes };
    }).sequence;
    let balance = 0;
    order.forEach((at, i) => {
      const row = rows[at]!;
      const before = i > 0 ? rows[order[i - 1]!]! : null;
      const cell = row.cells[0];
      if (!sides[at] || !cell || !moving(row) || !row.balance || !before?.balance) return;
      if (before.part !== row.part) return;
      const moved = row.balance.minus(before.balance);
      const change = balanceMeans === "debt" ? moved.negated() : moved;
      const own = sides[at] === "in" ? cell.value : cell.value.negated();
      const whole = row.fee ? change.plus(row.fee) : change;
      // A count of the links, not money: against adds one, agreement takes one away.
      if (whole.equals(own)) balance--;
      else if (whole.equals(own.negated())) balance++;
    });
    return balance > 0;
  });
}

/**
 * What the marks say beside the printed balances, where no amount and no balance carries a sign of its own. A column the
 * direction does not read («D/C», «DR.») is taken for the marks when the balances refute it, whole or in most links,
 * and, beside the amount and holding no word, when they prove it and `adopts` allows.
 */
export function marksAgainstBalance(
  direction: DirectionInput,
  columns: readonly MarkColumn[],
  adopts: boolean,
): Marked | null {
  const { balanceMeans, headers, rows } = direction;
  if (balanceMeans === null || headers.length !== 1) return null;
  if (signed(direction)) return null;
  const most = (input: DirectionInput, sides: readonly (Side | null)[] | null): Marked | null =>
    sides && mostAgainst(input, sides) ? { input, chain: chainOf(input), says: "against" } : null;
  if (rows.every((row) => !moving(row) || sided(row.cells[0]!.word ?? row.type, sideOfWord)))
    return read(direction, false) ?? most(direction, markedSides(direction, []));
  // Words the direction already reads in some rows are not replaced by another column's.
  if (rows.some(({ cells: [cell] }) => cell?.word)) return null;
  let proven: Marked | null = null;
  for (const column of columns) {
    const input = withColumn(direction, column.marks);
    // Only marks that are no words are adopted: a column of words is the direction's own to weigh.
    const bare = column.marks.every((mark) => !sided(mark, sideOfWord));
    const found = input && read(input, adopts && column.beside && bare);
    if (found?.says === "against") return found;
    proven ??= found;
  }
  if (proven) return proven;
  const unread = unreadMarks(direction, columns);
  if (unread) return unread;
  for (const column of columns.filter(({ beside }) => beside)) {
    const input = withColumn(direction, column.marks);
    if (!input || column.marks.some((mark) => sided(mark, sideOfWord))) continue;
    const sides = rows.map((row, i) => (moving(row) ? sideIn(column.marks[i], sideOfBalanceMark) : null));
    const refuted = most(input, sides);
    if (refuted) return refuted;
  }
  return null;
}

/** A mark is one short word or sign: «Dt», «CRDT», «Withdrawal», «+». A longer text names something else. */
const MAX_MARK_LENGTH = 12;

/**
 * A column of two short texts nobody reads that splits the rows the way the balances do may be the marks of the amounts:
 * which of the two is money out is then asked for the whole table. The marks are taken as the opposite of the balances:
 * «as marked» is then the account in the red, «reversed» the balances as printed. Each text stands in two rows at least.
 */
function unreadMarks(direction: DirectionInput, columns: readonly MarkColumn[]): Marked | null {
  if (direction.rows.some(({ type }) => type && sideOfWord(type) !== null)) return null;
  for (const { marks } of columns) {
    const own = direction.rows.flatMap((row, i) => (moving(row) ? [marks[i]!.trim().toLowerCase()] : []));
    const [first, second, more] = [...new Set(own)];
    if (!first || !second || more !== undefined) continue;
    const fits = (mark: string) =>
      mark.length <= MAX_MARK_LENGTH &&
      !/\s|\p{N}/u.test(mark) &&
      !isStateWord(mark) &&
      own.indexOf(mark) !== own.lastIndexOf(mark);
    const [one, other] = [sideIn(first, sideOfBalanceMark), sideIn(second, sideOfBalanceMark)];
    // Two marks that are read are the business of the loops above.
    if (!fits(first) || !fits(second) || (one && other)) continue;
    // A whole word beside one nobody reads names both sides: balances that agree with it are believed.
    const word = sided(first, sideOfWord) ? first : sided(second, sideOfWord) ? second : null;
    const named =
      word && word.length > 2
        ? sideIn(word, sideOfWord) === "out"
          ? word
          : word === first
            ? second
            : first
        : null;
    const taken = (out: string) =>
      withColumn(
        direction,
        marks.map((mark) => (mark.trim().toLowerCase() === out ? "DR" : "CR")),
      )!;
    for (const [out, opposite] of [
      [first, second],
      [second, first],
    ] as const) {
      const chain = chainOf(taken(out));
      if (chain.state !== "holds" || !chain.holding.every((way) => way.choice === "as-marked")) continue;
      if (out === named) return null;
      const input = taken(opposite);
      // A mark that does say a side («D» beside «Kt», a sign) and that the balances refute keeps its own order.
      const refuted = sideOfSign(out) === "in" || sideOfSign(opposite) === "out";
      const unread = !word && !refuted;
      return { input, chain: chainOf(input), says: "against", ...(unread && { unread }) };
    }
  }
  return null;
}

const sideOfSign = (mark: string): Side | null =>
  mark === "+" ? "in" : /^[-\u2212]$/.test(mark) ? "out" : sideIn(mark, sideOfBalanceMark);

const turned = <T extends DirectionInput["opening"]>(figure: T) =>
  figure && !figure.isNegative() ? figure.negated() : figure;

/** The same rows with every printed balance below zero. */
export const belowZero = (input: DirectionInput): DirectionInput => ({
  ...input,
  rows: input.rows.map((row) => ({ ...row, balance: turned(row.balance) })),
  opening: turned(input.opening),
  closing: turned(input.closing),
});
