// The currency of the chosen amount column, and the purchase kept beside it (ENG-06 FR 9; IMP-06 FR 3). The search
// decides which column changed the account; this only says in which currency, and which rows print no amount of the
// account. In doubt the currency stays open: a number of the purchase is never silently the account's. Every pass is
// linear in the rows. The cells and amounts here are file content: never logged or put in an error.
import { Decimal, isCurrencyCode } from "@willowsum/domain-kernel";

import {
  decideAmounts,
  answerAmounts,
  MAX_AMOUNT_COLUMNS,
  type AmountColumn,
  type AmountMark,
  type AmountsReading,
  type Contradiction,
  type CurrencyFileMark,
} from "../currency/decide.ts";
import { headerKind, mentionOf, minorDigits, type HeaderKind, type Mention } from "../currency/mention.ts";
import { COMMON_CODES } from "../currency/words.ts";
import { makeRule, type Rule } from "../facts/rule.ts";
import { readNumberCell } from "../numbers/column.ts";
import { isNoValue } from "../table/values.ts";
import { columnsOfAmount, type AmountColumns, type ColumnIndex } from "./enumerate.ts";
import { besideOf, type Figure, type Table } from "./roles.ts";

/** `one`: the account holds one currency. `by-row`: several, each operation in its row's code, `rest` without one. */
export type CurrencyChoice =
  { readonly kind: "one"; readonly code: string } | { readonly kind: "by-row"; readonly rest: string | null };

export interface DebitedAnswer {
  readonly record: number;
  /** Signed. */
  readonly value: Decimal;
}

export interface Purchase {
  /** Without a sign. */
  readonly amount: Decimal;
  readonly currency: string | null;
}

export interface RowMoney {
  readonly currency: string | null;
  readonly original: Purchase | null;
  readonly marks: readonly AmountMark[];
}

export interface ByRowCurrency {
  readonly value: null;
  readonly basis: "person";
  readonly rest: string | null;
}

export interface MoneyResult {
  readonly currency: Rule<string> | ByRowCurrency;
  readonly marks: readonly CurrencyFileMark[];
  readonly contradiction: Contradiction | null;
  /** The chosen account's currency, filled into an open field; the person still confirms it. */
  readonly prefill: string | null;
  readonly review: boolean;
  /** Records that print no amount of the account: a typed one makes each an operation. */
  readonly typable: readonly number[];
}

export interface MoneyInput {
  readonly cells: readonly (readonly string[])[];
  readonly table: Table;
  readonly amount: AmountColumns;
  readonly balance: ColumnIndex | null | undefined;
  /** The balance chain proves the amount column: the account then holds one currency. */
  readonly chain: boolean;
  /** Records the chain does not verify: no balance stands before them. */
  readonly unverified: readonly number[];
  /** The records the chosen columns read as operations. */
  readonly operations: readonly number[];
  readonly lines: readonly string[];
  readonly chosenCurrency: string | null;
  readonly country: string | null;
  readonly answer: CurrencyChoice | undefined;
  readonly debited: readonly DebitedAnswer[];
}

export interface Money {
  readonly money: MoneyResult;
  /** By record, of every record that is or may become an operation. */
  readonly rows: ReadonlyMap<number, RowMoney>;
  /** Records of `typable` that nothing is typed for: no operations. */
  readonly excluded: ReadonlySet<number>;
  readonly typed: ReadonlyMap<number, Decimal>;
  /** The choices of an asked and unanswered currency field. */
  readonly ask: readonly CurrencyChoice[] | null;
  /** Operations of `by-row` with no code and no `rest`. */
  readonly withoutCode: readonly number[];
}

/** A commission or a rate is no second amount. Leaving a column out only makes the reading more careful. */
const FEE_OR_RATE = ["fee", "commission", "rate", "комісія", "комісії", "комісій", "курс"];
/** A converted figure may differ from the debited one by this share. */
const TOLERANCE = new Decimal("0.01");

interface Said {
  readonly text: string;
  readonly mention: Mention;
}

const codesOf = (said: readonly Said[]): string[] => [...new Set(said.flatMap((s) => s.mention.codes))];
const sole = (codes: readonly string[]): string | null => (codes.length === 1 ? codes[0]! : null);

/** Whether a printed text leaves this code possible. */
const allows = ({ mention }: Said, code: string): boolean =>
  (mention.codes.length > 0 || mention.shared.some((candidates) => candidates.length > 0)) &&
  mention.codes.every((own) => own === code) &&
  mention.shared.every((candidates) => candidates.includes(code));

