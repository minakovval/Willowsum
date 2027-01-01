import {
  headerMatch,
  isAccountCurrencyHeader,
  isAccountSumHeader,
  namesPurchase,
  notAmountHeader,
  roleHeaderWord,
} from "./analysis.ts";
import { headerCurrency, amountMark, recognizeCurrency } from "./currency.ts";
import { PURCHASE_CURRENCY_WORDS } from "./debited.ts";
import { isAmountHeader } from "./history-sources.ts";
import { numberCell, readNumber, type DecimalSeparator } from "./values.ts";

/**
 * BUD-21@PoC FR 28 (#2515, #2549): whose side a currency column is on. A row takes a column's currency only when the
 * column is shown to be of the chosen sum's side: by the names, else by an unambiguous place beside the sum. Else the
 * sum stays and the currency is marked.
 */

/** A tax and a refund are no side of a purchase, as a balance, a fee, a rate and a cashback are none. */
export const NO_SIDE = /\b(?:tax|vat|gst|refund(?:ed)?)\b|податок|податк|пдв|поверн|podatek|zwrot|impuesto/iu;

/** A column that may be a side's sum or currency. */
export const ofSide = (header: string | null): header is string =>
  !!header &&
  !notAmountHeader(header) &&
  !/коміс|комисс/iu.test(header) &&
  (["balance", "fee", "exchange-rate"] as const).every((r) => !roleHeaderWord(header, r));

/** Words of a sum or a currency that is the purchase's, beyond the reading's own («Foreign», «Operation»). */
const PURCHASE_SIDE = /orig|foreign|purchase|operation|transaction|покупк|операці|операци|operacji/iu;
export const saysPurchase = (header: string): boolean => namesPurchase(header) || PURCHASE_SIDE.test(header);
/** A count, a discount, a limit or a bonus: with two decimals too, no second sum beside one currency column. */
const NO_SUM =
  /\b(?:quantity|discount|tips?|points|installments|miles|price|interest|limit|store number)\b|бонус|доступно|знижк/iu;
/** A currency column named as the account's; a bare «Currency» says nothing of the side. */
const saysAccount = (header: string): boolean => /card|account|billing|картк|карти|рахунк/iu.test(header);

const namesCurrency = (header: string): boolean =>
  roleHeaderWord(header, "currency") !== null ||
  roleHeaderWord(header, "original-currency") !== null ||
  headerMatch(header, PURCHASE_CURRENCY_WORDS) !== null;
const isCode = (cell: string): boolean => recognizeCurrency(cell)?.status === "code";

/** The sums and the currency column of each side, where the names told them. */
export interface NamedSide {
  /** 1-based, as every column here. */
  readonly at: number;
  readonly code: number;
  readonly purchase?: true;
}

export interface SideInput {
  readonly columns: readonly { readonly column: number; readonly header: string | null }[];
  readonly rows: readonly (readonly string[])[];
  /** 0-based data rows. */
  readonly data: readonly number[];
  readonly decimal: DecimalSeparator;
  /** The columns that can be the amount, and the chosen one. */
  readonly candidates: readonly number[];
  readonly chosen: number;
  /** The sides whose currency column the reading or the names tell. */
  readonly named: readonly NamedSide[];
}

export interface SideCurrency {
  /** The currency column of the sum's side; undefined — none is shown to be. */
  readonly column: number | undefined;
  /** Whether the row's currency stands, whoever's column it is: false — it is not proven the sum's. */
  readonly proven: (row: readonly string[]) => boolean;
}

