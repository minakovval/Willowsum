import type { Institution } from "./detect.ts";
import { preambleRows, repeatsHeader } from "./format.ts";
import { currencyInfo, Decimal as KernelDecimal, isCurrencyCode } from "@willowsum/domain-kernel";
import type { ParseRules } from "./rules.ts";
import { accountCurrencies } from "./account-currency.ts";
import { operationMark } from "./operation-mark.ts";
import {
  IN_VALUES,
  isCardAmountHeader,
  isPaymentAmountHeader,
  OUT_VALUES,
  type Role,
  type StatementAnalysis,
} from "./analysis.ts";
import { partsDate } from "./date-parts.ts";
import {
  amountMark,
  headerCurrency,
  headerUnknownCurrency,
  ibanCountry,
  recognizeCurrency,
  type CurrencyHints,
} from "./currency.ts";
import { purchaseCurrencies, sumCurrencies } from "./debited.ts";
import type { CalendarName } from "./calendars.ts";
import { isTradeJournal } from "./detect.ts";
import {
  couldBeFraction,
  holdsNoSum,
  dateCell,
  isAmbiguousInteger,
  isCalendarAmbiguous,
  numberCell,
  isCompactDateColumn,
  readDateIn,
  readNumber,
  takesThreeDecimals,
  type DecimalSeparator,
} from "./values.ts";

/**
 * A cell of up to 64 characters (`VALUE_CELL_CHARS`) is below 1e64 with at most 18 decimals: the kernel's precision
 * (60 significant digits) would round «credit − debit» of such cells. The rows are read exactly (security review of
 * #632).
 */
const Decimal = KernelDecimal.clone({ precision: 120 });
type Decimal = InstanceType<typeof Decimal>;

/**
 * A statement's rows read into events with legs (IMP-02@PoC FR 3–5, FR 8–12; wave 2 row 41 part 2), under the
 * engine's decisions on the table (`analyzeTable`). Each row is one event: its main leg (the signed amount in the
 * row's currency — the account's wallet, FR 2) and a separate fee leg (the fee charged, positive; ledger's `legs`
 * event), the original amount and currency, the bank's rate, the value date and the bank's description as printed
 * (FR 4). What the engine is unsure of is flagged for the user, never guessed: an ambiguous or unknown currency, a
 * currency the account does not hold, a precision the currency does not have, a rate that does not match. Amounts
 * are decimal text, never a float (FR 6); the engine never converts an amount (FR 10). Pure and deterministic.
 */
export const EVENT_LIMITS = {
  /** Characters of the description, the counterparty and the reference carried out of the worker. */
  textChars: 2000,
  /**
   * #696: code points of the first description column carried as the legacy key (`legacyDescription`): an imported
   * transaction kept at most 1 000 of its description, and the worker's answer stays within its bound.
   */
  legacyChars: 1000,
  /** What joins the row's description columns (FR 4: «Concepto · Movimiento · Observaciones»). */
  descriptionJoin: " · ",
  /** The rate check's relative tolerance (FR 12): 0.5 %. */
  rateTolerance: "0.005",
} as const;

export type EventFlag =
  /** FR 3, AC4: a single-currency account and a row in another currency. */
  | "currency-not-in-account"
  /** FR 9, AC12, EC1: a symbol several currencies print, with no recipe symbol and no IBAN country. */
  | "currency-ambiguous"
  /** FR 9, FR 10, AC8: a local name or a code that is not a current ISO code. */
  | "currency-unknown"
  /** FR 10, AC8 (PoC v2): a code withdrawn from ISO 4217 on the row's date, kept as printed; the successor is in `currencyMark`. */
  | "currency-withdrawn"
  /** No currency in the row, the column, the header or the account. */
  | "currency-missing"
  /** FR 11, AC9: more decimals than the fiat currency has. */
  | "precision-exceeds-currency"
  /** FR 12, AC6: original amount × rate is not the settled amount. */
  | "rate-mismatch"
  /** FR 12: the rate is the other way round (settled × rate = original). */
  | "rate-inverted"
  /** IMP-06 FR 8: the row's sign is not told — an indicator the engine does not know, a minus where the sign comes from elsewhere. */
  | "sign-unclear"
  | "amount-unreadable"
  /** FR 5: the fee cell holds something that is not a number (and not the bank's «—» for none): never dropped silently. */
  | "fee-unreadable"
  /** FR 5 (#703): the balances break and their unbroken links do not tell whether the amounts include the fees. */
  | "fee-basis-unknown"
  | "date-unreadable"
  /** IMP-08@main-flows FR 3: with `date-unreadable` — the row has no date at all (the date cell and the day, month and year cells are empty), not a date the engine does not recognise. */
  | "date-empty"
  /** IMP-06 FR 10, AC10: the year is more than 2 past the current one; the date's confidence is at most 0.5. */
  | "year-implausible"
  /** IMP-06 v2 FR 10: the date was printed in another calendar (Buddhist, Persian, Minguo, a Japanese era, CJK, Korean, Vietnamese words) and is converted. */
  | "calendar-converted"
  /** IMP-06 v2 FR 10, AC10: the date is Hijri, converted by the Umm al-Qura table or the tabular calendar; the row goes to review. */
  | "calendar-hijri"
  /** IMP-06 v2 FR 10: the year is Persian or Hijri and the file's locale does not tell which: not converted, the date is unreadable. */
  | "calendar-ambiguous"
  /** IMP-06 v2 FR 13, AC12: the file is a journal or table of trades, not a statement of money movements; confidence at most 0.45. */
  | "not-cash-movement"
  /** A text over `EVENT_LIMITS.textChars` came out cut. */
  | "text-cut";

/** A leg (FR 5): a signed quantity of a currency or an asset. The fee leg's amount is the fee charged (positive). */
export interface EventLeg {
  readonly amount: string;
  /** Null — the currency is not settled (a flag says why). */
  readonly currency: string | null;
}

/** A row is read when it has a date and an amount: what a count of a file's transactions counts. */
export const isReadRow = (e: Pick<StatementEvent, "date" | "legs">): boolean =>
  e.date !== null && e.legs.length > 0;

/** IMP-05@main-flows: what a column of no role holds on a row whose amount cell is empty. */
export interface EventFiller {
  /** The column, from 1, and its header as printed. */
  readonly column: number;
  readonly header: string;
  /** Signed by the file's own rule for the amount; as printed where the file says no more. */
  readonly amount: string;
  /** The column's own print does not say the direction: the sign is for the person to confirm. */
  readonly unsure?: true;
  /** The codes a currency mark printed in the cell allows: a filled amount is never in another one. */
  readonly printed?: readonly string[];
}