interface Column {
  readonly column: number;
  readonly header: string;
  readonly kind: HeaderKind;
  readonly values: (record: number) => Decimal | null;
  readonly unread: (record: number) => boolean;
  readonly beside: (record: number) => string | null;
}

const isPurchase = (kind: HeaderKind): boolean => kind === "original" || kind === "purchase";

function assertCode(code: string | null, refuse: () => Error): void {
  if (code !== null && !isCurrencyCode(code)) throw refuse();
}

export function moneyOf(input: MoneyInput, refuse: () => Error): Money {
  const { cells, table, chain, chosenCurrency: chosen } = input;
  const mentions = new Map<string, Mention>();
  const said = (text: string | null): Said | null => {
    if (text === null || isNoValue(text)) return null;
    let mention = mentions.get(text);
    if (!mention) mentions.set(text, (mention = mentionOf(text, "cell")));
    return { text, mention };
  };

  const rowOf = new Map(table.data.map((record, row) => [record, row]));
  const columnOf = (figure: Figure): Column => {
    const { column } = figure;
    const cell = (record: number) => cells[record]![column] ?? "";
    // A header line taken for a row has no place among the data rows.
    const value = (record: number) => {
      const row = rowOf.get(record);
      if (row !== undefined) return figure.values[row]!;
      const { reading } = readNumberCell(figure.number, cell(record));
      return reading.kind === "value" ? reading.value : null;
    };
    return {
      column,
      header: table.headers[column]!,
      kind: headerKind(table.headers[column]!),
      values: value,
      unread: (record) => value(record) === null && !isNoValue(cell(record)),
      beside: (record) => (figure.number.excel ? null : besideOf(cell(record))),
    };
  };

  const own = columnsOfAmount(input.amount).map((column) => columnOf(table.figures.get(column)!));
  const header = own.map((c) => c.header).join(" / ");
  const kind = headerKind(header);
  const sideOf = (record: number) => own.find((c) => c.values(record) !== null) ?? own[0]!;
  const amountOf = (record: number) => sideOf(record).values(record);
  const besideA = (record: number) => said(sideOf(record).beside(record));

  const taken = new Set(own.map((c) => table.figures.get(c.column)!.sameAs));
  const others = [...table.figures.values()]
    .filter((figure) => {
      const { column, hint } = figure;
      if (figure.excluded || figure.sameAs !== column || taken.has(column)) return false;
      if (column === input.balance || hint.balance || hint.contradicts || hint.quantity) return false;
      const name = table.headers[column]!.toLowerCase();
      return !FEE_OR_RATE.some((word) => name.split(/[^\p{L}]+/u).includes(word));
    })
    .map((figure) => ({ ...columnOf(figure), hint: figure.hint }))
    .filter(
      (c) =>
        c.kind !== null ||
        c.hint.amount ||
        mentionOf(c.header, "header").codes.length > 0 ||
        table.data.some((record) => said(c.beside(record)) !== null),
    )
    .slice(0, MAX_AMOUNT_COLUMNS - 1);

  // Rows that print another money and nothing in the amount column: no operation until the person types one.
  const operations = new Set(input.operations);
  const lacking = table.data.filter(
    (record, row) =>
      !table.optional[row] &&
      !operations.has(record) &&
      own.every((c) => isNoValue(cells[record]![c.column] ?? "")) &&
      others.some((c) => c.unread(record) || (c.values(record) !== null && !c.values(record)!.isZero())),
  );
  const records = [...input.operations, ...lacking].sort((a, b) => a - b);

  // A column of three letters that are mostly no currency (kinds of operation) is not read as one.
  const currencies = table.currencies
    .filter((column) => {
      const filled = records.flatMap((record) => said(cells[record]![column] ?? "") ?? []);
      const money = filled.filter(({ mention }) => mention.codes.length + mention.shared.flat().length > 0);
      return money.length * 2 > filled.length;
    })
    .map((column) => ({ column, kind: headerKind(table.headers[column]!) }));
  const textsOf = (record: number, columns: typeof currencies) =>
    columns.flatMap(({ column }) => said(cells[record]![column] ?? "") ?? []);
  // The currency of the account says nothing of a column of purchases.
  const accountColumns = isPurchase(kind) ? [] : currencies.filter((c) => c.kind === "account");
  // A purchase's currency column speaks of the amount only where the amount is the purchase or stands alone.
  const speaking = currencies.filter((c) =>
    isPurchase(kind) ? c.kind !== "account" : !isPurchase(c.kind) || others.length === 0,
  );
  /** What the row says of the currency of the amount itself. */
  const ownTexts = (record: number): Said[] => {
    const beside = besideA(record);
    const account = textsOf(record, accountColumns);
    return [...(beside ? [beside] : []), ...(account.length > 0 ? account : textsOf(record, speaking))];
  };
  const allTexts = (record: number): Said[] => {
    const beside = besideA(record);
    return [...(beside ? [beside] : []), ...textsOf(record, currencies)];
  };

  // What the names say: of the amount column, of the lines above, of the other money columns.
  const balanceHeader = typeof input.balance === "number" ? [table.headers[input.balance]!] : [];
  const lineCodes = [
    ...new Set([...input.lines, ...balanceHeader].flatMap((l) => mentionOf(l, "line").codes)),
  ];
  const headerCode = sole(mentionOf(header, "header").codes);
  const accountSaid = records.flatMap((record) => textsOf(record, accountColumns));
  const accountCode =
    accountSaid.length > 0 && accountSaid.every((s) => sole(s.mention.codes) !== null)
      ? sole(codesOf(accountSaid))
      : null;
  const named =
    headerCode !== null && accountCode !== null && headerCode !== accountCode
      ? null
      : (headerCode ?? accountCode);
  const codeOfColumn = (c: Column) => {
    const inName = mentionOf(c.header, "header").codes;
    const beside = records.flatMap((record) => said(c.beside(record)) ?? []);
    return sole([...new Set([...inName, ...codesOf(beside)])]);
  };
  const otherCodes = new Map(others.map((c) => [c.column, codeOfColumn(c)]));

  const texts = records.flatMap(allTexts);
  const rowCodes = codesOf(records.flatMap(ownTexts));
  const everyRowOwn = records.every((record) => ownTexts(record).some((s) => s.mention.codes.length > 0));
  const names = [
    ...new Set(
      [named, ...lineCodes, ...otherCodes.values(), chosen].filter((code): code is string => code !== null),
    ),
  ];
  const fileCodes = [...new Set([...(named ? [named] : []), ...lineCodes])];
  const differs =
    fileCodes.length > 1 ||
    codesOf(texts).length > 1 ||
    texts.some((text) => names.some((code) => !allows(text, code)));

  let proven: string | null = null;
  if (!chain) {
    const code = sole([...new Set([...fileCodes, ...rowCodes])]);
    if (!differs && (fileCodes.length > 0 || everyRowOwn)) proven = code;
  } else if (fileCodes.length > 0) {
    proven = sole(fileCodes);
  } else if (chosen !== null) {
    // The person's account proves it only where the file prints that code too.
    if (rowCodes.includes(chosen)) proven = chosen;
  } else {
    proven = sole(rowCodes);
  }

  // The choices of the field, the likelier first; none is chosen.
  const hasRowCodes = records.some((record) => ownTexts(record).length > 0);
  const rest = chosen ?? sole(lineCodes);
  const byRow: CurrencyChoice = { kind: "by-row", rest };
  const ones = (codes: readonly (string | null)[]): CurrencyChoice[] =>
    [...new Set(codes.filter((code): code is string => code !== null))].map((code) => ({
      kind: "one",
      code,
    }));
  const otherAccount =
    kind !== "account" &&
    others.some((c) => {
      const code = otherCodes.get(c.column)!;
      return c.kind === "account" || (code !== null && (chosen === null || code === chosen));
    });
  const likely = chosen !== null ? [chosen] : lineCodes.length > 0 ? lineCodes : rowCodes;
  const variants: CurrencyChoice[] = named
    ? ones([named])
    : chain
      ? ones([chosen, ...lineCodes, ...rowCodes])
      : [...(hasRowCodes ? [byRow] : []), ...(otherAccount ? [] : ones(likely))];
  const conflict = chain
    ? rowCodes.length + fileCodes.length > 0
    : differs || (rowCodes.length > 0 && !everyRowOwn && fileCodes.length === 0);
  const asked = proven === null && conflict && variants.length > 0;

  const { answer } = input;
  if (answer?.kind === "one") {
    assertCode(answer.code, refuse);
    if (answer.code === null || (proven !== null && answer.code !== proven)) throw refuse();
  } else if (answer) {
    if (answer.kind !== "by-row" || chain || !hasRowCodes) throw refuse();
    assertCode(answer.rest, refuse);
    const against = proven !== null && answer.rest !== null && answer.rest !== proven;
    if (against && !everyRowOwn) throw refuse();
  }
  const mode: CurrencyChoice | null = answer ?? (proven ? { kind: "one", code: proven } : null);

  // The other column that may hold the purchase: a converted figure and the account's own are none.
  const bought = others.filter((c) => c.kind !== "converted" && c.kind !== "account");
  const purchases = bought.filter((c) => isPurchase(c.kind));
  const candidate = bought.length === 1 ? bought[0]! : purchases.length === 1 ? purchases[0]! : null;
  const purchaseColumns = currencies.filter((c) => isPurchase(c.kind));
  const purchaseIn = (record: number, currency: string): Purchase | null => {
    const value = candidate?.values(record) ?? null;
    if (!candidate || value === null || value.isZero()) return null;
    const beside = said(candidate.beside(record));
    const foreign = codesOf(allTexts(record)).filter((code) => code !== currency);
    const code =
      sole(beside?.mention.codes ?? []) ??
      otherCodes.get(candidate.column) ??
      sole(codesOf(textsOf(record, purchaseColumns))) ??
      sole(foreign);
    const amount = amountOf(record);
    const another = !amount || !value.abs().equals(amount.abs()) || (code !== null && code !== currency);
    const differs = foreign.length > 0 || allTexts(record).some((text) => !allows(text, currency));
    return (isPurchase(candidate.kind) && another) || differs
      ? Object.freeze({ amount: value.abs(), currency: code })
      : null;
  };

  // Rows whose number is the purchase's under «the account holds C only».
  const aside = new Map<number, Purchase>();
  if (mode?.kind === "one") {
    const C = mode.code;
    const debitedName = (named === C || kind === "account") && others.length > 0;
    const unverified = new Set(input.unverified);
    for (const record of input.operations) {
      // The balance proves the rows it verifies, whatever their codes and the other columns say.
      if (chain && !unverified.has(record)) continue;
      const texts = allTexts(record);
      const amount = amountOf(record);
      if (!amount) continue;
      // Another column that is of the account, or says it is in C, prints another figure: a row without C is not in C.
      const elsewhere =
        named !== C &&
        kind !== "account" &&
        others.some((c) => {
          const code = otherCodes.get(c.column);
          const inC =
            c.kind === "account" ? code === null || code === C : c.kind === "converted" && code === C;
          if (!inC) return false;
          const value = c.values(record);
          // A purchase that the column of the account leaves empty is confirmed by nothing.
          if (value === null) return c.kind === "account" && isPurchase(kind);
          return !value.abs().equals(amount.abs());
        });
      const printed = ownTexts(record);
      if (elsewhere && !(printed.length > 0 && printed.every((text) => allows(text, C)))) {
        const code = sole(codesOf(texts).filter((other) => other !== C));
        aside.set(record, Object.freeze({ amount: amount.abs(), currency: code }));
        continue;
      }
      if (chain || debitedName || texts.every((text) => allows(text, C))) continue;
      const value = candidate?.values(record) ?? null;
      if (!isPurchase(kind) && value && !value.isZero() && !value.abs().equals(amount.abs())) continue;
      const code = sole(codesOf(texts).filter((other) => other !== C));
      aside.set(record, Object.freeze({ amount: amount.abs(), currency: code }));
    }
  }
  const typable = [...lacking, ...aside.keys()].sort((a, b) => a - b);

  const open = new Set(typable);
  const typed = new Map<number, Decimal>();
  for (const { record, value } of input.debited) {
    const valid = value instanceof Decimal && value.isFinite() && !value.isZero();
    if (!valid || !open.has(record) || typed.has(record)) throw refuse();
    typed.set(record, value);
  }
  const excluded = new Set(typable.filter((record) => !typed.has(record)));

  const converted = others.filter((c) => c.kind === "converted");
  const withoutCode: number[] = [];
  const rows = new Map<number, RowMoney>();
  for (const record of records) {
    if (excluded.has(record)) continue;
    if (!mode) {
      rows.set(record, { currency: null, original: null, marks: [] });
      continue;
    }
    const marks: AmountMark[] = [];
    const texts = ownTexts(record);
    let currency: string | null = mode.kind === "one" ? mode.code : null;
    if (mode.kind === "by-row") {
      const codes = codesOf(texts);
      const fits = (code: string | null) => code !== null && texts.every((text) => allows(text, code));
      currency = sole(codes) ?? (codes.length === 0 && fits(mode.rest) ? mode.rest : null);
      if (currency !== null && !fits(currency)) currency = null;
      if (currency === null) {
        marks.push(texts.length > 0 ? "row-code-differs" : "no-code-in-row");
        if (codes.length === 0 && mode.rest === null) withoutCode.push(record);
      }
    }
    const amount = typed.get(record) ?? amountOf(record);
    let original: Purchase | null = aside.get(record) ?? null;
    if (!original && currency !== null) original = purchaseIn(record, currency);
    if (original && original.currency === null) marks.push("original-currency-unknown");
    if (currency !== null) {
      if (!original && texts.some((text) => !allows(text, currency))) marks.push("row-code-differs");
      if (amount && amount.decimalPlaces() > minorDigits(currency)) marks.push("beyond-currency-digits");
      const off = converted.some((c) => {
        const value = c.values(record);
        if (!value || !amount || otherCodes.get(c.column) !== currency) return false;
        return value.abs().minus(amount.abs()).abs().gt(amount.abs().times(TOLERANCE));
      });
      if (off) marks.push("rate-mismatch");
    }
    rows.set(record, Object.freeze({ currency, original, marks: Object.freeze(marks) }));
  }

  // The marks about the file as a whole and a contradiction with the chosen account are those of `decideAmounts`.
  const columnData = (c: Column): AmountColumn => ({
    header: c.header,
    cells: records.map((record) => {
      const value = c.values(record);
      return value === null ? null : { value, sign: null, word: null };
    }),
    beside: records.map(c.beside),
  });
  const first: AmountColumn = {
    header,
    cells: records.map((record) => {
      const value = amountOf(record);
      return value === null ? null : { value, sign: null, word: null };
    }),
    beside: records.map((record) => besideA(record)?.text ?? null),
  };
  let decided: AmountsReading = decideAmounts({
    amounts: [first, ...others.map(columnData)],
    currencies: currencies.map(({ column }) => ({
      header: table.headers[column]!,
      cells: records.map((record) => cells[record]![column] ?? ""),
    })),
    lines: [...input.lines, ...balanceHeader],
    chosenCurrency: chosen,
    country: input.country,
  });
  if (decided.column.value !== "0") decided = answerAmounts(decided, { field: "column", value: 0 });

  const code = mode?.kind === "one" ? mode.code : null;
  const contradiction =
    chosen !== null && code !== null && code !== chosen
      ? Object.freeze({ chosen, file: Object.freeze([code]), example: null })
      : decided.contradiction;

  const currency: Rule<string> | ByRowCurrency =
    mode?.kind === "by-row"
      ? Object.freeze({ value: null, basis: "person" as const, rest: mode.rest })
      : proven !== null
        ? makeRule<string>({
            field: "currency",
            value: proven,
            basis: "proof",
            because: chain ? "balance-chain" : "printed-code",
          })
        : answer?.kind === "one"
          ? makeRule<string>({
              field: "currency",
              value: answer.code,
              basis: "person",
              because: "person-answer",
            })
          : makeRule<string>({
              field: "currency",
              value: null,
              basis: "open",
              because: "no-proof",
              alive: openCodes(variants, chosen),
            });
  const offered = variants.length === 0 || variants.some((v) => v.kind === "one" && v.code === chosen);
  return {
    money: Object.freeze({
      currency,
      marks: decided.marks,
      contradiction,
      prefill: currency.basis === "open" && offered ? chosen : null,
      review:
        (hasRowCodes && differs) ||
        typable.length > 0 ||
        contradiction !== null ||
        decided.marks.length > 0 ||
        [...rows.values()].some((row) => row.marks.length > 0),
      typable: Object.freeze(typable),
    }),
    rows,
    excluded,
    typed,
    ask: asked && !answer ? variants : null,
    withoutCode,
  };
}

function openCodes(variants: readonly CurrencyChoice[], chosen: string | null): readonly string[] {
  const codes = variants.flatMap((v) => (v.kind === "one" ? [v.code] : []));
  if (codes.length > 0) return codes;
  return chosen !== null && isCurrencyCode(chosen) ? [chosen] : COMMON_CODES;
}
