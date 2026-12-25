/**
 * IMP-02@PoC FR 3, IMP-06@PoC FR 1 (#2341, #2336; owner, 2026-12-22): the amount written is the one charged, in the
 * currency of the account. The header words of a purchase and of the account's side, and the test that tells a converted
 * column from the paid one. Pure; `analysis.ts` passes in its own readings of the cells.
 */
import {
  headerCurrency,
  headerUnknownCurrency,
  recognizeCurrency,
  type CurrencyRecognition,
} from "./currency.ts";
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
const PAID_WORDS: readonly string[] = [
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
];
/** Words that may stand beside them in the name of the paid sum. Any other («Tax Amount») names another sum. */
const PAID_QUALIFIERS: readonly string[] = ["local", "transaction", "currency", "charged", "in", "of", "the"];
/** The same for the account's side. */
const ACCOUNT_QUALIFIERS: readonly string[] = [
  ...PAID_QUALIFIERS,
  ...["account", "card", "billing", "billed", "settled", "settlement", "posted", "booked", "debited"],
  ...["en", "la", "de", "del", "cuenta", "tarjeta", "cargado", "moneda", "divisa"],
  ...["na", "w", "walucie", "rachunku", "karty", "ksiegowania"],
  ...["в", "у", "на", "валюті", "валюте", "рахунку", "счета"],
  ...["картки", "карты", "списання", "платежу", "платежа"],
];

const has = (list: readonly string[], word: string): boolean =>
  list.some((x) => normalizeHeaderCell(x) === word);
/** Whether a header is a sum's name and nothing else: a tax, a commission or a tip is never one. */
const sumNamed = (header: string, qualifiers: readonly string[]): boolean => {
  const words = normalizeHeaderCell(header).split(" ");
  return (
    words.some((w) => has(PAID_WORDS, w)) && words.every((w) => has(PAID_WORDS, w) || has(qualifiers, w))
  );
};
/** A header without the words of a sum and of the account: «Debit amount» → «debit». */
export const withoutSumWords = (header: string): string =>
  normalizeHeaderCell(header)
    .split(" ")
    .filter((w) => !has(PAID_WORDS, w) && !has(ACCOUNT_QUALIFIERS, w))
    .join(" ");
/** The amount charged to the account («Amount», «Kwota na rachunku»), never «Importe comisión». */
export const isAccountSum = (header: string): boolean => sumNamed(header, ACCOUNT_QUALIFIERS);

const code = (cell: string): string | null => {
  const r = recognizeCurrency(cell);
  return r?.status === "code" ? r.code : null;
};

/**
 * The currency a column's name says its sums are in: as `headerCurrency`, or a code that leads it before a sum's word
 * («USD Amount»; «TOP up amount» and «ALL amounts» name none).
 */
export function namedCurrency(header: string): string | null {
  // Linear tests: a lookahead behind `\s+` is quadratic in the header's blanks.
  const lead = /\p{Ll}/u.test(header) ? /^\s*([A-Z]{3})\s+(\p{L}+)/u.exec(header) : null;
  const beforeSum = !!lead && has(PAID_WORDS, normalizeHeaderCell(lead[2]!));
  return headerCurrency(header) ?? (beforeSum ? code(lead[1]!) : null);
}

/** A fee's word right after a code: «EUR Fee»; «ALL fees» names none. */
const FEE_WORDS: ReadonlySet<string> = new Set(
  ["fee", "commission", "комісія", "комиссия", "prowizja", "comisión"].map((w) => normalizeHeaderCell(w)),
);
const HEADER_SYMBOLS = /[$€£¥₴₹]|(?<!\p{L})(?:zł|грн|kr)(?!\p{L})/giu;

/** A dollar sign with its country's letters is one currency («R$», «NT$»), as `CAD$` is. */
const LETTERED_DOLLARS: Readonly<Record<string, string>> = {
  US: "USD",
  R: "BRL",
  NT: "TWD",
  HK: "HKD",
  C: "CAD",
  CA: "CAD",
  A: "AUD",
  AU: "AUD",
  NZ: "NZD",
  S: "SGD",
  SG: "SGD",
  MX: "MXN",
};
/**
 * More currencies that print a sign than the dictionary offers for a cell: a name with the sign does not contradict
 * them («Amount ($)» of pesos).
 */
