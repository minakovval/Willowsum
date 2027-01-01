// The bank's fee (ENG-03 FR 8). The account moves by the signed amount, less the fee where the amount does not hold it
// yet; which of the two it is, only a balance chain or the person says. A fee is taken off once, whatever its sign.
import { isCurrencyCode, type Decimal } from "@willowsum/domain-kernel";

import { namesCashback } from "../currency/mention.ts";
import { rolesOfHeader } from "../words/roles.ts";
import { HEADER_WORDS, moves, named, type Figure, type Table } from "./roles.ts";

export interface FeeCell {
  /** Without a sign; null for an empty cell, a zero and an unread one. */
  readonly fee: Decimal | null;
  readonly unread: boolean;
}

const RATE_WORDS: readonly string[] = ["rate", "курс"];
/** What may stand beside a rate or a number without making the figure a sum («Exchange rate», «Card number»). */
const BESIDE_RATE: readonly string[] = [
  ...["bank", "exchange", "foreign", "conversion", "transaction", "fx", "reference", "document", "card"],
  ...["банку", "нбу", "обміну", "валют", "документа", "картки", "операції"],
];
/**
 * Whether the name says a rate or a number and nothing else. Any other word («Total (no VAT)», «Net at bank rate») may
 * make the column a sum.
 */
export function isRateOrNumber(header: string): boolean {
  const own: readonly string[] = [...RATE_WORDS, ...HEADER_WORDS.counter];
  const known = (word: string) =>
    own.includes(word) || BESIDE_RATE.includes(word) || isCurrencyCode(word.toUpperCase());
  const words = header.toLowerCase().split(/[^\p{L}№]+/u);
  return named(header, own) && words.every((word) => word === "" || known(word));
}

/** A column of a rate or of a reference is no money of the row, whatever figures it holds. */
const isNoPartner = (header: string): boolean =>
  isRateOrNumber(header) || rolesOfHeader(header).some(({ role }) => role === "reference");

/** Whether a loose column outside these amounts has money in the row. */
export const looseFee = (table: Table, taken: readonly number[], row: number): boolean =>
  table.looseFees.some((column) => !taken.includes(column) && moves(table.figures.get(column)!, row)) ||
  table.textFees.some(({ filled }) => filled[row]);

type Own = readonly (Decimal | null)[];

/** The fees of one data row; `null` where the table has no fee column. */
export function feeCell(table: Table, row: number): FeeCell | null {
  const own = table.fees.map((column) => table.figures.get(column)!);
  if (own.length === 0) return null;
  const filled = own.filter((figure) => moves(figure, row));
  const unread = filled.some((figure) => figure.unread[row]);
  // Several fees in one row are not added up.
  const sole = table.feeDoubt || unread || filled.length !== 1 ? null : filled[0]!.values[row]!.abs();
  return { fee: sole, unread: unread || (filled.length > 0 && sole === null) };
}

/** Columns that may print the same money before or after the fee. */
const partners = (table: Table, amountColumns: readonly number[], balanceColumn: number | null): Figure[] =>
  [...table.figures.values()].filter(
    (f) =>
      !amountColumns.includes(f.column) &&
      f.column !== balanceColumn &&
      !f.excluded &&
      !f.hint.balance &&
      !f.hint.fee,
  );

/** «gross − |fee| = net», or «gross + fee as printed = net». */
function reconciles(table: Table, row: number, gross: Decimal | null, net: Decimal | null): boolean {
  if (!gross || !net) return false;
  const printed = table.fees.map((column) => table.figures.get(column)!.values[row]!);
  const fee = printed.find((value) => value && !value.isZero());
  return fee ? gross.minus(fee.abs()).equals(net) || gross.plus(fee).equals(net) : gross.equals(net);
}

/** Whether another column is this one before the fee in every row: then the fee is in these amounts already. */
export function isNet(
  table: Table,
  amountColumn: number,
  balanceColumn: number | null,
  of?: number,
): boolean {
  const net = table.figures.get(amountColumn)!.values;
  const columns = partners(table, [amountColumn], balanceColumn).filter(
    (f) => of === undefined || f.column === of,
  );
  return columns.some((gross) =>
    net.every((value, row) => {
      const cell = feeCell(table, row)!;
      if (cell.unread) return false;
      const before = gross.values[row];
      return cell.fee
        ? !!before && !!value && before.minus(cell.fee).equals(value)
        : reconciles(table, row, before!, value);
    }),
  );
}

/**
 * Whether a column the engine does not know to be something else holds anything in the row: it may be the money before
 * or after the fee.
 */
