// Which column changed the account and in which currency (ENG-05 FR 1–FR 4, IMP-06@engine FR 3). Two rules per table,
// each proven or left open: a wrong amount or currency must never be silent. A balance chain is the one of
// `direction/`; a column name, a sign, the chosen account and the country only order the variants. An empty debited
// amount is no value: nothing fills it from another column. Every pass is linear in the rows.
import { Decimal, DomainError, isCurrencyCode } from "@willowsum/domain-kernel";

import { rowOrder, type DateColumn } from "../direction/chain.ts";
import { decideDirection, type DirectionCell } from "../direction/decide.ts";
import { makeRule, type Because, type Rule } from "../facts/rule.ts";
import { orderTies } from "../facts/ties.ts";
import { MAX_SHAPED_CHARS } from "../table/shape.ts";
import { isNoValue } from "../table/values.ts";
import { headerKind, mentionOf, minorDigits, type HeaderKind, type Mention } from "./mention.ts";
import { COMMON_CODES, COUNTRY_CURRENCY } from "./words.ts";

/** A rate and an amount may differ by this share, in one of the two directions of the rate (marked ✱ there). */
const RATE_TOLERANCE = new Decimal("0.01");
/** More amount columns than this are not tried against the balances: the field stays open. */
export const MAX_AMOUNT_COLUMNS = 8;

export interface AmountColumn {
  readonly header: string;
  /** Parsed cells; null for an empty or unread one. */
  readonly cells: readonly (DirectionCell | null)[];
  /** The currency sign or code printed beside each number. */
  readonly beside?: readonly (string | null)[];
}

export interface TextColumn {
  readonly header: string;
  readonly cells: readonly string[];
}

export interface AmountsInput {
  readonly amounts: readonly AmountColumn[];
  /** The currency columns. */
  readonly currencies?: readonly TextColumn[];
  /** The printed rate of each row. */
  readonly rates?: readonly (Decimal | null)[];
  /** The account line, the file header and the name of the balance column. */
  readonly lines?: readonly string[];
  readonly balances?: readonly (Decimal | null)[];
  readonly dateColumns?: readonly DateColumn[];
  /** By row: the printed date and time, where a time of day is printed (ENG-06 FR 3). */
  readonly moments?: readonly (string | undefined)[];
  /** Currency of the account the person chose: it fills the card and proves nothing. */
  readonly chosenCurrency?: string | null;
  /** Country of the bank, two letters. */
  readonly country?: string | null;
}

export type AmountMark =
  | "amount-column-open"
  | "no-amount"
  | "currency-open"
  | "no-code-in-row"
  | "row-code-differs"
  | "original-currency-unknown"
  | "rate-mismatch"
  | "beyond-currency-digits";

export type CurrencyFileMark =
  | "account-currency-differs"
  /** The code stands only in a column that may speak of the purchase, and no account is chosen to compare with. */
  | "account-currency-unnamed"
  | "codes-differ"
  | "unknown-currency";

export interface AmountRow {
  /** As printed, with its sign; null is no value. Without it the row is no operation yet. */
  readonly amount: Decimal | null;
  readonly currency: string | null;
  readonly fractionDigits: number | null;
  /** The purchase, kept beside the debited amount and never in its place. */
  readonly original: { readonly amount: Decimal; readonly currency: string | null } | null;
  readonly marks: readonly AmountMark[];
}

export interface Contradiction {
  readonly chosen: string;
  /** The codes of the file, and a row that prints one, if any does. */
  readonly file: readonly string[];
  readonly example: number | null;
}

export interface Answers {
  readonly column?: number;
  readonly currency?: string;
  /** Debited amounts the person typed, by row. */
  readonly entered?: ReadonlyMap<number, Decimal>;
}

export interface AmountsReading {
  /** Which amount column changed the account: its position in `input.amounts`. */
  readonly column: Rule<string>;
  /** The currency of the debited amount. */
  readonly currency: Rule<string>;
  readonly rows: readonly AmountRow[];
  readonly marks: readonly CurrencyFileMark[];
  readonly contradiction: Contradiction | null;
  readonly review: boolean;
  readonly input: AmountsInput;
  readonly answers: Answers;
}