export interface StatementEvent {
  /** The row of the file, from 1. */
  readonly row: number;
  readonly date: string | null;
  readonly valueDate: string | null;
  /** IMP-06 FR 10: 0.5 for a date with an implausible year; absent otherwise. */
  readonly dateConfidence?: number;
  /** IMP-06 v2 FR 13: 0.45 for a row of a trade journal («не виписка руху коштів»); absent otherwise. */
  readonly confidence?: number;
  /** The account's wallet: the currency the row is settled in (FR 2). */
  readonly currency: string | null;
  /** The main legs: one per row in a statement (FR 5). */
  readonly legs: readonly EventLeg[];
  readonly fee: EventLeg | null;
  /**
   * FR 5 (#698 owner report): with a fee, whether the main leg already includes it — the account moved by the main leg
   * (monobank's «Сума в валюті картки»), or by the main leg less the fee. Set for the file by `readFeeBasis`; absent
   * without a fee, and in a parse sealed before it was read.
   */
  readonly feeIncluded?: boolean;
  /** The balance after the row as printed (IMP-05@PoC FR 1 «ланцюжок залишків»), decimal text; null — no balance. */
  readonly balance: string | null;
  /** The original amount and currency (FR 4), before the bank's rate; null — the row has none. */
  readonly original: EventLeg | null;
  /** The bank's rate (FR 4, FR 12). */
  readonly rate: string | null;
  /** The bank's description as printed (FR 4); the merchant comes from it. */
  readonly description: string | null;
  /**
   * #696 (IMP-04 FR 1): the first description column's cell alone, as the description was before the columns were
   * joined (at most `EVENT_LIMITS.legacyChars` code points): the duplicate key of a statement imported before. Null —
   * the description is that cell; absent in a parse sealed before it was kept.
   */
  readonly legacyDescription?: string | null;
  /**
   * IMP-18@import FR 4: the stable identifier of the operation, of a format that has one (FITID, the bank's reference of
   * CAMT and MT940, the identifier in JSON). No reader of this release gives it; a CSV «reference» column is not one.
   * A service word for «no reference» (MT940 `NONREF`, CAMT `NOTPROVIDED`) is not an identifier: a reader gives null
   * (`operationKey` of duplicate-matching drops these two too).
   */
  readonly operationId?: string | null;
  readonly counterparty: string | null;
  readonly reference: string | null;
  /** BUD-01 FR 4: the bank's own category of the row as printed (cut like the texts); null — none. */
  readonly bankCategory?: string | null;
  /** BUD-01 FR 4: the merchant category code, four digits; null — none or not a code. */
  readonly mcc?: string | null;
  /**
   * BUD-01@main-flows FR 4, IMP-08@main-flows FR 9 (G6 part 2): what the user's own columns of a table print for the row,
   * as printed (cut like the texts; null — an empty cell). Present (also as null) only when the file has such a column
   * and was not imported «як виписка» (`StatementOptions.userCells`); absent — the file has none, or it is a statement.
   * `transferMark` is only carried here: its pairing is G6 part 3.
   */
  readonly category?: string | null;
  readonly subcategory?: string | null;
  readonly transferMark?: string | null;
  /** IMP-14@main-flows FR 1: the user's own «теги» column as printed, same rules as `category`. */
  readonly tags?: string | null;
  /** IMP-09@main-flows FR 2: the column the recipe gave the role «нотатка», as printed, same rules as `category`. */
  readonly note?: string | null;
  /**
   * IMP-01 FR 16: the bank's status of the row when it says the operation is still «в обробці» (`processing`) or
   * «невдалий» (`failed`); null or absent — none. Informational: it blocks nothing and flags nothing.
   */
  readonly bankStatus?: "processing" | "failed" | null;
  /** What the user decides on an ambiguous or unknown currency: the mark as printed and the candidates. */
  readonly currencyMark: { readonly text: string; readonly candidates: readonly string[] } | null;
  /**
   * The row's currency cell is empty, its amount is not the card column's and nothing else names its currency — or the
   * amount's header and the row's currency contradict each other (`currency-ambiguous`): the apply never gives it the
   * account's one. Absent — it is not so.
   */
  readonly currencyAbsent?: true;
  /**
   * The currency is not settled, and this is the one code the file names for the account (or for a purchase of the
   * amount's size beside it): never another one's.
   */
  readonly currencyNamed?: string;
  /**
   * The only currencies the row may be lent: those of a purchase of the amount's size whose sign or code settles on none
   * («$45.00»; empty for «BGN»), narrowed by the import's reading to the ones the columns' names allow.
   */
  readonly currencyOneOf?: readonly string[];
  /** Set by the import's reading only: the currencies the columns' names alone allow, whatever the purchase is in. */
  readonly currencyHeaded?: readonly string[];
  /**
   * The row prints no card amount and the account's currency is not known: its amount and currency are the
   * operation's. Such a row never tells the account's currency.
   */
  readonly currencyOfOperation?: true;
  /** #2391: the amount was read from the operation's amount (no card amount): a question is about that cell. */
  readonly amountFromOperation?: true;
  /**
   * The codes the marks printed in the row's own amount and fee cells («-48.00 EUR», «$48.00») all allow; empty — the
   * marks contradict each other. Absent — no such mark. A chosen account currency outside them is never the row's.
   */
  readonly currencyPrinted?: readonly string[];
  readonly flags: readonly EventFlag[];
  /** IMP-05@main-flows: only on a row whose amount cells are empty, and only columns that read as a number there. */
  readonly fillers?: readonly EventFiller[];
  /**
   * IMP-15@main-flows FR 1 (G2 part 2): the key (`a0`, `a1`…, `FileAccount.key`) of the account the row belongs to in a
   * file with several; absent — the file has one account, or the row is in none (an account column left empty).
   */
  readonly account?: string;
}

export interface StatementOptions {
  /** The account the statement is for (FR 2, FR 3): its currencies; a single-currency account takes only its own. */
  readonly account?: {
    readonly currencies: readonly string[];
    readonly multiCurrency: boolean;
    /** The account's kind (accounts' `ACCOUNT_KINDS`): a «credit-card» is a card feature of IMP-05@PoC FR 5, FR 6. */
    readonly kind?: string;
  };
  /** The recipe's symbol dictionary (IMP-06 FR 1 `numbers.currencySymbols`). */
  readonly currencySymbols?: Readonly<Record<string, string>>;
  /** The country of the account's IBAN, when the caller knows it; else the IBAN in the file's preamble. */
  readonly country?: string;
  /** The lines that tell about the file, when the caller has them; default `preambleRows` of the table. */
  readonly preamble?: readonly (readonly string[])[];
  /**
   * IMP-08@PoC FR 2 (row 230): the directory of banks the statement's own bank is looked up in (accounts' NBU
   * directory); none — no bank is detected.
   */
  readonly institutions?: readonly Institution[];
  /**
   * BUD-21@PoC FR 2, IMP-08@PoC FR 17 (row 243): «імпортувати як виписку» for a file that looks like a history file —
   * the columns of the user's own analysis (category, subcategory, transfer mark, tags) are not read.
   */
  readonly userColumns?: "ignore";
  /**
   * BUD-01@main-flows FR 4 (G6 part 2): the user's own columns (`userAnalysisColumns`) of a file that is not imported as
   * a statement — their cells go to `StatementEvent.category`, `subcategory` and `transferMark`.
   */
  readonly userCells?: readonly { readonly column: number; readonly role: string }[];
  /** IMP-06 FR 9, FR 10: today's date (YYYY-MM-DD) from the server — the engine reads no clock. Without it years are not judged. */
  readonly today?: string;
  /** IMP-06 FR 1 `dates.baseYear`: the year a two-digit year is read near (the latest year up to base + 2); default today's. */
  readonly baseYear?: number;
  /** IMP-06 v2 FR 10, FR 11: the file's locale (a BCP 47 tag): settles a Persian or Hijri year and thousands against fractions. */
  readonly locale?: string;
  /** IMP-06 FR 1 `sign.outValues` / `inValues` (lower case): the indicator column's words, instead of the engine's. */
  readonly signValues?: { readonly out: readonly string[]; readonly in: readonly string[] };
  /** IMP-06 FR 1 `currency.mode` «fixed» (or a code found in a row): the currency of every row. */
  readonly fixedCurrency?: string;
  /** BUD-21@PoC AC41: a history file's rows take their currency column's code, whatever the amount's header names. */
  readonly history?: boolean;
  /** IMP-02@import FR 9, FR 10 (feature flag `import.legacy-currencies`): local currency names, withdrawn codes marked. */
  readonly legacyCurrencies?: boolean;
  /** IMP-06 FR 4–6: the recipe's rules over the engine's decisions (applied in `parseStatement`; `readEvents` ignores them). */
  readonly rules?: ParseRules;
}