function otherMoney(
  table: Table,
  amountColumns: readonly number[],
  balanceColumn: number | null,
  isNone: (header: string) => boolean = isNoPartner,
  /** Whether what the column prints in the row is known to be neither the money before the fee nor after it. */
  isTold: (figure: Figure, row: number) => boolean = () => false,
) {
  const figures = partners(table, amountColumns, balanceColumn).filter(
    (f) => !isNone(table.headers[f.column]!),
  );
  const unread = table.unreadColumns.filter(
    ({ column, balance }) => !balance && !isNone(table.headers[column]!),
  );
  return (row: number): boolean =>
    figures.some((figure) => moves(figure, row) && !isTold(figure, row)) ||
    unread.some(({ filled }) => filled[row]);
}

/**
 * A column that may print the same money before or after the fee: one row with a fee, or at least half of all rows,
 * agrees with it.
 */
function thirdColumn(
  table: Table,
  amountColumns: readonly number[],
  balanceColumn: number | null,
): { readonly third: Figure | undefined; readonly agrees: (row: number) => boolean; readonly own: Own } {
  const figures = amountColumns.map((column) => table.figures.get(column)!);
  // Of a pair, the side that is filled.
  const own = table.data.map(
    (_, row) => (figures.find((f) => moves(f, row)) ?? figures[0]!).values[row] ?? null,
  );
  const charged = own.flatMap((_, row) => (feeCell(table, row)?.fee ? [row] : []));
  const agrees = (other: Figure, row: number) =>
    reconciles(table, row, own[row]!, other.values[row] ?? null) ||
    reconciles(table, row, other.values[row] ?? null, own[row]!);
  const printed = own.flatMap((value, row) => (value ? [row] : []));
  const mostly = (other: Figure, rows: readonly number[]) =>
    rows.filter((row) => agrees(other, row)).length * 2 >= rows.length;
  // One agreeing row with a fee is enough: the rows that fail must never hide the column.
  const third = partners(table, amountColumns, balanceColumn).find(
    (other) => charged.length > 0 && (charged.some((row) => agrees(other, row)) || mostly(other, printed)),
  );
  return { third, agrees: (row) => !!third && agrees(third, row), own };
}

/**
 * The data rows whose fee does not check against a third column (FR 8): neither equality holds, whichever of the two
 * columns is the gross one. A column is such a third one when one row with a fee, or at least half of all rows, agrees
 * with it. Where no column agrees at all, every row with a fee and other money beside it is one of them.
 */
export function uncheckedFees(
  table: Table,
  amountColumns: readonly number[],
  balanceColumn: number | null,
  /** By record: the signed amounts, where the fee is taken off beside them. */
  signed: ReadonlyMap<number, Decimal | null> | null,
): ReadonlySet<number> {
  const { third, agrees, own } = thirdColumn(table, amountColumns, balanceColumn);
  const beside = otherMoney(table, amountColumns, balanceColumn);
  const failed = own.flatMap((value, row) => {
    const cell = feeCell(table, row);
    if (!cell) return [];
    if (cell.unread) return [table.data[row]!];
    if (!third) return cell.fee && beside(row) ? [table.data[row]!] : [];
    if (!value) return cell.fee ? [table.data[row]!] : [];
    // What is read must be what the third column prints: a fee given back is not taken off.
    const other = third.values[row];
    const amount = signed?.get(table.data[row]!);
    const told = !amount || !cell.fee || (!!other && amount.minus(cell.fee).abs().equals(other.abs()));
    return agrees(row) && told ? [] : [table.data[row]!];
  });
  return new Set(failed);
}

export interface FeeProofInput {
  /** The table with the fee as its one fee column. */
  readonly table: Table;
  readonly amountColumns: readonly number[];
  readonly balanceColumn: number;
  /** The rows that moved the account, as the chain takes them. */
  readonly operations: readonly {
    readonly index: number;
    readonly amount: Decimal | null;
    readonly balance: Decimal | null;
  }[];
  /** By operation: the run of balances it stands in; empty for a table of one. */
  readonly parts: readonly (string | undefined)[];
  /** The balance printed before the oldest operation. */
  readonly opening: Decimal | null;
  /** The ways the chain holds: the operations oldest first. */
  readonly holding: readonly { readonly chronological: readonly number[] }[];
  /** By record: the amounts with their direction. */
  readonly signed: ReadonlyMap<number, Decimal | null>;
  /** The account's currency in the row; null while unknown. */
  readonly currencyOf: (record: number) => string | null;
  /** By record: the purchase in another currency than the account's, without a sign; null where there is none. */
  readonly abroadOf: (record: number) => Decimal | null;
  /** The columns of merchant codes: no money. */
  readonly codes: ReadonlySet<number>;
}

