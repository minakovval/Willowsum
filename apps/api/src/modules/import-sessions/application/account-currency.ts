import { Decimal, isCurrencyCode } from "@willowsum/domain-kernel";
import { maskText } from "./mask-text.ts";
import {
  cellText,
  headerCurrencies,
  mayHoldUnreadAmount,
  namesAccountAmount,
  namesOperationCurrency,
  namesOperationSide,
  type StatementAnalysis,
  type StatementEvent,
  type StatementEvents,
} from "../../file-parsers/index.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import type { Decided, DecisionInput, FileReview } from "./review.ts";
import { fillChoice, filledOf, withFilledAmount, withFilledSigns, type FillChoice } from "./fill-amount.ts";
import { typedOf, typedRows, withTypedFields, type RowFields, type TypedEvent } from "./typed-fields.ts";

/**
 * IMP-08@main-flows FR 7: the currency of each account of a file as the person chose it, and how it was read. One rule
 * for «Перевірка», the apply, the error file and the re-import comparison: the stored rows are read under the batch's
 * decisions (`eventsInAccountCurrency`), never rewritten — taking a choice back, or reading the file again, changes
 * nothing that was stored. Pure: no clock, no I/O.
 */
export interface CurrencyChoice {
  /** null only with `multiCurrency`. */
  readonly currency: string | null;
  readonly multiCurrency: boolean;
}

export const CURRENCY_BASES = ["chosen", "column", "header", "equal-amounts", "account", "unknown"] as const;
export type CurrencyBasis = (typeof CURRENCY_BASES)[number];

export interface CurrencyReading {
  readonly currency: string | null;
  readonly multiCurrency: boolean;
  readonly currencyBasis: CurrencyBasis;
  readonly currencyBasisColumn: string | null;
}

/** The key of the row's account in its file: the accounts' `a0`…, `own` for a file with one account. */
export const accountKeyOf = (e: Pick<StatementEvent, "account">): string => e.account ?? OWN_ACCOUNT;

export const decisionAt = (decisions: readonly Decided[]) =>
  new Map(decisions.map((d) => [d.slot, d.decision]));

/**
 * The account the key's rows go to: «Додати до іншого…» takes the target's decisions — another account of the file
 * (`into`) or the own account of another file of the batch (`intoFile`, FR 21), so one account has one currency.
 */
export function targetOf(
  at: ReturnType<typeof decisionAt>,
  fileId: string,
  key: string,
): { readonly fileId: string; readonly key: string } {
  const d = at.get(`file-account:${fileId}:${key}`);
  if (d?.kind !== "file-account" || d.action !== "merge") return { fileId, key };
  return d.intoFile === undefined ? { fileId, key: d.into ?? key } : { fileId: d.intoFile, key: OWN_ACCOUNT };
}

/** The account the key's rows go to is one the space has (its own currency wins over a choice). */
function goesToExisting(
  at: ReturnType<typeof decisionAt>,
  review: Pick<FileReview, "batchFileId" | "accountId" | "checks">,
  key: string,
): boolean {
  const d = at.get(`file-account:${review.batchFileId}:${key}`);
  if (d?.kind === "file-account") return d.action === "existing";
  return review.accountId !== null && !review.checks.accounts;
}

/** The accounts («file:key») the person said are «у кількох валютах»; a later decision replaces the earlier one. */
export function severalOf(decisions: readonly (DecisionInput | Decided["decision"])[]): ReadonlySet<string> {
  const said = new Map<string, boolean>();
  for (const d of decisions)
    if (d.kind === "account-currency") said.set(`${d.fileId}:${d.account}`, d.multiCurrency);
  return new Set([...said].flatMap(([key, multi]) => (multi ? [key] : [])));
}

/** The choice is the existing account's own currency (several wallets — «у кількох валютах»). */
export const sameAsAccount = (choice: CurrencyChoice, held: readonly string[]): boolean =>
  held.length > 1 ? choice.multiCurrency : !choice.multiCurrency && choice.currency === held[0];

/**
 * The space account the key's rows go to — the person's decision («Це мій наявний», the request's before the stored one),
 * else the one the file is bound to; null — a new one or none.
 */