/** Null — the table has no two sides to mix up: the reading stays as it is. */
export function currencySide(input: SideInput): SideCurrency | null {
  const { columns, rows, data, decimal, chosen: sum, named } = input;
  const header = (c: number) => columns.find((x) => x.column === c)?.header ?? null;
  const cell = (row: readonly string[], c: number) => (row[c - 1] ?? "").trim();
  const filledCells = (c: number) => data.map((i) => cell(rows[i]!, c)).filter((x) => x !== "");
  // A currency column by its name, or by its cells where the name is in no list («Waluta»).
  const codes = columns
    .filter(
      (c) =>
        ofSide(c.header) &&
        !NO_SIDE.test(c.header) &&
        !isAmountHeader(c.header) &&
        (namesCurrency(c.header) ||
          (filledCells(c.column).length > 0 && filledCells(c.column).every(isCode))),
    )
    .map((c) => c.column);
  // A number with two decimals reads as money whatever its column is called; «Quantity» does not.
  const money = (c: number) => filledCells(c).every((x) => /[.,]\d{2}\D*$/.test(x));
  // A currency column is tied to a sum by the sum's own word («Total currency») or by a purchase's word in both.
  const stemOf = (c: number) =>
    header(c)!
      .replace(/amount|kwota|сума/iu, "")
      .trim()
      .toLowerCase();
  const tied = (c: number, code: number) => {
    const name = header(code)!;
    const word = stemOf(c);
    return (
      (word !== "" && name.toLowerCase().includes(word)) || (saysPurchase(header(c)!) && saysPurchase(name))
    );
  };
  // Whole numbers beside a currency column are a sum only where its name repeats theirs («Local», «Local currency»):
  // «Auth code» and «Points» are none.
  const beside = (c: number) => [c - 1, c + 1].some((k) => codes.includes(k) && tied(c, k));
  const sides = input.candidates.filter((c) => {
    const h = header(c);
    if (!ofSide(h) || NO_SIDE.test(h)) return false;
    if (isAmountHeader(h) || saysPurchase(h)) return true;
    return !(codes.length === 1 && c !== sum && NO_SUM.test(h)) && (money(c) || beside(c));
  });
  const others = sides.filter((c) => c !== sum);
  if (codes.length === 0 || others.length === 0 || !sides.includes(sum)) return null;

  const magnitude = (x: string): string | null => {
    const n = numberCell(x);
    const read = n && readNumber({ ...n, negative: false }, decimal);
    return read ? read.value.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") : null;
  };
  const sameSums = (row: readonly string[]) =>
    others.every((c) => {
      const own = magnitude(cell(row, sum));
      return own !== null && magnitude(cell(row, c)) === own;
    });

  if (codes.length === 1) {
    const code = codes[0]!;
    const purchases = sides.filter((c) => saysPurchase(header(c)!));
    if (purchases.length === 0) return null;
    // A sum that prints its own currency leaves the column to the other one.
    const ownCurrency = (c: number) =>
      headerCurrency(header(c)!) !== null ||
      (filledCells(c).length > 0 && filledCells(c).every((x) => amountMark(x) !== null));
    // The chosen sum says its currency itself: the column is not asked, the reading stays.
    if (ownCurrency(sum)) return null;
    const claim = sides.filter((c) => !ownCurrency(c));
    const adjacent = claim.filter((c) => Math.abs(c - code) === 1);
    const placed = claim.length === 1 ? claim[0] : adjacent.length === 1 ? adjacent[0] : undefined;
    const name = header(code)!;
    const charges = sides.filter((c) => !saysPurchase(header(c)!));
    const said = saysPurchase(name) ? purchases : saysAccount(name) ? charges : [];
    // Else the reading's own claim that the column is the purchase's («Сума в валюті операції», «Валюта»).
    const byName = said.length === 1 ? said[0] : named.find((s) => s.code === code && s.purchase)?.at;
    // The reading names the column the charge's: a place beside the purchase does not make it the purchase's.
    const against = purchases.some((c) => c === placed) && named.some((s) => s.code === code && !s.purchase);
    const owner =
      against || (byName !== undefined && placed !== undefined && byName !== placed)
        ? undefined
        : (byName ?? placed);
    const accountSum = isAccountSumHeader(header(sum)!) && !saysPurchase(header(sum)!);
    return {
      column: code,
      proven: (row) =>
        owner === sum ||
        sameSums(row) ||
        // The charge of a row with no purchase's sum has no other side: a column no name gives away is its own.
        (byName === undefined && accountSum && others.every((c) => cell(row, c) === "")),
    };
  }

  // The place: each of the two sums has its currency column right after it, or each right before it — one way only.
  const placings = [1, -1]
    .map((d) => new Map(sides.filter((c) => codes.includes(c + d)).map((c) => [c, c + d])))
    .filter((m) => m.size === 2);
  // A place that gives a sum the column tied by its name to the other one («Debit», «Foreign currency», «Foreign
  // amount», «Currency») contradicts the names, unless that one has its own beside it: nothing is proven.
  const crossed = (m: ReadonlyMap<number, number>) => {
    const settled = (c: number) => m.has(c) && tied(c, m.get(c)!);
    return [...m].some(([c, code]) => !settled(c) && sides.some((x) => !settled(x) && tied(x, code)));
  };
  const placed = placings.length === 1 ? placings[0]!.get(sum) : undefined;
  const against = placed !== undefined && crossed(placings[0]!);
  // The names tell two sides only when each has a currency column of its own.
  // Else each side's own name: the account's sum with the account's only column, a purchase's with a purchase's.
  const own = header(sum)!;
  // A currency column that repeats the sum's own word is its own («Total currency», «Waluta transakcji»).
  const stem = stemOf(sum);
  const echo = stem ? codes.filter((c) => header(c)?.toLowerCase().includes(stem)) : [];
  const fits =
    echo.length === 1
      ? echo
      : saysPurchase(own)
        ? codes.filter((c) => saysPurchase(header(c) ?? ""))
        : isAccountSumHeader(own)
          ? codes.filter((c) => isAccountCurrencyHeader(header(c) ?? ""))
          : [];
  const byName =
    (named.length === 2 ? named.find((s) => s.at === sum)?.code : undefined) ??
    (fits.length === 1 ? fits[0] : undefined);
  const column =
    against || (byName !== undefined && placed !== undefined && byName !== placed)
      ? undefined
      : (byName ?? placed);
  return {
    // Where no column is shown to be the sum's, a row stands only on one code in all of them: any of them says it.
    column: column ?? codes[0],
    proven: (row) => {
      if (column !== undefined) return true;
      const read = codes.map((c) => recognizeCurrency(cell(row, c)));
      const first = read[0]?.status === "code" ? read[0].code : null;
      return first !== null && read.every((r) => r?.status === "code" && r.code === first);
    },
  };
}
