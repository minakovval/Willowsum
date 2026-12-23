/**
 * IMP-02@PoC FR 3, IMP-06@PoC FR 1 (#2341, #2336; owner, 2026-12-22): the amount written is the one charged, in the
 * currency of the account. The header words of a purchase and of the account's side, and the test that tells a converted
 * column from the paid one. Pure; `analysis.ts` passes in its own readings of the cells.
 */
import { headerCurrency, headerUnknownCurrency, recognizeCurrency } from "./currency.ts";
import { normalizeHeaderCell } from "./format.ts";
import { Decimal } from "@willowsum/domain-kernel";

/** The purchase's amount and currency beside the charge. «Operacji» counts only beside the account's column. */
export const PURCHASE_AMOUNT_WORDS: readonly string[] = [
  "orig amount",
  "importe en origen",
  "importe origen",
  "kwota transakcji",
];
export const PURCHASE_CURRENCY_WORDS: readonly string[] = [
  "orig currency",
  "divisa origen",
  "moneda origen",
  "waluta transakcji",
];
export const OPERATION_PURCHASE_AMOUNT_WORDS: readonly string[] = ["kwota operacji"];
export const OPERATION_PURCHASE_CURRENCY_WORDS: readonly string[] = ["waluta operacji"];

export const ACCOUNT_AMOUNT_WORDS: readonly string[] = [
  "kwota na rachunku",
  "kwota w walucie rachunku",
  "importe en la cuenta",
];
export const ACCOUNT_CURRENCY_WORDS: readonly string[] = [
  "payment currency",
  "moneda de la cuenta",
  "divisa de la cuenta",
  "waluta rachunku",
];

/** A name that says the column is a sum or a payment. */
const PAID_WORDS: ReadonlySet<string> = new Set([
  "amount",
  "paid",
  "sum",
  "total",
  "payment",
  "сума",
  "сумма",
  "сплачено",
  "importe",
  "kwota",
]);

const code = (cell: string): string | null => {
  const r = recognizeCurrency(cell);
  return r?.status === "code" ? r.code : null;
};

/** The currency a column's name says its sums are in: as `headerCurrency`, or a code that leads it («USD Amount»). */
export function namedCurrency(header: string): string | null {
  const lead = /^\s*([A-Z]{3})\s+(?=.*\p{Ll})/u.exec(header)?.[1];
  return headerCurrency(header) ?? (lead ? code(lead) : null);
}

export interface ConvertedColumn {
  readonly header: string | null;
  readonly cells: readonly string[];
}

/**
 * The column that is the paid amount when the chosen one (`chosen`, its header naming one currency) is converted: the
 * currency column prints other codes, and exactly one other column can be the amount. It must equal the converted one in
 * size on every row in the header's currency (at least one such row), or — with no such row — be named as a sum or a
 * payment. Null — nothing is proven, and the rows in another currency are asked about (`events.ts`).
 */
export function paidColumn(
  facts: readonly ConvertedColumn[],
  chosen: number,
  currency: number,
  /** Whether a column can be money of the row: a number column that is no balance, fee, rate, code or side. */
  isCandidate: (column: number) => boolean,
  read: (cell: string) => string | null,
): number | null {
  const own = namedCurrency(facts[chosen]!.header ?? "");
  if (own === null) return null;
  const codes = facts[currency]!.cells.map(code);
  if (!codes.some((c) => c !== null && c !== own)) return null;
  const candidates = facts.flatMap((f, j) => {
    const named = f.header && (namedCurrency(f.header) ?? headerUnknownCurrency(f.header));
    return j !== chosen && f.header && !named && isCandidate(j) ? [j] : [];
  });
  if (candidates.length !== 1) return null;
  const paid = candidates[0]!;
  let equal = 0;
  let different = 0;
  codes.forEach((c, row) => {
    if (c !== own) return;
    const a = read(facts[chosen]!.cells[row] ?? "");
    const b = read(facts[paid]!.cells[row] ?? "");
    if (a === null || b === null) return;
    if (new Decimal(a).abs().eq(new Decimal(b).abs())) equal++;
    else different++;
  });
  if (equal + different > 0) return different === 0 ? paid : null;
  const words = normalizeHeaderCell(facts[paid]!.header!).split(" ");
  return words.some((w) => PAID_WORDS.has(w)) ? paid : null;
}