export function existingAccountOf(
  decisions: readonly Decided["decision"][],
  review: Pick<FileReview, "batchFileId" | "accountId" | "checks">,
  key: string,
): string | null {
  const own = (k: string) =>
    decisions.findLast(
      (d) => d.kind === "file-account" && d.fileId === review.batchFileId && d.account === k,
    ) as Extract<Decided["decision"], { kind: "file-account" }> | undefined;
  const first = own(key);
  const d = first?.action === "merge" && first.into !== undefined ? own(first.into) : first;
  if (d) return d.action === "existing" ? (d.accountId?.toLowerCase() ?? null) : null;
  return review.checks.accounts ? null : (review.accountId?.toLowerCase() ?? null);
}

/** The person's currency of the file's own account where it takes effect; null — none. */
function currencyChoice(review: FileReview, decisions: readonly Decided[]) {
  const at = decisionAt(decisions);
  const choice = at.get(
    `account-currency:${targetOf(at, review.batchFileId, OWN_ACCOUNT).fileId}:${OWN_ACCOUNT}`,
  );
  return choice?.kind !== "account-currency" ||
    review.checks.accounts ||
    goesToExisting(at, review, OWN_ACCOUNT)
    ? null
    : choice;
}

/**
 * The review as its rows are read under the batch's decisions: the currency chosen for the file's own account, not the
 * one «Створити рахунок» recorded before it («у кількох валютах» — none), and the signs of the filled rows.
 */
export function reviewUnderChoice<R extends FileReview>(review: R, decisions: readonly Decided[]): R {
  const under = withFilledSigns(review, decisions);
  const choice = currencyChoice(review, decisions);
  return choice ? { ...under, accountCurrency: choice.currency } : under;
}

/**
 * The currency of the file's printed balance under the choice: null — the balance was read in another currency than the
 * chosen one, so no figure is offered or recorded in either.
 */
export function balanceCurrency(review: FileReview, decisions: readonly Decided[]): string | null {
  const choice = currencyChoice(review, decisions);
  const chosen = choice?.currency ?? null;
  const { bounds, currency } = review.checks;
  const read = bounds.currency ?? currency ?? (choice ? chosen : review.accountCurrency);
  return chosen !== null && read !== chosen ? null : read;
}

/**
 * IMP-08@main-flows FR 8: the balance a statement file offers for its one account — its closing one, at its end, else
 * the one after its last row (`closingOfRows`: for a new account only, never a proven closing). One of
 * unknown meaning is not offered (IMP-17@poc FR 3, #2492): the person types it. Nor is one the «в обробці» rows of the
 * file are not shown to be in: they are written to the account too (`bounds.pendingRows`).
 */
export function suggestedBalanceOf(review: FileReview, decisions: readonly Decided[]) {
  const { bounds, currency, engine, flags } = review.checks;
  // IMP-17@engine FR 2: of a file the new engine read, a closing balance that does not agree is set only by «оновити».
  if (engine && flags.some(({ code }) => code === "checksum-mismatch")) return null;
  const closing = bounds.closing ?? bounds.closingOfRows ?? null;
  return bounds.end &&
    closing !== null &&
    !bounds.balanceUnclear &&
    bounds.pendingRows !== "outside" &&
    currency &&
    balanceCurrency(review, decisions) !== null
    ? {
        amount: closing,
        currency: bounds.currency ?? currency,
        source: "statement" as const,
        date: bounds.end,
      }
    : null;
}

const without = (e: StatementEvent, ...keys: readonly string[]): StatementEvent =>
  Object.fromEntries(Object.entries(e).filter(([k]) => !keys.includes(k))) as unknown as StatementEvent;

const asQuestion = (e: StatementEvent): StatementEvent => {
  return {
    ...without(e, "currencyNamed", "currencyOfOperation"),
    currency: null,
    legs: e.legs.map((l) => ({ ...l, currency: null })),
    fee: e.fee && { ...e.fee, currency: null },
    currencyAbsent: true,
    flags: [...new Set([...e.flags, "currency-missing" as const])].sort(),
  };
};

const inCurrency = (e: StatementEvent, code: string): StatementEvent => {
  return {
    ...without(e, "currencyNamed", "currencyOfOperation", "currencyAbsent"),
    currency: code,
    legs: e.legs.map((l) => ({ ...l, currency: code })),
    fee: e.fee && { ...e.fee, currency: code },
    flags: e.flags.filter((f) => f !== "currency-missing" && f !== "currency-not-in-account"),
  };
};

const columnOf = (analysis: StatementAnalysis, role: string) =>
  analysis.columns?.find((c) => c.role.chosen.value === role);