export interface StatementEvents {
  readonly events: readonly StatementEvent[];
  /** The currencies of the settled rows, sorted: the wallets the batch fills (FR 1, FR 2). */
  readonly currencies: readonly string[];
  /**
   * The accounts (`a0`…; "" — the file's one account) whose currency was told by the equal card and operation amounts:
   * an assumption the person sees and can change. Absent — none.
   */
  readonly derivedCurrencies?: readonly string[];
  /** The decimal mark of the operation's amount column, where its own pairs prove it (#2446); absent — none. */
  readonly operationMark?: DecimalSeparator;
  /** The operation's amount column prints its cells as the card's one does (#2446). */
  readonly operationAsCard?: boolean;
  /** The marks of the operation's cells like «-8.400» to ask about though the file's mark is proven (#2471). */
  readonly operationDoubt?: readonly DecimalSeparator[];
  /** The country an ambiguous symbol was read by, and where it came from. Never the IBAN itself. */
  readonly country: { readonly code: string; readonly from: "options" | "file" } | null;
}

/** What a fee cell prints for «no fee» (monobank, #694). */
const FEE_NONE: ReadonlySet<string> = new Set(["—", "–", "-"]);

const filled = (row: readonly string[]): number => row.filter((c) => c.trim() !== "").length;

interface Amount {
  readonly value: Decimal;
  /** Decimals as printed. */
  readonly scale: number;
}

const scaleOf = (text: string): number => (text.includes(".") ? text.length - text.indexOf(".") - 1 : 0);

/** BUD-01 FR 4: a merchant category code is one to four digits (ISO 18245), kept as four; anything else is none. */
const mccOf = (cell: string): string | null => {
  const t = cell.trim();
  return /^\d{1,4}$/.test(t) ? t.padStart(4, "0") : null;
};

const PROCESSING_WORDS = ["в обробці", "обробляється", "очікує", "pending", "processing", "in progress"];
const FAILED_WORDS = [
  "невдала",
  "невдалий",
  "невдача",
  "відхилена",
  "відхилено",
  "failed",
  "declined",
  "rejected",
  // #1125: a reverted or cancelled payment moved no money (Revolut's REVERTED; IMP-01 FR 16 «невдалий»).
  "скасовано",
  "скасована",
  "reverted",
  "cancelled",
  "canceled",
];

/** IMP-01 FR 16: the bank's status cell as a mark; a done or unknown status is none (no guess). */
const bankStatusOf = (cell: string): "processing" | "failed" | null => {
  const t = cell.normalize("NFC").trim().toLocaleLowerCase("uk").replace(/\s+/gu, " ");
  if (PROCESSING_WORDS.includes(t)) return "processing";
  return FAILED_WORDS.includes(t) ? "failed" : null;
};

/** A plain decimal text with the printed scale; a zero carries no sign. */
const text = (a: Amount): string => (a.value.isZero() ? new Decimal("0") : a.value).toFixed(a.scale);

/** A header cut at 80 characters: a number the cut would split is left out whole, so its mask still finds it. */
const shortHeader = (header: string): string =>
  header.length <= 80
    ? header
    : header
        .slice(0, 80)
        .replace(/\p{Cs}/gu, "\uFFFD")
        .replace(/[A-Z]{0,2}\d[\dA-Z\s.*•-]*$/i, "");