const ALSO_PRINTED: Readonly<Record<string, readonly string[]>> = {
  $: [
    ...["ARS", "CLP", "COP", "UYU", "DOP", "TWD", "BRL", "CUP", "CVE", "JMD", "TTD", "XCD", "BBD", "BSD"],
    ...["BMD", "BZD", "KYD", "GYD", "SRD", "FJD", "SBD", "BND", "NAD", "LRD"],
  ],
  "£": ["EGP", "LBP", "GIP", "FKP", "SHP", "SYP", "SDG", "SSP"],
};

/** Codes that are English words too: a currency only in brackets or after a comma («Amount ALL» names none). */
const WORD_CODES = "ALL|TOP";
const isWordOnly = (header: string, found: string): boolean =>
  new RegExp(`^(?:${WORD_CODES})$`).test(found) && !new RegExp(`[([,]\\s*${found}(?![A-Z])`).test(header);

/** «Rs» as a header prints it: no mark of the dictionary, several currencies share it. */
export const RUPEES: readonly string[] = ["INR", "PKR", "LKR", "NPR", "MUR", "SCR"];

/** The currencies a header writes by a name or «Rs», not by a code or a symbol («Сума в гривнях»). */
const HEADER_NAMES: readonly (readonly [RegExp, readonly string[]])[] = [
  [/(?<!\p{L})(?:гривн|гривен)\p{L}*/iu, ["UAH"]],
  [/(?<!\p{L})(?:євро|евро)(?!\p{L})/iu, ["EUR"]],
  [/(?<!\p{L})злот\p{L}*/iu, ["PLN"]],
  [/(?<!\p{L})rs(?!\p{L})/iu, RUPEES],
];

/** A code among nothing but a sum's words, in any case of the rest («AMOUNT USD», «Amount USD equiv»). */
function codeAmongSumWords(header: string): string | null {
  const words = header.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const codes = words.filter((w) => /^[A-Z]{3}$/.test(w) && code(w) !== null);
  if (codes.length !== 1) return null;
  const rest = words.filter((w) => w !== codes[0]).map((w) => normalizeHeaderCell(w));
  const sum =
    rest.some((w) => has(PAID_WORDS, w)) &&
    rest.every((w) => has(PAID_WORDS, w) || has(PAID_QUALIFIERS, w) || w.startsWith("equiv"));
  return sum ? code(codes[0]!) : null;
}

/**
 * The currencies a sum's column name lets its sums be in (#2410): its current code, however it is written
 * («Amount_USD», «AMOUNT USD», «CAD$ Amount»), else those its symbols and names all allow («Amount ($)» — every
 * dollar; «Сума в гривнях»). Null — it says nothing. `alsoPrinted` — with the currencies that merely print the sign too
 * (`ALSO_PRINTED`): enough not to contradict a row, not to put a row printed in USD into COP.
 */
export function sumCurrencies(header: string, alsoPrinted = true): readonly string[] | null {
  const plain = header
    .replace(/([A-Z]{3})\$/g, "$1")
    .replace(/(?<!\p{L})([A-Z]{1,2})\$/gu, (sign, letters: string) =>
      Object.hasOwn(LETTERED_DOLLARS, letters) ? ` ${LETTERED_DOLLARS[letters]!} ` : sign,
    )
    .replace(/_/g, " ");
  const written = namedCurrency(plain) ?? codeAmongSumWords(plain);
  if (written !== null && !isWordOnly(plain, written)) return [written];
  const marks: (readonly string[])[] = (header.match(HEADER_SYMBOLS) ?? []).flatMap((m) => {
    const seen = recognizeCurrency(m);
    const codes = seen?.status === "code" ? [seen.code] : seen?.status === "ambiguous" ? seen.candidates : [];
    return codes.length > 0 ? [[...codes, ...((alsoPrinted && ALSO_PRINTED[m]) || [])]] : [];
  });
  // The Seychelles rupee merely prints «Rs» too: an INR row is never put into it.
  for (const [name, codes] of HEADER_NAMES)
    if (name.test(plain))
      marks.push(codes === RUPEES && !alsoPrinted ? codes.filter((c) => c !== "SCR") : codes);
  return marks[0]?.filter((c) => marks.every((codes) => codes.includes(c))) ?? null;
}