/**
 * What the table itself says the amounts are in: the codes their headers allow («Сума (UAH)», «EUR Amount», «Сума (€)»); else, with a
 * currency column that is by its header the operation's («Валюта операції»), not that column's — only when the amount's
 * header is the account's sum and nothing else, and no other column may hold an amount nobody read. `{}` — neither.
 */
function amountColumnOf(analysis: StatementAnalysis): {
  readonly codes?: readonly string[];
  readonly apart?: true;
  /** `codes` are those of a sign several currencies print, beside a currency column that prints the row's own. */
  readonly shared?: boolean;
  /**
   * Beside the operation's currency column: `codes` without those that merely print the sign too. Only one of them is
   * taken for a row that prints another code («Amount ($)», a USD row, never into COP).
   */
  readonly beside?: readonly string[];
} {
  const amount = columnOf(analysis, "amount");
  const read = amount ? [amount] : [columnOf(analysis, "debit"), columnOf(analysis, "credit")];
  const namedCodes = (alsoPrinted: boolean) => {
    const named = read.flatMap((c) => {
      const codes = c?.header ? headerCurrencies(c.header, alsoPrinted) : null;
      return codes ? [codes] : [];
    });
    return named[0]?.filter((c) => named.every((each) => each.includes(c)));
  };
  const currency = columnOf(analysis, "currency")?.header;
  const codes = namedCodes(true);
  if (codes) {
    // An operation's currency column with an empty cell is read as the purchase's; with no purchase amount beside it, the
    // codes it prints are still about the one amount there is.
    const operation = !columnOf(analysis, "original-amount") && columnOf(analysis, "original-currency");
    if (operation || (currency && namesOperationCurrency(currency)))
      return { codes, beside: namedCodes(false) ?? [] };
    return { codes, shared: codes.length > 1 && !!currency };
  }
  if (!currency || !namesOperationCurrency(currency)) return {};
  if (
    amount
      ? !amount.header || !namesAccountAmount(amount.header)
      : read.some((c) => c && (!c.header || namesOperationSide(c.header)))
  )
    return {};
  return analysis.columns.some((c) => mayHoldUnreadAmount(c, amount !== undefined)) ? {} : { apart: true };
}

/**
 * The row's amount, printed beside the purchase's (`original`), can be the one debited in `code`. The same size is the
 * purchase itself: in `code` only when the purchase is. Another size is not in the purchase's currency, and a currency
 * read apart from the purchase's is the amount's own: a choice never replaces it.
 */
function debitedIn(e: StatementEvent, code: string): boolean {
  const amount = e.legs[0]?.amount;
  if (e.original === null || amount === undefined) return false;
  const bought = e.original.currency;
  if (bought === null && e.currency === null) return true;
  if (new Decimal(amount).abs().equals(new Decimal(e.original.amount).abs())) return bought === code;
  return bought !== code && (e.currency === null || bought === null || bought === e.currency);
}

/**
 * One row under «в одній валюті» `code`. A row keeps the amount it has in that currency; the amount column the table
 * itself puts in `code` (or apart from the operation's currency column) is taken as `code`; where the row prints the
 * account's amount beside the purchase's (`original`) and the account was read in one currency only, that amount is the
 * one debited unless the file says otherwise (`debitedIn`); a file that names no currency for the row takes `code`. Any other row has no amount in the account's
 * currency: it becomes a question, never a guess.
 */