export type AmountsErrorCode = "AMOUNTS_INPUT_INVALID" | "AMOUNTS_PROVEN" | "AMOUNTS_NO_FIELD";

export class AmountsError extends DomainError {
  /** The row or column concerned; never a value of the file. */
  readonly at: number | null;

  constructor(code: AmountsErrorCode, at: number | null = null) {
    super(code, "The amounts and currencies cannot be taken as given");
    this.at = at;
  }
}

/** What a set of texts says together. */
interface Evidence {
  readonly codes: Set<string>;
  readonly shared: Set<readonly string[]>;
  /** A currency cell nobody can read: it may be any currency. */
  unknown: boolean;
  example: number | null;
}

const noEvidence = (): Evidence => ({ codes: new Set(), shared: new Set(), unknown: false, example: null });

function add(to: Evidence, mention: Mention, row: number | null = null): void {
  for (const code of mention.codes) to.codes.add(code);
  for (const candidates of mention.shared) to.shared.add(candidates);
  if (mention.codes.length > 0) to.example ??= row;
}

function merge(parts: readonly Evidence[]): Evidence {
  const all = noEvidence();
  for (const part of parts) {
    add(all, { codes: [...part.codes], shared: [...part.shared] });
    all.unknown ||= part.unknown;
    all.example ??= part.example;
  }
  return all;
}

/** The one code the texts allow: a second code, an unreadable cell or a sign of another currency spoils it. */
function soleCode({ codes, shared, unknown }: Evidence): string | null {
  const [code] = codes;
  const fits = !unknown && codes.size === 1 && [...shared].every((candidates) => candidates.includes(code!));
  return fits ? code! : null;
}

/**
 * Each cell text once, however often it repeats. Of a cell only the start and that it is longer are read, so that is
 * the key: long texts of one length share a hash, and a look among them would cost their number.
 */
function reader(): (text: string) => Mention {
  const known = new Map<string, Mention>();
  return (text) => {
    const key = text.slice(0, MAX_SHAPED_CHARS + 1);
    let mention = known.get(key);
    if (!mention) known.set(key, (mention = mentionOf(key, "cell")));
    return mention;
  };
}

interface Source {
  readonly kind: HeaderKind;
  /** What the column says in its name. */
  readonly named: Evidence;
  /** What its rows say, together and one by one. */
  readonly printed: Evidence;
  readonly rows: readonly (Mention | null)[];
}

/** A printed text that names no known currency: it may be any. */
const isUnread = ({ codes, shared }: Mention): boolean =>
  codes.length === 0 && shared.every((candidates) => candidates.length === 0);

/** Whether a printed text leaves this code possible. */
const allows = (mention: Mention, code: string): boolean =>
  !isUnread(mention) &&
  mention.codes.every((said) => said === code) &&
  mention.shared.every((candidates) => candidates.includes(code));

/** A column of amounts (with the text beside its numbers) or of currencies (with its cells). */
function sourceOf(header: string, texts: readonly (string | null)[] | undefined): Source {
  const read = reader();
  const named = noEvidence();
  add(named, mentionOf(header, "header"));
  const printed = noEvidence();
  const rows = (texts ?? []).map((text, row) => {
    if (text === null || isNoValue(text)) return null;
    const mention = read(text);
    add(printed, mention, row);
    if (isUnread(mention)) printed.unknown = true;
    return mention;
  });
  return { kind: headerKind(header), named, printed, rows };
}

const isPurchase = (kind: HeaderKind): boolean => kind === "original" || kind === "purchase";

function assertInput(input: AmountsInput): number {
  const length = input.amounts[0]?.cells.length ?? -1;
  const columns = [
    ...input.amounts.flatMap((column) => [column.cells, ...(column.beside ? [column.beside] : [])]),
    ...(input.currencies ?? []).map((column) => column.cells),
    ...[input.rates, input.balances].filter((column) => column !== undefined),
    ...(input.dateColumns ?? []).flat(),
  ];
  if (length < 0 || columns.some((column) => column.length !== length))
    throw new AmountsError("AMOUNTS_INPUT_INVALID");
  return length;
}

const same = (a: DirectionCell | null, b: DirectionCell | null): boolean =>
  a === null || b === null ? a === b : a.value.equals(b.value);