/**
 * The records whose fee the printed balances prove to be in the amount (ENG-03 FR 8): in every way the chain holds, the
 * account moved between the balance before the row and its own by the amount alone. The fee of such a row is recorded,
 * never taken off. Not where the operation next to the row takes exactly that fee: the bank may have charged it apart.
 * Nor beside other money of the account's currency that is neither this amount nor the amount before the fee. The same
 * amount printed twice, and a purchase in another currency, are no pair of a gross and a net: there the chain decides.
 */
export function includedFees(input: FeeProofInput): ReadonlyMap<number, Decimal> {
  const { table, amountColumns, balanceColumn, operations, parts, holding } = input;
  const found = new Map<number, Decimal>();
  const [column, ...more] = table.fees;
  const figure = column === undefined ? undefined : table.figures.get(column)!;
  // A name that only holds a fee word («Total incl. fee») may head a sum: its figures are not recorded as a fee.
  if (!figure || figure.hint.namesFee || more.length > 0 || table.feeDoubt) return found;
  if (amountColumns.includes(figure.column) || holding.length === 0) return found;
  const signs = new Set(figure.values.flatMap((v) => (v && !v.isZero() ? [v.isNegative()] : [])));
  if (signs.size > 1) return found;
  const { third, agrees } = thirdColumn(table, amountColumns, balanceColumn);
  // Only a row with a fee tells a column of the money before it: without one the two amounts are equal anyway.
  const gross = table.data.some((_, row) => feeCell(table, row)!.fee && agrees(row)) ? third : undefined;
  const same = (value: Decimal | null | undefined, other: Decimal | null | undefined) =>
    !!value && !!other && value.abs().equals(other.abs());
  const isAbroad = ({ values }: Figure, row: number) => same(values[row], input.abroadOf(table.data[row]!));
  // A cashback or a reward is no sum of the purchase, so beside the fee it is no doubt.
  const beside = otherMoney(
    table,
    amountColumns,
    balanceColumn,
    (header) => isNoPartner(header) || namesCashback(header),
    (figure, row) =>
      input.codes.has(figure.column) ||
      isAbroad(figure, row) ||
      (figure !== gross && same(figure.values[row], input.signed.get(table.data[row]!))),
  );
  // By way the chain holds, the place of each operation in it: looked up, so the proof stays linear in the rows.
  const ways = holding.map(({ chronological }) => ({
    chronological,
    placeOf: new Map(chronological.map((operation, place) => [operation, place])),
  }));
  const rowOf = new Map(table.data.map((record, row) => [record, row]));
  /**
   * Whether the operation is money gone, of exactly this fee, with no fee of its own or with itself as the fee: the
   * charge printed apart.
   */
  const isChargeOf = (at: number | undefined, fee: Decimal): boolean => {
    if (at === undefined) return false;
    const { index } = operations[at]!;
    const amount = input.signed.get(index);
    const row = rowOf.get(index);
    const own = row === undefined ? null : feeCell(table, row);
    return !!amount && amount.isNegative() && amount.abs().equals(fee) && (!own?.fee || own.fee.equals(fee));
  };
  operations.forEach(({ index, amount, balance }, i) => {
    const row = rowOf.get(index);
    if (row === undefined) return;
    const fee = feeCell(table, row)!.fee;
    const signed = input.signed.get(index);
    if (!fee || !amount || !signed || !balance || looseFee(table, amountColumns, row)) return;
    if (amount.isZero() || fee.greaterThanOrEqualTo(signed.abs())) return;
    // A fee printed in another currency, or in one nothing names, may be charged apart from these balances.
    const currency = input.currencyOf(index);
    if (table.feeCurrencies.some((codes) => !currency || !codes.includes(currency))) return;
    const printed = `${table.feeCodes[row] ?? ""}`.split(/[ ,]+/).filter(Boolean);
    if (printed.some((code) => code !== currency) || table.feeUnknown[row]) return;
    // A column that prints the money before the fee must give this amount; other money nothing tells is a doubt.
    const before = gross && !isAbroad(gross, row) ? gross : null;
    if (before ? !same(before.values[row], signed.plus(fee)) : beside(row)) return;
    const links = ways.every(({ chronological, placeOf }) => {
      const at = placeOf.get(i);
      if (at === undefined) return false;
      const before = chronological[at - 1];
      if (before !== undefined && parts[before] !== parts[i]) return false;
      if (isChargeOf(before, fee) || isChargeOf(chronological[at + 1], fee)) return false;
      const from = before === undefined ? input.opening : operations[before]!.balance;
      return !!from && balance.minus(from).abs().equals(signed.abs());
    });
    if (links) found.set(index, fee);
  });
  return found;
}