function inSingle(
  e: StatementEvent,
  code: string,
  oneReading: boolean,
  column: ReturnType<typeof amountColumnOf>,
): StatementEvent {
  // The amount or the fee is printed with another currency's mark («-48.00 EUR»): it is not in `code`.
  if (e.currencyPrinted !== undefined && !e.currencyPrinted.includes(code)) return asQuestion(e);
  // #2528: a choice never puts a row into money its own side of a pair does not write.
  if (e.currency === null && e.currencyOneOf && !e.currencyOneOf.includes(code)) return asQuestion(e);
  // #2462: a code the row prints outweighs a sign its column's name shares with other currencies.
  if (column.shared && !e.currencyOfOperation) {
    if (e.currency !== null && e.currency !== code) return asQuestion(e);
    // An empty cell beside rows of several currencies: the shared sign does not tell which one is the row's.
    if (!oneReading && e.currencyAbsent && !e.flags.includes("currency-ambiguous")) return asQuestion(e);
    const asked = e.flags.includes("currency-ambiguous") || e.flags.includes("currency-unknown");
    const mark = asked && e.currency === null ? e.currencyMark?.text : undefined;
    // Another code, current or not («BGN»), or a sign that is never `code`'s («kr» under «Amount ($)»).
    if (
      mark !== undefined &&
      mark !== code &&
      (/^[A-Z]{3}$/.test(mark) || headerCurrencies(mark, true)?.includes(code) === false)
    )
      return asQuestion(e);
  }
  const headed = (column.beside ?? column.codes)?.includes(code) === true;
  // The header names `code` and the currency column another one (#2336): the person's choice settles it for the header.
  if (e.flags.includes("currency-ambiguous") && e.currencyAbsent && headed)
    return {
      ...inCurrency(e, code),
      currencyMark: null,
      flags: e.flags.filter((f) => f !== "currency-ambiguous" && f !== "currency-missing"),
    };
  const byColumn = e.legs.length > 0 && (headed || column.apart === true);
  if (e.flags.includes("currency-unknown") || e.flags.includes("currency-ambiguous")) {
    if (e.currency === code || (e.currency === null && e.currencyMark?.candidates.includes(code))) return e;
    // The mark is of the operation's currency column; any other mark that cannot be `code` is a question.
    return byColumn ? inCurrency(e, code) : asQuestion(e);
  }
  if (e.currencyOfOperation) return e.currency === code ? inCurrency(e, code) : asQuestion(e);
  if (e.currency === code) return inCurrency(e, code);
  // The row prints another amount in `code` beside its own: its own is not in `code`.
  if (e.currency !== null && e.original?.currency === code && !debitedIn(e, code)) return asQuestion(e);
  if (byColumn) return inCurrency(e, code);
  if (column.codes !== undefined) return asQuestion(e);
  if (oneReading && debitedIn(e, code)) return inCurrency(e, code);
  const silent =
    e.currency === null && e.original === null && !e.currencyAbsent && (e.currencyNamed ?? code) === code;
  return silent ? inCurrency(e, code) : asQuestion(e);
}

/** The codes a name writes that are a currency's; null — none («Fee (VAT)», «Amount (NET)»). */
const realCodes = (codes: readonly string[] | null | undefined): readonly string[] | null =>
  codes?.some((c) => isCurrencyCode(c) || c === "RUR") ? codes : null;

/** The currencies a fee column's name lets its fees be in; null — it names none. A fee in RUR is one in RUB. */
function feeCurrencies(analysis: StatementAnalysis): readonly string[] | null {
  const codes = realCodes(headerCurrencies(columnOf(analysis, "fee")?.header ?? "", true));
  return codes?.includes("RUR") ? [...codes, "RUB"] : codes;
}

/**
 * What the columns' names still hold the row to, after every other reading and the typed fields: a fee headed in another
 * currency than the row's («Комісія (EUR)», a row in UAH) is never taken off it — the row is a question (#2464); a row
 * with no currency yet is lent only one the names allow (`currencyOneOf`, `lentCurrency`, #2462).
 */
function heldToNames(
  e: TypedEvent,
  column: () => ReturnType<typeof amountColumnOf>,
  analysis: StatementAnalysis,
): StatementEvent {
  const fee = e.fee && typedOf(e)?.fields.fee === undefined ? feeCurrencies(analysis) : null;
  const currency = e.legs[0]?.currency ?? e.currency;
  if (currency !== null) {
    if (!fee || fee.includes(currency)) return e;
    // A currency the person typed, or chose with the column that fills the row, is settled: the question is the fee's.
    return filledOf(e) || typedOf(e)?.fields.currency !== undefined
      ? { ...e, flags: [...new Set([...e.flags, "fee-unreadable" as const])] }
      : asQuestion(e);
  }
  if (e.currencyAbsent) return e;
  const names = [e.currencyOneOf ?? null, realCodes(column().codes), fee].filter((codes) => codes !== null);
  if (names.length === 0) return e;
  return { ...e, currencyOneOf: names[0]!.filter((c) => names.every((codes) => codes.includes(c))) };
}

/** The keys whose rows are read in one currency (or none at all): their amount column is one account's. */
function oneReadingKeys(events: readonly StatementEvent[]): ReadonlySet<string> {
  const codes = new Map<string, Set<string>>();
  for (const e of events) {
    const set = codes.get(accountKeyOf(e)) ?? new Set<string>();
    if (e.currency !== null && !e.currencyOfOperation) set.add(e.currency);
    codes.set(accountKeyOf(e), set);
  }
  return new Set([...codes].flatMap(([key, set]) => (set.size <= 1 ? [key] : [])));
}