/**
 * The column the evidential chain picks, with the columns equal to it, or none. Every own link of that column must
 * follow it, and each rival needs a witness: a row whose own link (both balances
 * printed, nothing summed) moves by the picked amount and not by the rival's. A rival without one may be the true
 * column: its sums may agree by chance, or a hole in it may have silenced its chain.
 */
function pickedByChain(input: AmountsInput): readonly number[] {
  const { amounts, balances } = input;
  const order = rowOrder(input.dateColumns ?? []);
  if (!balances || !order || amounts.length > MAX_AMOUNT_COLUMNS) return [];
  const inTime = [...balances.keys()];
  if (order === "newest-first") inTime.reverse();
  // By column: the row before each row in time, the rows of one moment in the order the balances follow.
  const earlier = (own: AmountColumn): ReadonlyMap<number, number> => {
    const { sequence } = orderTies(inTime, (row) => {
      const value = own.cells[row]?.value;
      const changes = value ? [value, value.negated()] : [];
      return { moment: input.moments?.[row], part: "", balance: balances[row]!, changes };
    });
    return new Map(sequence.slice(1).map((row, i) => [row, sequence[i]!]));
  };
  // A witness means something only where the balance follows its own row: read as the balance before it, a repeated
  // amount would agree with the neighbour's link by chance.
  const follows = (own: AmountColumn, previous: ReadonlyMap<number, number>) =>
    own.cells.every((cell, row) => {
      const [now, then] = [balances[row], balances[previous.get(row) ?? -1]];
      return !cell || !now || !then || now.minus(then).abs().equals(cell.value.abs());
    });
  const witnesses = (own: AmountColumn, rival: AmountColumn, previous: ReadonlyMap<number, number>) =>
    own.cells.some((cell, row) => {
      const [now, then, other] = [balances[row], balances[previous.get(row) ?? -1], rival.cells[row]];
      if (!cell || !other || !now || !then) return false;
      return now.minus(then).abs().equals(cell.value.abs()) && !other.value.abs().equals(cell.value.abs());
    });
  const picked: number[] = [];
  amounts.forEach((column, index) => {
    // The cheap conditions first: the chain is run only for a column that could be picked.
    const equal = (other: AmountColumn) => other.cells.every((cell, row) => same(cell, column.cells[row]!));
    const previous = earlier(column);
    if (!follows(column, previous)) return;
    if (!amounts.every((other) => equal(other) || witnesses(column, other, previous))) return;
    const found = decideDirection({
      rows: column.cells.map((cell, row) => {
        const moment = input.moments?.[row];
        const balance = balances[row]!;
        return { cells: [cell], type: null, balance, ...(moment !== undefined && { moment }) };
      }),
      headers: [column.header],
      // Money or debt turns every sign, so it does not change which column fits (that question is ENG-05 FR 7).
      balanceMeans: "money",
      opening: null,
      closing: null,
      headerContradicts: false,
      dateColumns: input.dateColumns!,
      others: amounts.filter((_, i) => i !== index).map((other) => other.cells.map((c) => c?.value ?? null)),
    });
    const unchecked = new Set(found.unlinked);
    const proven =
      found.kind === "balance"
        ? found.rows.every((row, i) => unchecked.has(i) || !row.magnitude || row.rule.basis === "proof") &&
          found.rows.some((row) => row.rule.because === "balance-chain")
        : found.rule?.because === "balance-chain";
    if (proven) picked.push(index);
  });
  // Two columns the balances accept: equal ones give the same amounts, any others are not told apart.
  const [first] = picked;
  if (first === undefined) return [];
  const columnsEqual = (i: number) =>
    amounts[i]!.cells.every((c, row) => same(c, amounts[first]!.cells[row]!));
  return picked.every(columnsEqual) ? picked : [];
}

interface ColumnVerdict {
  readonly rule: Rule<string>;
  /** The column whose cells are the debited amounts. */
  readonly index: number | null;
  /** The equal columns the chain picked; empty without a chain. */
  readonly chain: readonly number[];
}