/**
 * The codes a header lets its sums be in: `sumCurrencies`, a fee's («EUR Fee») or a code that is no current one
 * («Сума (BGN)»). Null — it says nothing.
 */
export function headerCurrencies(header: string, alsoPrinted = false): readonly string[] | null {
  const plain = header.replace(/([A-Z]{3})\$/g, "$1");
  const lead = /\p{Ll}/u.test(plain) ? /^\s*([A-Z]{3})\s+(\p{L}+)/u.exec(plain) : null;
  const fee = lead && FEE_WORDS.has(normalizeHeaderCell(lead[2]!)) ? code(lead[1]!) : null;
  if (fee !== null) return [fee];
  const unknown = headerUnknownCurrency(plain);
  return unknown !== null ? [unknown] : sumCurrencies(header, alsoPrinted);
}

/** Marks of «no currency» in a purchase's column: a short number, or letters that are no currency's name. */
const NO_CURRENCY = /^(?:\d{1,2}|n\/?a|n\.\s?a\.?|none|null|nil|немає|нет)$/iu;

/**
 * The currencies a purchase can be in, by its mark (`text`) and how it was read: its code; those its sign is printed for,
 * as a header's sign is taken (`sumCurrencies`: «$» of pesos, «£» of Egypt); a currency's name («гривня»); none the
 * engine holds for an unknown one («BGN»); null — the cell names no currency at all (empty, «—», «N/A»).
 */
export function purchaseCurrencies(text: string, read: CurrencyRecognition | null): readonly string[] | null {
  if (read === null) return null;
  if (read.status === "code" && read.via !== "symbol") return [read.code];
  const printed = sumCurrencies(text) ?? [];
  if (read.status === "code") return printed.includes(read.code) ? printed : [read.code];
  if (read.status === "ambiguous") return [...new Set([...read.candidates, ...printed])];
  if (printed.length > 0) return printed;
  const named = recognizeCurrency(text, { legacy: true });
  if (named?.status === "code" && (named.via === "name" || named.via === "renamed")) return [named.code];
  return /[\p{L}\p{Sc}\p{N}]/u.test(read.mark) && !NO_CURRENCY.test(read.mark) ? [] : null;
}

export interface ConvertedColumn {
  readonly header: string | null;
  readonly cells: readonly string[];
}

/**
 * The column that is the paid amount when the chosen one (`chosen`, its header naming one currency) is converted: the
 * currency column prints other codes, and exactly one other column can be the amount. It must equal the converted one in
 * size on every row in the header's currency (a zero proves nothing), or — with no such row — be named only as a sum or
 * a payment. A column that is empty where the converted one is not, or that lost its minus, is never taken. Null —
 * nothing is proven, and the rows in another currency are asked about (`events.ts`).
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
  const sum = (column: number, row: number) => {
    const value = read(facts[column]!.cells[row] ?? "");
    return value === null ? null : new Decimal(value);
  };
  const sums = codes.map((c, row) => ({ own: c === own, a: sum(chosen, row), b: sum(paid, row) }));
  // The rows the converted column reads would lose their amount.
  if (sums.some(({ a, b }) => a !== null && b === null)) return null;
  // «8.34» beside «-6.16»: the paid column does not tell an expense from an income.
  const signed = sums.some(({ a }) => a?.lt(0));
  if (signed && sums.some(({ a, b }) => a && b && !a.isZero() && !b.isZero() && a.lt(0) !== b.lt(0)))
    return null;
  const proof = sums.filter((r) => r.own && r.a && r.b && !(r.a.isZero() && r.b.isZero()));
  if (proof.length > 0) return proof.every(({ a, b }) => a!.abs().eq(b!.abs())) ? paid : null;
  return sumNamed(facts[paid]!.header!, PAID_QUALIFIERS) ? paid : null;
}