export function readEvents(
  rows: readonly (readonly string[])[],
  headerRow: number | null,
  firstRow: number,
  analysis: StatementAnalysis,
  options: StatementOptions = {},
  /** 0-based rows that are not operations: the statement's own figures («Разом», «Кінцевий залишок»; IMP-05 FR 1). */
  exclude: ReadonlySet<number> = new Set(),
  /** The account key of each row in a file with several (`readFileAccounts().byRow`, by the row's 0-based index). */
  accounts: ReadonlyMap<number, string> = new Map(),
): StatementEvents {
  const column = (role: Role): number =>
    analysis.columns.find((c) => c.role.chosen.value === role)?.column ?? 0;
  const at = (row: readonly string[], role: Role): string => {
    const c = column(role);
    return c > 0 ? (row[c - 1] ?? "") : "";
  };
  // FR 4 (S-047): every description column of the row (its other text columns, its notes), in the file's order.
  // G6 part 2: the user's own columns, by role; a role the file has not is left out of the event.
  const userColumn = (role: string): number | null =>
    options.userCells?.find((c) => c.role === role)?.column ?? null;
  const userCells = (row: readonly string[], cut: (cell: string) => string | null) => {
    const out: {
      category?: string | null;
      subcategory?: string | null;
      transferMark?: string | null;
      tags?: string | null;
      note?: string | null;
    } = {};
    for (const [key, role] of [
      ["category", "category"],
      ["subcategory", "subcategory"],
      ["transferMark", "transfer-flag"],
      ["tags", "tags"],
      ["note", "note"],
    ] as const) {
      const c = userColumn(role);
      if (c !== null) out[key] = cut(row[c - 1] ?? "");
    }
    return out;
  };
  // A column the person fills an empty amount from: one of no role, the user's own analysis columns aside.
  const userOwn = new Set(
    (["category", "subcategory", "transfer-flag", "tags", "note"] as const).map((role) => userColumn(role)),
  );
  const spare = analysis.columns
    .filter((c) => c.role.chosen.value === "ignore" && c.column > 0 && !userOwn.has(c.column))
    .map((c) => ({ column: c.column, header: shortHeader(c.header ?? "") }))
    .sort((a, b) => a.column - b.column);
  const signsOfColumn = new Map<number, boolean>();
  /** The column prints money both ways itself: only then is its own sign a direction. */
  const printsBothSigns = (column: number): boolean => {
    let both = signsOfColumn.get(column);
    if (both === undefined) {
      const values = valued.flatMap(({ r }) => amountOf(r[column - 1] ?? "")?.value ?? []);
      both =
        values.some((v) => v.isNegative() && !v.isZero()) &&
        values.some((v) => !v.isNegative() && !v.isZero());
      signsOfColumn.set(column, both);
    }
    return both;
  };
  const fillersOf = (r: readonly string[], rowHints: CurrencyHints): EventFiller[] =>
    // Eight at most: a parse's answer is bounded in characters (#627).
    spare
      .flatMap(({ column, header }) => {
        // The day, month and year of the date are read, not spare.
        if (parts?.includes(column)) return [];
        const cell = r[column - 1] ?? "";
        const read = amountOf(cell);
        if (!read) return [];
        // #2278: a number that may be a fraction or a thousand in an unproven file is not offered.
        if (analysis.unprovenDecimal !== undefined && couldBeFraction(cell.trim(), analysis.unprovenDecimal))
          return [];
        const word = indicator > 0 ? (r[indicator - 1] ?? "").trim().toLowerCase() : "";
        const out = outWords.has(word);
        const said = sign === "indicator" && (out || inWords.has(word)) && !read.value.isNegative();
        const value = said
          ? out
            ? read.value.negated()
            : read.value
          : sign === "invert"
            ? read.value.negated()
            : read.value;
        const mark = amountMark(cell);
        const seen = mark ? recognizeCurrency(mark, rowHints) : null;
        return [
          {
            column,
            header,
            amount: text({ value, scale: read.scale }),
            ...(said || (sign !== "indicator" && printsBothSigns(column)) ? {} : { unsure: true as const }),
            ...(seen
              ? {
                  printed:
                    seen.status === "code"
                      ? [seen.code]
                      : seen.status === "ambiguous"
                        ? seen.candidates
                        : [seen.mark.toUpperCase()],
                }
              : {}),
          },
        ];
      })
      .slice(0, 8);
  const descriptionColumns = analysis.columns
    .filter((c) => c.role.chosen.value === "description" && c.column > 0)
    .map((c) => c.column)
    .sort((a, b) => a - b);
  /**
   * The bank's description of a row: one filled column — its cell as printed; several — their values trimmed and joined
   * with « · », an empty value and a repeat left out. Built only up to past the bound (`cut` flags and cuts it).
   */
  const descriptionOf = (row: readonly string[]): string => {
    const cells: string[] = [];
    let length = 0;
    for (const c of descriptionColumns) {
      const cell = row[c - 1] ?? "";
      const value = cell.trim();
      if (value === "" || cells.some((p) => p.trim() === value)) continue;
      cells.push(cell);
      length += value.length + EVENT_LIMITS.descriptionJoin.length;
      if (length > EVENT_LIMITS.textChars) break;
    }
    return cells.length === 1 ? cells[0]! : cells.map((p) => p.trim()).join(EVENT_LIMITS.descriptionJoin);
  };
  /**
   * #696: the first description column's cell when the description is not that cell (several columns joined), at most
   * `legacyChars` code points (the transaction kept no more of it); null — the same as the description, or empty.
   */
  const legacyOf = (row: readonly string[], description: string): string | null => {
    const first = descriptionColumns[0];
    const cell = first === undefined ? "" : (row[first - 1] ?? "");
    if (cell.trim() === "" || cell === description) return null;
    return [...cell].slice(0, EVENT_LIMITS.legacyChars).join("");
  };
  const decimal: DecimalSeparator = analysis.numbers?.chosen.value.decimalSeparator ?? ",";
  const order = analysis.dates?.chosen.value.order ?? null;
  const sign = analysis.sign?.chosen.value ?? "as-printed";
  const indicator = analysis.sign?.evidence.find((e) => e.code === "indicator-column")?.column ?? 0;
  const outWords: ReadonlySet<string> = options.signValues ? new Set(options.signValues.out) : OUT_VALUES;
  const inWords: ReadonlySet<string> = options.signValues ? new Set(options.signValues.in) : IN_VALUES;
  const from = headerRow === null ? firstRow : headerRow + 1;
  const preamble = options.preamble ?? preambleRows(rows, firstRow, headerRow);
  const fileCountry = ibanCountry(preamble);
  const country = options.country
    ? { code: options.country.toUpperCase(), from: "options" as const }
    : fileCountry
      ? { code: fileCountry, from: "file" as const }
      : null;
  const hints: CurrencyHints = {
    ...(options.currencySymbols ? { symbols: options.currencySymbols } : {}),
    country: country?.code ?? null,
    ...(options.legacyCurrencies ? { legacy: true } : {}),
  };
  const data = rows
    .map((r, i) => ({ r, i }))
    .filter(({ r, i }) => i >= from && filled(r) >= 2 && !exclude.has(i));

  // A header repeated below is an event with nothing read, but no value of a column (`repeatsHeader`).
  const header = headerRow === null ? null : (rows[headerRow] ?? []);
  const valued = header === null ? data : data.filter(({ r }) => !repeatsHeader(r, header));

  const amountOf = (cell: string, mark: DecimalSeparator = decimal): Amount | null => {
    if (cell.trim() === "") return null;
    const n = numberCell(cell);
    const read = n ? readNumber(n, mark) : null;
    return read ? { value: new Decimal(read.value), scale: scaleOf(read.value) } : null;
  };
  /** An amount that moved (#2278): its own decimal mark, where the balances proved one for three decimals. */
  const movedOf = (cell: string, currency: string | null): Amount | null =>
    amountOf(cell, takesThreeDecimals(currency) ? (analysis.amountDecimal ?? decimal) : decimal);
  const todayYear =
    options.today && /^\d{4}-\d{2}-\d{2}$/.test(options.today) ? Number(options.today.slice(0, 4)) : null;
  const baseYear = options.baseYear ?? todayYear;
  const locale = options.locale;
  // «20260301» is read only in a date column that is printed so as a whole.
  const compactColumns = new Set(
    (["date", "value-date"] as const)
      .map(column)
      .filter((c) => c > 0 && isCompactDateColumn(valued.map(({ r }) => r[c - 1] ?? ""))),
  );
  const dateRead = (
    cell: string,
    compact: boolean,
  ): { iso: string | null; calendar: CalendarName | null; ambiguous: boolean } => {
    let d = cell.trim() === "" || order === null ? null : dateCell(cell, { compact });
    if (!d || !order) return { iso: null, calendar: null, ambiguous: false };
    // FR 10: a two-digit year is read in a window ending 2 years after the base year.
    // A month printed by name has its parts as day, month, year under every order.
    const at = order === "ymd" && !d.named ? 0 : 2;
    if (baseYear !== null && d.parts[at].length === 2 && d.calendar === undefined) {
      const top = baseYear + 2;
      let year = Math.floor(top / 100) * 100 + Number(d.parts[at]);
      if (year > top) year -= 100;
      const parts = [...d.parts] as [string, string, string];
      parts[at] = String(year);
      d = { ...d, parts };
    }
    const read = readDateIn(d, order, locale);
    return {
      iso: read?.iso ?? null,
      calendar: read?.calendar ?? null,
      ambiguous: read === null && isCalendarAmbiguous(d, locale),
    };
  };
  const dateIn = (r: readonly string[], role: "date" | "value-date") =>
    dateRead(at(r, role), compactColumns.has(column(role)));
  const parts = analysis.dateParts?.columns ?? null;
  // EC3: a currency column with one currency fills its empty cells with it, the confidence unchanged.
  const currencyColumn = column("currency");
  // Only a column that holds nothing else: beside an unknown or ambiguous mark, or a second code, an empty cell is
  // not settled (FR 10: never guessed).
  const columnCodes = new Set<string>();
  let columnOther = false;
  if (currencyColumn > 0)
    for (const { r } of valued) {
      const rec = recognizeCurrency(r[currencyColumn - 1] ?? "", hints);
      if (rec?.status === "code") columnCodes.add(rec.code);
      else if (rec) columnOther = true;
    }
  const columnCode = columnCodes.size === 1 && !columnOther ? [...columnCodes][0]! : null;
  const columnMixed = columnCodes.size > 1 || columnOther;
  const fileCode = analysis.currency.mode === "file" ? analysis.currency.code : null;
  // FR 10: an amount header that names a code the engine does not hold («Сума (BGN)») is «невідома валюта» for its
  // rows — the account's currency is never lent to them.
  const headerCells = headerRow === null ? [] : (rows[headerRow] ?? []);
  const tradeJournal = isTradeJournal(headerCells);
  const account = options.account;
  // The caller's account currency is checked like a file's: a code the kernel does not hold is no currency. In a file
  // with several accounts it is one of them only: the review lends it to that one's rows.
  const accountCode =
    accounts.size === 0 &&
    account &&
    !account.multiCurrency &&
    account.currencies.length === 1 &&
    isCurrencyCode(account.currencies[0]!)
      ? account.currencies[0]!
      : null;

  // A card amount beside the operation's amount and currency: the account's currency is told for each account apart.
  // IMP-05@PoC AC 9: where no row of the file has a card amount, none is told by it — every row is asked about, the
  // operation's amount never stands in for the charge.
  const cardPair =
    column("amount") > 0 &&
    column("original-amount") > 0 &&
    column("original-currency") > 0 &&
    [isCardAmountHeader, isPaymentAmountHeader].some((is) => is(headerCells[column("amount") - 1] ?? null)) &&
    valued.some(({ r }) => numberCell(at(r, "amount")) !== null);
  // A card amount's header speaks for the card whatever one currency the operations are in; a sign several currencies
  // print («($)») names none of them, one a single currency prints («(€)») is that currency's.
  const amountHeader = (headerCells[column("amount") - 1] ?? "").trim();
  const symbol = cardPair ? (/[([]\s*([$€£¥₴₹])\s*[)\]]/.exec(amountHeader)?.[1] ?? null) : null;
  const symbolled = symbol === null ? null : recognizeCurrency(symbol, hints);
  const headerCode = symbolled?.status === "code" ? symbolled.code : headerCurrency(amountHeader);
  const headerMark = cardPair
    ? (headerUnknownCurrency(amountHeader) ?? (symbolled && symbolled.status !== "code" ? symbol : null))
    : fileCode !== null
      ? null
      : ((["amount", "debit", "credit", "balance"] as const)
          .map((role) => headerUnknownCurrency((headerCells[column(role) - 1] ?? "").trim()))
          .find((m) => m !== null) ?? null);
  const currencies = cardPair
    ? accountCurrencies(
        // A header repeated below prints no currency: its title is no mark of the card currency column.
        valued.map(({ r, i }) => {
          const card = amountOf(at(r, "amount"));
          const operation = amountOf(at(r, "original-amount"));
          const codeOf = (rec: ReturnType<typeof recognizeCurrency>): string | null =>
            rec?.status === "code" ? rec.code : null;
          const own =
            recognizeCurrency(currencyColumn > 0 ? (r[currencyColumn - 1] ?? "") : "", hints) ??
            recognizeCurrency(amountMark(at(r, "amount")) ?? "", hints);
          const equal =
            !!card && !!operation && !card.value.isZero() && card.value.abs().eq(operation.value.abs());
          return {
            account: accounts.get(i) ?? "",
            card: card !== null,
            equalIn: equal ? codeOf(recognizeCurrency(at(r, "original-currency"), hints)) : null,
            printed: codeOf(own),
            // «Card amount (BGN)»: the header's mark is every row's that prints none itself.
            unclear: own ? own.status !== "code" : headerMark !== null,
          };
        }),
        headerCode,
        accountCode,
      )
    : null;

  // #2446, #2471: the operation's amounts are written their own way where their cells or their pairs show it.
  const written = cardPair
    ? operationMark(
        data.flatMap(({ r, i }) => {
          const card = amountOf(at(r, "amount"));
          const operation = recognizeCurrency(at(r, "original-currency"), hints);
          const told = currencies?.get(accounts.get(i) ?? "")?.code ?? null;
          return card && (told === null || (operation?.status === "code" && operation.code === told))
            ? [{ card: at(r, "amount"), sum: card.value.toFixed(), operation: at(r, "original-amount") }]
            : [];
        }),
        data.map(({ r }) => at(r, "original-amount")),
        decimal,
      )
    : { mark: null, asCard: false, doubt: [] };
  // The person's number format answers a doubt no evidence speaks to — not one where the column itself disagrees with the
  // file (both marks in doubt). `ambiguousIntegers` settles no proven file (`applyRules`), so it answers nothing here.
  const formatChosen = options.rules?.numbers?.decimalSeparator !== undefined && written.doubt.length === 1;
  const opMark = written.mark;
  /** An operation's amount under its column's proven mark: the zeros past the currency's decimals are no decimals. */
  const operationOf = (cell: string, currency: string | null, mark = opMark): Amount | null => {
    const n = mark === null ? null : numberCell(cell);
    if (!n || !isAmbiguousInteger(n)) return null;
    const read = amountOf(cell, mark!);
    if (!read || currency === null || !isCurrencyCode(currency)) return read;
    const units = currencyInfo(currency).minorUnits;
    return read.value.decimalPlaces() <= units
      ? { value: read.value, scale: Math.min(read.scale, units) }
      : read;
  };

  // A code in a card currency column that is mostly empty is the row's own, unless the balances say otherwise: the row
  // moves its account's balance by the card amount, next to a row of the same account.
  const provedByBalance = new Set<number>();
  if (cardPair && column("balance") > 0) {
    const last = new Map<string, { balance: Decimal; amount: Decimal | null; i: number }>();
    for (const { r, i } of data) {
      const balance = amountOf(at(r, "balance"))?.value;
      if (!balance) continue;
      const amount = amountOf(at(r, "amount"))?.value ?? null;
      const key = accounts.get(i) ?? "";
      const before = last.get(key);
      if (before) {
        // Oldest first, then newest first.
        if (amount && !amount.isZero() && before.balance.plus(amount).eq(balance)) provedByBalance.add(i);
        if (before.amount && !before.amount.isZero() && balance.plus(before.amount).eq(before.balance))
          provedByBalance.add(before.i);
      }
      last.set(key, { balance, amount, i });
    }
  }

  // The operation's amounts are printed without the card's sign («-20.00» beside «20.00»): one alone does not tell
  // whether money came or went, so a row without a card amount is not read by it. An indicator column tells the sign.
  // The same when the card's amounts have expenses and no operation has a minus.
  const signs = cardPair
    ? data.map(({ r }) => ({
        card: amountOf(at(r, "amount")),
        operation: amountOf(at(r, "original-amount")),
      }))
    : [];
  const operationUnsigned =
    cardPair &&
    sign !== "indicator" &&
    // A zero has no sign: a fee of the card beside «0.00» of the operation tells nothing.
    (signs.some((s) => !!s.card && !!s.operation && s.card.value.times(s.operation.value).lt(0)) ||
      (signs.some((s) => s.card?.value.isNegative()) && !signs.some((s) => s.operation?.value.isNegative())));

  // Read once: the header is the same for every row.
  // A name with signs of different currencies («Amount ($/€)») settles on none: it contradicts no row.
  const nameOf = (role: "amount" | "debit" | "credit") => {
    const codes = sumCurrencies((headerCells[column(role) - 1] ?? "").trim());
    return codes?.length ? codes : null;
  };
  const namedBy = { amount: nameOf("amount"), debit: nameOf("debit"), credit: nameOf("credit") };

  const events = data.map(({ r, i }): StatementEvent => {
    const flags = new Set<EventFlag>();
    const cut = (cell: string, trim = true): string | null => {
      const t = trim ? cell.trim() : cell;
      if (t.trim() === "") return null;
      if (t.length <= EVENT_LIMITS.textChars) return t;
      flags.add("text-cut");
      // Never half a surrogate pair: a cut that would end on a high surrogate drops it.
      const end = /[\uD800-\uDBFF]/.test(t.charAt(EVENT_LIMITS.textChars - 1))
        ? EVENT_LIMITS.textChars - 1
        : EVENT_LIMITS.textChars;
      return t.slice(0, end);
    };

    const told = currencies?.get(accounts.get(i) ?? "") ?? null;
    // A recipe's fixed currency is the account's: an operation in another one is never read as an amount in it.
    // A row that prints its own currency is in that one: in a column filled on most rows always, in a sparser one that
    // differs from the account's told currency unless the balances prove the account's.
    const cardCell =
      told && currencyColumn > 0 ? recognizeCurrency(r[currencyColumn - 1] ?? "", hints) : null;
    const ownCell =
      told?.printedByRow || (cardCell?.status === "code" && told?.code !== null && !provedByBalance.has(i))
        ? cardCell
        : null;
    const pair =
      told && options.fixedCurrency
        ? { ...told, code: options.fixedCurrency }
        : told && ownCell?.status === "code"
          ? { ...told, code: ownCell.code }
          : told;
    // A row without a card amount takes the operation's when the operation is in the account's currency, or when that
    // currency is not known: then in the operation's own, and the row never tells the account's.
    const operationCode = pair ? recognizeCurrency(at(r, "original-currency"), hints) : null;
    const emptyCard = at(r, "amount").trim() === "" && operationCode?.status === "code" && !operationUnsigned;
    const inAccount = emptyCard && operationCode.code === pair?.code;
    const currencyOfOperation =
      emptyCard &&
      pair !== null &&
      pair.code === null &&
      ownCell === null &&
      amountOf(at(r, "original-amount")) !== null;
    const fromOperation = inAccount || currencyOfOperation;

    // The row's currency (FR 9): the column, the amount's own mark, the header, the account.
    const rowHints: CurrencyHints = options.legacyCurrencies
      ? { ...hints, date: dateIn(r, "date").iso }
      : hints;
    // The original currency: its column, else the mark printed with the original amount («1 000,00 UAH»).
    const originalMark = amountMark(at(r, "original-amount"));
    const inOriginal = recognizeCurrency(at(r, "original-currency"), rowHints);
    const originalCurrency = inOriginal ?? (originalMark ? recognizeCurrency(originalMark, rowHints) : null);
    const originalCode = originalCurrency?.status === "code" ? originalCurrency.code : null;
    let currency: string | null = null;
    /** The currencies a purchase of the amount's size can be in, where the row names none for the amount itself. */
    let boughtIn: readonly string[] | null = null;
    let currencyMark: StatementEvent["currencyMark"] = null;
    const cell = currencyColumn > 0 ? (r[currencyColumn - 1] ?? "") : "";
    // The side the money moved on: the zero of the other one («0.00» beside «$50.00») prints no mark and is not asked.
    const sideOf = (role: "debit" | "credit") =>
      amountOf(at(r, role), analysis.amountDecimal) || amountOf(at(r, role));
    const debitSide = sign === "debit-credit" ? sideOf("debit") : null;
    const used =
      sign !== "debit-credit"
        ? "amount"
        : debitSide && (!debitSide.value.isZero() || (sideOf("credit")?.value.isZero() ?? true))
          ? "debit"
          : "credit";
    const mark = amountMark(at(r, used));
    // With a card amount beside the operation's, the row is in its account's currency — unless it prints its own: with
    // the card amount («-5.00 EUR»), or in a card currency column filled on most rows.
    // A mark that names no single currency stays the row's too.
    const inCell = pair ? recognizeCurrency(cell, rowHints) : null;
    const printsOwn =
      (inCell !== null && (ownCell !== null || inCell.status !== "code")) ||
      (mark !== null && recognizeCurrency(mark, rowHints) !== null);
    // An unknown code in the card amount's header is asked about, not replaced and not lost.
    const headerAsks = pair !== null && pair.code === null && headerMark !== null;
    const settled = pair && !printsOwn && !headerAsks ? pair : null;
    const recognized = options.fixedCurrency
      ? { status: "code" as const, code: options.fixedCurrency, via: "iso" as const }
      : currencyOfOperation
        ? operationCode
        : settled
          ? settled.code === null
            ? null
            : { status: "code" as const, code: settled.code, via: "iso" as const }
          : (recognizeCurrency(cell, rowHints) ??
            // The column's code is judged again only with the flag (its date decides a withdrawn code); without it the code
            // already is a current one and stays as it is (#1257 item 4).
            (columnCode !== null
              ? options.legacyCurrencies
                ? recognizeCurrency(columnCode, rowHints)
                : { status: "code" as const, code: columnCode, via: "iso" as const }
              : null) ??
            (mark ? recognizeCurrency(mark, rowHints) : null) ??
            // #1257 item 3: with the flag an amount header's code («Сума (RUR)») is read like a cell's code.
            (headerMark !== null
              ? ((options.legacyCurrencies ? recognizeCurrency(headerMark, rowHints) : null) ?? {
                  status: "unknown" as const,
                  mark: headerMark,
                })
              : null));
    // #2336, #2410: a sum of a column that names a currency is never written silently in another one.
    const namedByHeader = namedBy[used];
    const contradicts =
      !options.fixedCurrency &&
      !options.history &&
      // A sum of the operation's column is not one of the column whose name was read.
      !fromOperation &&
      currencyColumn > 0 &&
      namedByHeader !== null &&
      (mark === null || recognizeCurrency(mark, rowHints) === null) &&
      recognized?.status === "code" &&
      (recognizeCurrency(cell, rowHints) !== null || columnCode !== null) &&
      !namedByHeader.includes(recognized.code) &&
      // One code on every row that the account does not take is marked already (`currency-not-in-account`, IMP-02 FR 3).
      (columnMixed || !account || account.multiCurrency || account.currencies.includes(recognized.code));
    if (contradicts) {
      flags.add("currency-ambiguous");
      currencyMark = { text: recognized.code, candidates: [...namedByHeader, recognized.code] };
    } else if (recognized?.status === "code") {
      currency = recognized.code;
      if (recognized.withdrawn) {
        flags.add("currency-withdrawn");
        currencyMark = { text: recognized.code, candidates: [recognized.withdrawn.successor] };
      }
    } else if (recognized?.status === "ambiguous") {
      flags.add("currency-ambiguous");
      currencyMark = { text: recognized.mark, candidates: recognized.candidates };
    } else if (recognized?.status === "unknown") {
      flags.add("currency-unknown");
      currencyMark = { text: recognized.mark, candidates: [] };
    } else {
      // #2462: a name that writes other currencies than the account's («Amount ($)», UAH) never lends it one.
      const lent = columnMixed || settled ? null : (fileCode ?? accountCode);
      const against = !options.history && lent !== null && namedByHeader?.includes(lent) === false;
      // A purchase of the same size is the amount itself (`debitedIn` of import-sessions): the account's currency is
      // not lent over another one of the purchase. The file's own word stands: a header that names the amount's
      // currency by a code or a sign («Amount (₴)») is not outweighed by a purchase in none of its currencies.
      const purchase = purchaseCurrencies(
        (inOriginal ? at(r, "original-currency") : (originalMark ?? "")).trim(),
        originalCurrency,
      );
      const possible = namedByHeader ? purchase?.filter((c) => namedByHeader.includes(c)) : purchase;
      if (
        !options.history &&
        settled === null &&
        !fromOperation &&
        possible &&
        (namedByHeader === null || possible.length > 0)
      ) {
        const moved = movedOf(at(r, used), lent);
        const bought =
          operationOf(at(r, "original-amount"), originalCode) ?? amountOf(at(r, "original-amount"));
        if (moved && bought && !moved.value.isZero() && moved.value.abs().eq(bought.value.abs()))
          boughtIn = possible;
      }
      const foreign = fileCode === null && boughtIn !== null && lent !== null && !boughtIn.includes(lent);
      currency = against || foreign ? null : lent;
    }
    if (!recognized && currency === null) flags.add("currency-missing");
    // An empty currency cell of a table that names currencies: only an amount of the card's column is in the account's
    // currency by definition. Any other is never written in the currency the account is given. An empty ORIGINAL currency
    // is no such cell: it says only that the row is no purchase abroad.
    // The file names codes for the account and does not settle on one: the apply never lends an account's currency
    // against them.
    const named = settled !== null && settled.code === null ? settled.named : null;
    const currencyAbsent =
      currency === null &&
      (contradicts ||
        (currencyColumn > 0 &&
          recognizeCurrency(cell, hints) === null &&
          !isCardAmountHeader((headerCells[column(used) - 1] ?? "").trim())) ||
        (named?.length ?? 0) > 1);
    const bought = currencyAbsent ? null : boughtIn;
    // A sign read as one code («£») that other currencies print too stays a choice of them.
    const boughtCode = originalCode !== null && bought?.length === 1 ? bought[0]! : null;
    const onlyNamed = named?.length === 1 ? named[0]! : boughtCode;
    const currencyNamed = currency === null ? onlyNamed : null;
    const currencyOneOf = currency === null && boughtCode === null ? bought : null;
    if (currency !== null && account && !account.multiCurrency && !account.currencies.includes(currency))
      flags.add("currency-not-in-account");

    // The amount and its sign (IMP-06 FR 1 «знак»).
    let main: Amount | null;
    let amountFromOperation = false;
    if (sign === "debit-credit") {
      const debit = movedOf(at(r, "debit"), currency);
      const credit = movedOf(at(r, "credit"), currency);
      if (debit?.value.isNegative() || credit?.value.isNegative()) flags.add("sign-unclear");
      // #2287: a side that holds a sum and did not read is never counted as zero.
      const lost = (!debit && !holdsNoSum(at(r, "debit"))) || (!credit && !holdsNoSum(at(r, "credit")));
      // #2432: a row with money on both sides says no one direction; history files keep their reading (BUD-21).
      if (!options.history && debit && credit && !debit.value.isZero() && !credit.value.isZero())
        flags.add("sign-unclear");
      main =
        !lost && (debit || credit)
          ? {
              value: (credit?.value ?? new Decimal("0"))
                .abs()
                .minus((debit?.value ?? new Decimal("0")).abs()),
              scale: Math.max(debit?.scale ?? 0, credit?.scale ?? 0),
            }
          : null;
    } else {
      amountFromOperation = fromOperation;
      const amount = amountFromOperation
        ? (operationOf(at(r, "original-amount"), currency) ?? movedOf(at(r, "original-amount"), currency))
        : movedOf(at(r, "amount"), currency);
      const word = indicator > 0 ? (r[indicator - 1] ?? "").trim().toLowerCase() : "";
      const out = outWords.has(word);
      if (sign === "indicator" && amount && ((!out && !inWords.has(word)) || amount.value.isNegative()))
        flags.add("sign-unclear");
      main = amount && {
        value:
          sign === "invert"
            ? amount.value.negated()
            : sign === "indicator"
              ? out
                ? amount.value.abs().negated()
                : amount.value.abs()
              : amount.value,
        scale: amount.scale,
      };
    }
    if (!main) flags.add("amount-unreadable");
    // Empty, not unreadable (#2287, #2427): the file has an amount the engine reads, and its cells hold no sum here.
    const emptyAmount =
      !main &&
      (sign === "debit-credit"
        ? holdsNoSum(at(r, "debit")) && holdsNoSum(at(r, "credit"))
        : !!analysis.sign && holdsNoSum(at(r, amountFromOperation ? "original-amount" : "amount")));
    const fillers = emptyAmount ? fillersOf(r, rowHints) : [];

    // FR 11: a fiat amount with more decimals than its currency has.
    const precise = (a: Amount | null, code: string | null) => {
      if (!a || code === null) return;
      const info = currencyInfo(code);
      if (info.kind !== "crypto" && a.scale > info.minorUnits) flags.add("precision-exceeds-currency");
    };
    precise(main, currency);

    // «—» and «–» print «no fee» (#694); anything else that does not read is flagged, never taken as no fee.
    const feeCell = at(r, "fee").trim();
    // #2278: a fee that may be a fraction or a thousand in an unproven file is not taken.
    const unproven =
      analysis.unprovenDecimal !== undefined &&
      takesThreeDecimals(currency) &&
      couldBeFraction(feeCell, analysis.unprovenDecimal);
    const feeAmount = FEE_NONE.has(feeCell) || unproven ? null : movedOf(feeCell, currency);
    if (feeAmount === null && feeCell !== "" && !FEE_NONE.has(feeCell)) flags.add("fee-unreadable");
    precise(feeAmount, currency);
    const fee =
      feeAmount && !feeAmount.value.isZero()
        ? { amount: text({ value: feeAmount.value.abs(), scale: feeAmount.scale }), currency }
        : null;

    const feeMark = amountMark(feeCell);
    const marked = (fromOperation ? [feeMark] : [mark, feeMark]).flatMap((m) => {
      const seen = m ? recognizeCurrency(m, rowHints) : null;
      if (seen === null) return [];
      // A code that is no current one («-48.00 BGN») is a currency too: no other one is the row's.
      return [
        seen.status === "code"
          ? [seen.code]
          : seen.status === "ambiguous"
            ? seen.candidates
            : [seen.mark.toUpperCase()],
      ];
    });
    const currencyPrinted = marked[0]?.filter((c) => marked.every((codes) => codes.includes(c)));

    if (originalCurrency?.status === "code" && originalCurrency.withdrawn) {
      flags.add("currency-withdrawn");
      currencyMark ??= { text: originalCurrency.code, candidates: [originalCurrency.withdrawn.successor] };
    }
    if (originalCurrency && originalCurrency.status !== "code") {
      flags.add(originalCurrency.status === "ambiguous" ? "currency-ambiguous" : "currency-unknown");
      currencyMark ??= {
        text: originalCurrency.mark,
        candidates: originalCurrency.status === "ambiguous" ? originalCurrency.candidates : [],
      };
    }
    // Under disagreeing proofs a pair still proves its own row: «-950.000» beside the card's «-950» is 950 (#2471).
    const paired =
      written.doubt.length === 2 && main !== null && originalCode === currency
        ? (([".", ","] as const)
            .map((mark) => operationOf(at(r, "original-amount"), originalCode, mark))
            .find((a) => a?.value.abs().eq(main.value.abs())) ?? null)
        : null;
    const originalAmount =
      paired ?? operationOf(at(r, "original-amount"), originalCode) ?? amountOf(at(r, "original-amount"));
    precise(originalAmount, originalCode);
    // The operation's amount is the row's own here: no separate original one.
    const original = fromOperation ? null : originalAmount;
    const rate = amountOf(at(r, "exchange-rate"));

    // FR 12: original × rate against the settled amount, 0.5 % or one minor unit of the settled currency. With a fee the
    // settled amount may include it (monobank: card amount = original × rate + fee, #698): either reading agrees.
    if (main && original && rate && currency !== null && originalCode !== null && originalCode !== currency) {
      const unit = new Decimal("10").pow(-currencyInfo(currency).minorUnits);
      const settledAmounts = [main.value.abs()];
      // The operation before the fee: the account's movement plus the fee charged (−21 840 + 840 = −21 000).
      if (fee) settledAmounts.push(main.value.plus(fee.amount).abs());
      const within = (expected: Decimal) =>
        settledAmounts.some((settled) =>
          expected
            .minus(settled)
            .abs()
            .lte(Decimal.max(settled.times(EVENT_LIMITS.rateTolerance), unit)),
        );
      const r0 = rate.value.abs();
      if (!within(original.value.abs().times(r0)))
        flags.add(!r0.isZero() && within(original.value.abs().div(r0)) ? "rate-inverted" : "rate-mismatch");
    }

    // IMP-06@main-flows FR 1: a row whose own date cell is empty, a time only or «N/A» takes the date its day, month and
    // year columns print.
    const own = dateIn(r, "date");
    const printed =
      own.iso === null && parts
        ? partsDate(r[parts[0] - 1] ?? "", r[parts[1] - 1] ?? "", r[parts[2] - 1] ?? "")
        : null;
    const dateInfo = printed !== null ? { iso: printed, calendar: null, ambiguous: false } : own;
    const date = dateInfo.iso;
    if (date === null) flags.add("date-unreadable");
    if (
      date === null &&
      at(r, "date").trim() === "" &&
      (parts === null || parts.every((c) => (r[c - 1] ?? "").trim() === ""))
    )
      flags.add("date-empty");
    if (dateInfo.ambiguous) flags.add("calendar-ambiguous");
    if (dateInfo.calendar === "hijri") flags.add("calendar-hijri");
    else if (dateInfo.calendar !== null) flags.add("calendar-converted");
    const implausible = date !== null && todayYear !== null && Number(date.slice(0, 4)) > todayYear + 2;
    if (implausible) flags.add("year-implausible");
    // FR 13: a row of a trade journal is no movement of money: marked, half sure at most, for review.
    if (tradeJournal) flags.add("not-cash-movement");
    const balance = amountOf(at(r, "balance"));
    const bankStatus = bankStatusOf(at(r, "status"));
    const joined = descriptionOf(r);
    return {
      row: i + 1,
      date,
      valueDate: dateIn(r, "value-date").iso,
      // FR 10: an implausible year, and a Hijri date (read by a table, not by the bank's own conversion), are half sure.
      ...(implausible || dateInfo.calendar === "hijri" ? { dateConfidence: 0.5 } : {}),
      ...(tradeJournal ? { confidence: 0.45 } : {}),
      currency,
      legs: main ? [{ amount: text(main), currency }] : [],
      fee,
      balance: balance ? text(balance) : null,
      original: original ? { amount: text(original), currency: originalCode } : null,
      rate: rate ? text({ value: rate.value.abs(), scale: rate.scale }) : null,
      // As printed (FR 4): one cell untouched, several joined; cut only past the bound.
      description: cut(joined, false),
      legacyDescription: legacyOf(r, joined),
      counterparty: cut(at(r, "counterparty")),
      reference: cut(at(r, "reference")),
      bankCategory: cut(at(r, "bank-category")),
      mcc: mccOf(at(r, "mcc")),
      ...userCells(r, (cell) => cut(cell)),
      // Left out when there is none: a parse's answer is bounded in characters (#627).
      ...(bankStatus ? { bankStatus } : {}),
      ...(currencyAbsent ? { currencyAbsent: true as const } : {}),
      ...(currencyNamed !== null ? { currencyNamed } : {}),
      ...(currencyOneOf !== null ? { currencyOneOf } : {}),
      ...(currencyOfOperation ? { currencyOfOperation: true as const } : {}),
      ...(amountFromOperation ? { amountFromOperation: true as const } : {}),
      ...(currencyPrinted ? { currencyPrinted } : {}),
      currencyMark,
      flags: [...flags].sort(),
      ...(fillers.length > 0 ? { fillers } : {}),
    };
  });
  const derived = [...(currencies ?? [])].flatMap(([key, c]) =>
    c.derived && !options.fixedCurrency ? [key] : [],
  );
  return {
    events,
    // A row in its operation's currency names no wallet of the file: the account's currency is not the operations'.
    currencies: [
      ...new Set(events.flatMap((e) => (e.currency === null || e.currencyOfOperation ? [] : [e.currency]))),
    ].sort(),
    ...(derived.length > 0 ? { derivedCurrencies: derived.sort() } : {}),
    ...(opMark !== null ? { operationMark: opMark } : {}),
    ...(written.asCard ? { operationAsCard: true } : {}),
    ...(written.doubt.length > 0 && !formatChosen ? { operationDoubt: written.doubt } : {}),
    country,
  };
}