function columnRule(input: AmountsInput, kinds: readonly HeaderKind[], answer?: number): ColumnVerdict {
  const all = input.amounts.map((_, i) => i);
  const rule = (index: number, basis: "proof" | "person", because: Because, chain: number[] = []) => ({
    index,
    chain,
    rule: makeRule<string>({ field: "amount", value: String(index), basis, because }),
  });
  // Of equal columns any gives the amounts; the one named as the account's names them best.
  const rank = (i: number) => (kinds[i] === "account" ? 0 : kinds[i] === null ? 1 : 2);
  const byRank = (indexes: readonly number[]) => [...indexes].sort((a, b) => rank(a) - rank(b));
  const chain = byRank(pickedByChain(input));
  if (chain.length > 0) return rule(chain[0]!, "proof", "balance-chain", chain);
  const [first] = input.amounts;
  const equal = input.amounts.every((c) => c.cells.every((cell, row) => same(cell, first!.cells[row]!)));
  // One named as the purchase or a conversion alone proves no debit.
  const plain = byRank(all).find((i) => rank(i) < 2);
  const only =
    input.amounts.length === 1 && kinds[0] !== "original" && kinds[0] !== "converted" ? 0 : undefined;
  const sure = equal ? (plain ?? only) : undefined;
  if (sure !== undefined)
    return rule(sure, "proof", input.amounts.length > 1 ? "same-in-all-rows" : "one-reading");
  if (answer !== undefined) return rule(answer, "person", "person-answer");
  // A name never proves which amount changed the account: it only puts that variant first.
  const alive = byRank(all).map(String);
  const open = makeRule<string>({ field: "amount", value: null, basis: "open", because: "no-proof", alive });
  return { rule: open, index: null, chain: [] };
}

/**
 * Several amounts that differ, a conversion aside: a currency column not named as the account's may speak of the
 * purchase, so it neither proves the debited currency nor is silently ignored.
 */
function severalAmounts(input: AmountsInput, kinds: readonly HeaderKind[]): boolean {
  const [first, ...rest] = input.amounts.filter((_, i) => kinds[i] !== "converted");
  return rest.some((column) => column.cells.some((cell, row) => !same(cell, first!.cells[row]!)));
}

interface CurrencyVerdict {
  readonly rule: Rule<string>;
  /** A header or a line says the code for every row; otherwise each row needs its own. */
  readonly everyRow: boolean;
  /** Codes a line, or a column named as the account's, says for the account. */
  readonly stated: ReadonlySet<string>;
  readonly marks: CurrencyFileMark[];
  readonly contradiction: Contradiction | null;
}