/**
 * The rows of a file as every reader takes them: in the currency of their account under the batch's decisions, then with
 * the fields the person typed by hand (IMP-05@main-flows FR 7) over them. Stored rows only, once.
 */
export function eventsInAccountCurrency(
  events: readonly StatementEvent[],
  review: Pick<FileReview, "batchFileId" | "accountId" | "checks">,
  decisions: readonly Decided[],
  analysis: StatementAnalysis,
): readonly StatementEvent[] {
  const typed = typedRows(review.batchFileId, decisions);
  const choice = fillChoice(review.batchFileId, decisions);
  let read: ReturnType<typeof amountColumnOf> | undefined;
  const column = () => (read ??= amountColumnOf(analysis));
  // IMP-02 FR 5: the fee's basis is one for the whole file; the parse marks it only on the rows whose fee it read.
  const feesApart = events.some((e) => e.fee !== null && e.feeIncluded === false);
  return accountReading(events, review, decisions, column).map((under) => {
    const fields = typed.get(under.row);
    const e = choice ? filledUnder(under, choice, fields) : under;
    const named = heldToNames(fields ? withTypedFields(e, fields, feesApart) : e, column, analysis);
    return review.checks.accounts ? heldToMark(named) : named;
  });
}

/**
 * IMP-08@main-flows FR 8 (#2379), a file with several accounts: a row whose amount prints a sign that settles on no
 * currency («-45.00 $», «kr») is lent the account's only where the sign can mean it, as `inSingle` reads a choice. The
 * purchase's sign beside an amount that prints none (`currency-missing`) says nothing of it, unless both are one size.
 */
function heldToMark(e: StatementEvent): StatementEvent {
  const open = e.flags.includes("currency-ambiguous") || e.flags.includes("currency-unknown");
  if (!open || e.currency !== null || !e.currencyMark) return e;
  const amount = e.legs[0]?.amount;
  const purchase = amount !== undefined && e.original !== null && e.flags.includes("currency-missing");
  if (purchase && !new Decimal(amount).abs().equals(new Decimal(e.original!.amount).abs())) return e;
  const may = e.currencyMark.candidates;
  return { ...e, currencyOneOf: e.currencyOneOf?.filter((c) => may.includes(c)) ?? may };
}

/**
 * IMP-05@main-flows FR 11, FR 12: the row under the choice and the fields typed over it. A currency typed by hand that is
 * not the chosen one leaves the amount unfilled (the converted figure is never relabelled); an amount or a fee typed
 * without a currency, where the row's own is not the chosen one, may be in either: its currency is asked, never guessed.
 */
function filledUnder(e: StatementEvent, choice: FillChoice, fields: RowFields | undefined): StatementEvent {
  if (fields?.currency !== undefined && fields.currency !== choice.currency) return e;
  const filled = withFilledAmount(e, choice);
  const unnamed = fields?.currency === undefined && (fields?.amount ?? fields?.fee) !== undefined;
  return filled !== e && unnamed && e.currency !== choice.currency ? asQuestion(filled) : filled;
}

/**
 * The rows of a file in the currency of their account under the batch's decisions: the person's choice, else the
 * currency of the account «Створити рахунок» makes (several accounts, no currency column).
 */