function currencyRule(
  input: AmountsInput,
  column: ColumnVerdict,
  amounts: readonly Source[],
  currencies: readonly Source[],
  several: boolean,
): CurrencyVerdict {
  const lines = noEvidence();
  for (const line of input.lines ?? []) add(lines, mentionOf(line, "line"));
  const parts = [...amounts, ...currencies].flatMap((source) => [source.named, source.printed]);
  const file = merge([lines, ...parts]);
  const debited = column.index === null ? null : amounts[column.index]!;
  // Its own currency column: one named as the account's, or any that is no purchase's beside the only amount.
  const paired = currencies.filter(
    (s) => s.kind === "account" || (amounts.length === 1 && !isPurchase(s.kind)),
  );
  // The purchase and a conversion in a third currency never say the account's, though they may spoil a proof.
  const debit = (source: Source) => !isPurchase(source.kind) && source.kind !== "converted";
  // Beside several amounts a currency column not named as the account's gives no code, but may still spoil one.
  const speaking = currencies.map((s) =>
    !several || s.kind === "account"
      ? s
      : {
          ...s,
          named: { ...s.named, codes: new Set<string>() },
          printed: { ...s.printed, codes: new Set<string>() },
        },
  );
  const sources = [...amounts, ...speaking].filter(debit);
  const proving = merge([lines, ...sources.flatMap((s) => [s.named, s.printed])]);
  // The chain's column says its code. Equal columns the chain cannot tell apart speak only with one voice.
  const picked = column.chain.map((i) => amounts[i]!);
  const voice = (source: Source) => [...merge([source.named, source.printed]).codes].sort().join();
  const agreed = picked.every((source) => voice(source) === voice(picked[0]!));
  const spoken = debited ? [...(picked.length === 0 ? [debited] : agreed ? picked : []), ...paired] : [];
  const own = merge(spoken.flatMap((s) => [s.named, s.printed]));

  let code: string | null = null;
  let because: Because = "printed-code";
  let everyRow = false;
  if (picked.length > 0 && own.codes.size > 0) {
    // A sign or an unreadable cell that may speak of the debit spoils the column's code too.
    // A currency column that is not named as the account's may be the purchase's: any other code spoils it.
    const unnamed = paired.some((source) => source.kind !== "account");
    const both = merge([own, proving]);
    code = soleCode(unnamed ? both : { ...both, codes: own.codes });
    because = "balance-chain";
    everyRow = agreed && picked[0]!.named.codes.size > 0;
  } else if (proving.codes.size > 0) {
    code = soleCode(file);
    everyRow = lines.codes.size > 0 || (debited?.named.codes.size ?? 0) > 0;
  }

  const marks: CurrencyFileMark[] = [];
  if (file.codes.size > 1) marks.push("codes-differ");
  if (file.unknown) marks.push("unknown-currency");
  const chosen = input.chosenCurrency ?? null;
  // The purchase and a conversion say nothing against the chosen account either.
  const ofDebit = [...amounts, ...currencies].filter(debit).flatMap((s) => [s.named, s.printed]);
  const debitSaid = merge([lines, ...ofDebit]);
  const against =
    chosen !== null &&
    (code !== null ? code !== chosen : debitSaid.codes.size > 0 && !debitSaid.codes.has(chosen));
  if (against) marks.push("account-currency-differs");
  const contradiction = against
    ? Object.freeze({
        chosen,
        file: Object.freeze([...(code ? [code] : debitSaid.codes)]),
        example: debitSaid.example,
      })
    : null;

  const account = [...amounts, ...currencies].filter((source) => source.kind === "account");
  const stated = merge([lines, ...account.flatMap((s) => [s.named, s.printed])]).codes;

  if (code !== null) {
    const byAmount = merge(amounts.filter(debit).flatMap((s) => [s.named, s.printed])).codes;
    if (chosen === null && !stated.has(code) && !byAmount.has(code)) marks.push("account-currency-unnamed");
    const rule = makeRule<string>({ field: "currency", value: code, basis: "proof", because });
    return { rule, everyRow, stated, marks, contradiction };
  }
  // Order only: the chosen account, the bank's country, the codes of the file, then what the signs allow.
  const country = COUNTRY_CURRENCY[input.country ?? ""];
  const signed = [...file.shared].flat();
  const found = [chosen, country, ...own.codes, ...proving.codes, ...file.codes, ...signed];
  const known = found.filter((value): value is string => !!value && isCurrencyCode(value));
  // A sign narrows the list, and the account or country that fits it goes first.
  const fitting =
    signed.length > 0 ? known.filter((v) => signed.includes(v) || file.codes.has(v) || v === chosen) : known;
  const alive = [...new Set(fitting.length > 0 ? fitting : COMMON_CODES)];
  const rule = makeRule<string>({
    field: "currency",
    value: null,
    basis: "open",
    because: "no-proof",
    alive,
  });
  return { rule, everyRow: false, stated, marks, contradiction };
}

/** Whether the printed rate turns some other amount of the row into this one, read either way. */
function rateFits(amount: Decimal, rate: Decimal, others: readonly Decimal[]): boolean {
  const target = amount.abs();
  const limit = target.times(RATE_TOLERANCE);
  const near = (value: Decimal) => value.abs().minus(target).abs().lte(limit);
  return others.some((other) => near(other.times(rate)) || near(other.div(rate)));
}

function read(input: AmountsInput, answers: Answers): AmountsReading {
  const length = assertInput(input);
  const amounts = input.amounts.map((c) => sourceOf(c.header, c.beside));
  const currencies = (input.currencies ?? []).map((c) => sourceOf(c.header, c.cells));
  const kinds = amounts.map((source) => source.kind);
  const column = columnRule(input, kinds, answers.column);
  const several = severalAmounts(input, kinds);
  const found = currencyRule(input, column, amounts, currencies, several);
  const currency =
    answers.currency === undefined
      ? found.rule
      : makeRule<string>({
          field: "currency",
          value: answers.currency,
          basis: "person",
          because: "person-answer",
        });

  const debited = column.index;
  const purchases = [...kinds.keys()].filter((i) => isPurchase(kinds[i]!) && i !== debited);
  const original = purchases.length === 1 ? purchases[0]! : null;
  const originalCurrencies = currencies.filter((source) => isPurchase(source.kind));
  // The only amount, or one printed twice, may be the purchase itself, unless the balances prove it or a name says
  // the account.
  const single = input.amounts.length === 1 || column.rule.because === "same-in-all-rows";
  const mayBePurchase = single && column.chain.length === 0 && !kinds.includes("account") && debited !== null;
  // Currency columns that speak of the debited amount, row by row.
  const debitedKind = debited === null ? null : kinds[debited]!;
  const rowSources = [
    ...currencies.filter((s) =>
      isPurchase(s.kind)
        ? isPurchase(debitedKind)
        : s.kind === "account" || !several || debitedKind !== "account",
    ),
    ...(debited === null ? [] : [amounts[debited]!]),
  ];
  const converted = [...kinds.keys()].filter((i) => kinds[i] === "converted" && i !== debited);

  const rows = Array.from({ length }, (_, row): AmountRow => {
    const marks: AmountMark[] = [];
    let amount: Decimal | null = null;
    if (debited === null) marks.push("amount-column-open");
    else {
      amount = input.amounts[debited]!.cells[row]?.value ?? answers.entered?.get(row) ?? null;
      if (amount === null) marks.push("no-amount");
    }
    let code = currency.value;
    const cellOf = (i: number) => input.amounts[i]!.cells[row]?.value;
    let purchase: AmountRow["original"] = null;
    // A purchase in another currency than the account's is no operation until the person types the debited amount
    // (IMP-06 FR 3). Where the purchase's own column is the only amount, the file must name the account's currency;
    // else the row just differs from the answer.
    const spent = mayBePurchase ? cellOf(debited!) : undefined;
    const boughtIn = new Set(originalCurrencies.flatMap((s) => s.rows[row]?.codes ?? []));
    const elsewhere = code !== null && boughtIn.size > 0 && (boughtIn.size > 1 || !boughtIn.has(code));
    const aside = !!spent && elsewhere && (!isPurchase(debitedKind) || found.stated.has(code!));
    if (aside) {
      const [one] = boughtIn;
      purchase = Object.freeze({ amount: spent!, currency: boughtIn.size === 1 ? one! : null });
      amount = answers.entered?.get(row) ?? null;
      if (amount === null) marks.push("no-amount");
      if (purchase.currency === null) marks.push("original-currency-unknown");
    }
    const speaking = aside ? rowSources.filter((s) => !originalCurrencies.includes(s)) : rowSources;
    const said = speaking.map((source) => source.rows[row]).filter((m): m is Mention => !!m);
    if (code === null) marks.push("currency-open");
    else if (said.some(({ codes }) => codes.some((c) => c !== code))) {
      code = null;
      marks.push("row-code-differs");
    } else if (currency.basis === "proof" && !found.everyRow && !said.some((m) => m.codes.length > 0)) {
      code = null;
      marks.push("no-code-in-row");
    } else if (
      currency.basis === "person" &&
      !aside &&
      said.length === 0 &&
      found.marks.includes("codes-differ")
    ) {
      // The person's currency stands, but the other rows print several: this one is looked at.
      marks.push("no-code-in-row");
    }
    // A sign or a word that does not fit is no code: the currency stands, but a person looks at the row.
    if (code !== null && said.some((mention) => !allows(mention, code!))) marks.push("row-code-differs");
    const bought = original === null ? undefined : cellOf(original);
    if (bought) {
      const sources = [...originalCurrencies, amounts[original!]!];
      const codes = new Set(sources.flatMap((s) => s.rows[row]?.codes ?? [...s.named.codes]));
      const [one] = codes;
      purchase = Object.freeze({ amount: bought, currency: codes.size === 1 ? one! : null });
      if (purchase.currency === null) marks.push("original-currency-unknown");
    }
    if (amount && !amount.isZero()) {
      const rate = input.rates?.[row];
      const others = [...kinds.keys()].flatMap((i) => (i !== debited && cellOf(i)) || []);
      const against = converted.some((i) => {
        const value = cellOf(i);
        const [printed] = amounts[i]!.named.codes;
        return value && printed === code && !rateFits(amount!, new Decimal("1"), [value]);
      });
      if (against || (rate && !rate.isZero() && others.length > 0 && !rateFits(amount, rate, others)))
        marks.push("rate-mismatch");
    }
    const digits = code === null ? null : minorDigits(code);
    if (amount && digits !== null && amount.decimalPlaces() > digits) marks.push("beyond-currency-digits");
    return Object.freeze({
      amount,
      currency: code,
      fractionDigits: digits,
      original: purchase,
      marks: Object.freeze(marks),
    });
  });

  return Object.freeze({
    column: column.rule,
    currency,
    rows: Object.freeze(rows),
    marks: Object.freeze(found.marks),
    contradiction: found.contradiction,
    review: found.marks.length > 0 || rows.some((row) => row.marks.length > 0),
    input,
    answers,
  });
}