function accountReading(
  events: readonly StatementEvent[],
  review: Pick<FileReview, "batchFileId" | "accountId" | "checks">,
  decisions: readonly Decided[],
  column: () => ReturnType<typeof amountColumnOf>,
): readonly StatementEvent[] {
  const at = decisionAt(decisions);
  const [fileId, one] = [review.batchFileId, oneReadingKeys(events)];
  return events.map((e) => {
    const { fileId: into, key } = targetOf(at, fileId, accountKeyOf(e));
    if (goesToExisting(at, review, key)) return e;
    const choice = at.get(`account-currency:${into}:${key}`);
    if (choice?.kind === "account-currency") {
      if (!choice.multiCurrency) {
        // ENG-05@engine FR 10: a currency the new engine gave an amount is never relabelled into another one.
        const given = e.legs[0]?.currency ?? e.currency;
        if (review.checks.engine && given !== null)
          return given === choice.currency ? inCurrency(e, given) : asQuestion(e);
        // #2528: the engine's row its own column contradicts; the old reading's columns may miss that column's name.
        if (review.checks.engine && e.flags.includes("currency-ambiguous")) return asQuestion(e);
        return inSingle(e, choice.currency!, one.has(accountKeyOf(e)), column());
      }
      // «У кількох валютах»: each row stays in its own; one without any is never lent the account's.
      return e.currency === null ? asQuestion(e) : e;
    }
    const made = at.get(`file-account:${into}:${key}`);
    const code = made?.kind === "file-account" && made.action === "create" ? made.currency : undefined;
    const lendable =
      review.checks.accounts !== undefined &&
      code !== undefined &&
      e.currency === null &&
      !e.currencyAbsent &&
      (e.currencyNamed ?? code) === code &&
      !e.flags.includes("currency-unknown") &&
      !e.flags.includes("currency-ambiguous") &&
      // #2528: nor what the row's own side of a pair does not write.
      (e.currencyOneOf?.includes(code) ?? true);
    // #2462: nor the account's where the amount's name writes other currencies.
    return lendable && (!column().codes?.length || column().codes!.includes(code)) ? inCurrency(e, code) : e;
  });
}

const SHOWN_CHARS = 200;

/** A text of the file as an answer shows it: one line, an IBAN or a card number keeps its last 4, masked before the cut. */
export function shownText(raw: string): string {
  const clean = cellText(raw, Number.MAX_SAFE_INTEGER);
  const text = maskText(clean);
  return text.length > SHOWN_CHARS ? `${text.slice(0, SHOWN_CHARS)}…` : text;
}

const reading = (
  currency: string | null,
  multiCurrency: boolean,
  currencyBasis: CurrencyBasis,
  currencyBasisColumn: string | null = null,
): CurrencyReading => ({ currency, multiCurrency, currencyBasis, currencyBasisColumn });

/** The reading of an account the space has: its own currencies win over the file's. */
export const heldReading = (wallets: readonly string[]): CurrencyReading =>
  wallets.length > 1 ? reading(null, true, "account") : reading(wallets[0] ?? null, false, "account");

/**
 * Where the rows' currency was read from: the currency column; else the amount, debit, credit or balance column whose
 * header names it; else the amount cells that print it («-5,00 €»). A column that says nothing is never named.
 */
function groundOf(
  analysis: StatementAnalysis,
  own: readonly StatementEvent[],
  codes: ReadonlySet<string>,
): readonly [CurrencyBasis, string | null] {
  const printed = own.some((e) => e.currency !== null && e.currencyPrinted?.includes(e.currency));
  const column = columnOf(analysis, "currency");
  // A currency column with no currency in any cell is not what the marks beside the amounts were read from.
  if (column && !(printed && analysis.currency.evidence.length === 0)) return ["column", column.header];
  const headed = ["amount", "debit", "credit", "balance"]
    .map((role) => columnOf(analysis, role)?.header)
    .find((header) => header && headerCurrencies(header)?.some((c) => codes.has(c)));
  if (headed) return ["header", headed];
  return printed ? ["column", columnOf(analysis, "amount")?.header ?? null] : ["header", null];
}

/**
 * How the currency of the key's rows is read with no choice (`choice` — with one). `wallets` — the currencies of the
 * existing account the rows go to. «unknown» — nothing in the file names a currency: the person says it.
 */
export function currencyReadingOf(
  sealed: { readonly analysis: StatementAnalysis; readonly events: StatementEvents },
  key: string,
  choice: CurrencyChoice | null,
  wallets: readonly string[] | null,
): CurrencyReading {
  if (wallets) return heldReading(wallets);
  if (choice) return reading(choice.currency, choice.multiCurrency, "chosen");
  const own = sealed.events.events.filter((e) => accountKeyOf(e) === key);
  const codes = new Set(own.flatMap((e) => (e.currencyOfOperation ? [] : (e.currency ?? []))));
  const [basis, printed] = groundOf(sealed.analysis, own, codes);
  const name = printed === null ? null : shownText(printed);
  if (codes.size > 1) return reading(null, true, basis, name);
  if (codes.size === 1) {
    const derived = sealed.events.derivedCurrencies?.includes(key === OWN_ACCOUNT ? "" : key);
    return derived
      ? reading([...codes][0]!, false, "equal-amounts")
      : reading([...codes][0]!, false, basis, name);
  }
  return reading(null, false, "unknown");
}