export const decideAmounts = (input: AmountsInput): AmountsReading => read(input, {});

export type AmountsAnswer =
  | { readonly field: "column"; readonly value: number }
  | { readonly field: "currency"; readonly value: string }
  /** The debited amount of one row that prints none; it fills that row only. */
  | { readonly field: "amount"; readonly row: number; readonly value: Decimal };

/** Amounts typed for one column or currency, and a column's currency, are not those of another. */
function keptBeside(answers: Answers, answer: Exclude<AmountsAnswer, { field: "amount" }>): Answers {
  const { column, currency, entered } = answers;
  if (answer.field === "currency") {
    const changed = currency !== undefined && currency !== answer.value;
    return changed && entered ? { ...(column === undefined ? {} : { column }) } : answers;
  }
  const another = column !== undefined && column !== answer.value;
  return currency === undefined || another ? {} : { currency };
}

/** The person's answer. A proof is never overridden: an answer against it is refused. */
export function answerAmounts(reading: AmountsReading, answer: AmountsAnswer): AmountsReading {
  const { input, answers } = reading;
  if (answer.field === "amount") {
    const row = reading.rows[answer.row];
    // A row without an amount, or one that shows what the person typed before.
    const typed = !!row?.amount && row.amount === answers.entered?.get(answer.row);
    if (!row?.marks.includes("no-amount") && !typed) throw new AmountsError("AMOUNTS_NO_FIELD", answer.row);
    const entered = new Map(answers.entered).set(answer.row, answer.value);
    return read(input, { ...answers, entered });
  }
  const rule = answer.field === "column" ? reading.column : reading.currency;
  if (rule.basis === "proof") {
    if (rule.value !== String(answer.value)) throw new AmountsError("AMOUNTS_PROVEN");
    return reading;
  }
  const valid = answer.field === "column" ? !!input.amounts[answer.value] : isCurrencyCode(answer.value);
  if (!valid) throw new AmountsError("AMOUNTS_NO_FIELD");
  return read(input, { ...keptBeside(answers, answer), [answer.field]: answer.value });
}

export interface AmountQuestion {
  readonly field: "column" | "currency";
  /** The likelier first; none is chosen. */
  readonly variants: readonly string[];
  /** The currency the card fills in from the chosen account; the person still confirms it. */
  readonly prefill: string | null;
  /** The currency is asked together with the choice of the account (ENG-05 FR 3). */
  readonly withAccount: boolean;
  /** A row to show. */
  readonly example: number;
}

/** One question per open field of the table. */
export function amountQuestions(reading: AmountsReading): readonly AmountQuestion[] {
  const chosen = reading.input.chosenCurrency ?? null;
  return (["column", "currency"] as const).flatMap((field) => {
    const rule = reading[field];
    if (rule.basis !== "open") return [];
    const differ = (row: number) =>
      reading.input.amounts.some((c) => !same(c.cells[row]!, reading.input.amounts[0]!.cells[row]!));
    const example =
      field === "column"
        ? Math.max(
            reading.rows.findIndex((_, row) => differ(row)),
            0,
          )
        : 0;
    const prefill = field === "currency" && chosen && rule.alive[0] === chosen ? chosen : null;
    return [
      Object.freeze({ field, variants: rule.alive, prefill, withAccount: field === "currency", example }),
    ];
  });
}
