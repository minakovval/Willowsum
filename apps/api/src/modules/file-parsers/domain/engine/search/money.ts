// The currency of the chosen amount column, and the purchase kept beside it (ENG-06 FR 9; IMP-06 FR 3). The search
// decides which column changed the account; this only says in which currency, and which rows print no amount of the
// account. In doubt the currency stays open: a number of the purchase is never silently the account's. Every pass is
// linear in the rows. The cells and amounts here are file content: never logged or put in an error.
import {
  AMOUNT_MAX_INTEGER_DIGITS,
  AMOUNT_MAX_SCALE,
  Decimal,
  isCurrencyCode,
} from "@willowsum/domain-kernel";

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
import {
  headerKind,
  isCurrencyText,
  mentionOf,
  minorDigits,
  namesCashback,
  type HeaderKind,
  type Mention,
} from "../currency/mention.ts";
import { headerCurrencies, sideCurrencies } from "../../debited.ts";
import { COMMON_CODES } from "../currency/words.ts";
import { exists } from "../dates/calendar.ts";
import { makeRule, type Rule } from "../facts/rule.ts";
import { readNumberCell } from "../numbers/column.ts";
import { MAX_SHAPED_CHARS } from "../table/shape.ts";
import { isNoValue } from "../table/values.ts";
import { namesCurrency } from "../words/currency.ts";
import { columnsOfAmount, type AmountColumns, type ColumnIndex } from "./enumerate.ts";
import { ratePurchaseOf } from "./rate-proof.ts";
import { besideOf, directionCell, namesFee, type Figure, type Table } from "./roles.ts";

/** `one`: the account holds one currency. `by-row`: several, each operation in its row's code, `rest` without one. */
export type CurrencyChoice =
  { readonly kind: "one"; readonly code: string } | { readonly kind: "by-row"; readonly rest: string | null };

export interface DebitedAnswer {
  readonly record: number;
  /** Signed. */
  readonly value: Decimal;
  /** The ISO date of the rate the sum was calculated at; absent for a sum a person typed. Only for `byRate` records. */
  readonly rateDate?: string;
}

/** A record with no amount of the account whose purchase the caller may convert at a rate. */
export interface RateRow {
  readonly record: number;
  /** The purchase, signed as the amount of the account would be. */
  readonly amount: Decimal;
  readonly currency: string;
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
  /** IMP-02 FR 9: the amount's own column names `named`, the row would be in `row`: its currency is left open. */
  readonly columnCurrency?: {
    readonly named: string;
    readonly codes: readonly string[];
    readonly row: string;
  };
  /** Informational: the typed sum was calculated at the rate of this date. It asks for no review. */
  readonly rateDate?: string;
}

export interface ByRowCurrency {
  readonly value: null;
  /** `proof`: a running balance of each currency holds by itself. */
  readonly basis: "person" | "proof";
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
  /** Records of `typable` where the purchase, its other currency and its sign are all known. */
  readonly byRate: readonly RateRow[];
}

export interface MoneyInput {
  readonly cells: readonly (readonly string[])[];
  readonly table: Table;
  readonly amount: AmountColumns;
  readonly balance: ColumnIndex | null | undefined;
  /** The balance chain proves the amount column: the account then holds one currency. */
  readonly chain: boolean;
  /** The printed rate proves the amount column (ENG-05 FR 2): its own code is the account's, as with the chain. */
  readonly byRate?: boolean;
  /** By record, the currency whose own chain the record stands in, where the chain proves several. */
  readonly parts?: ReadonlyMap<number, string> | null;
  /** Records the chain does not verify: no balance stands before them. */
  readonly unverified: readonly number[];
  /** The records the chosen columns read as operations. */
  readonly operations: readonly number[];
  /** The signed amount of each operation as the direction reads it, null while it is open. */
  readonly signed: ReadonlyMap<number, Decimal | null>;
  /** The direction is read from the printed signs alone: no words, no pair of columns. */
  readonly bySign: boolean;
  readonly lines: readonly string[];
  /** What the printed balances and totals say of their money, above the table or below it. */
  readonly printed: readonly Mention[];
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
  /** Records of `typable` that the caller may fill by a rate, whether or not the sign is known yet. */
  readonly calculable: ReadonlySet<number>;
  /** The choices of an asked and unanswered currency field. */
  readonly ask: readonly CurrencyChoice[] | null;
  /** Operations of `by-row` with no code and no `rest`. */
  readonly withoutCode: readonly number[];
}

/** A commission or a rate is no second amount. Leaving a column out only makes the reading more careful. */
const FEE_OR_RATE = ["fee", "commission", "rate", "комісія", "комісії", "комісій", "курс"];
/** The words that may stand beside a fee or a rate without making the figure a sum («Exchange rate», «Bank fee»). */
const BESIDE_FEE = [
  "bank",
  "exchange",
  "foreign",
  "conversion",
  "transaction",
  "service",
  "fx",
  "банку",
  "обміну",
];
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

const isFeeOrRate = (header: string): boolean => {
  const words = header.toLowerCase().split(/[^\p{L}]+/u);
  return FEE_OR_RATE.some((word) => words.includes(word));
};
/** Whether the name says a fee or a rate and nothing else: «Charged incl. fee» may be the debit itself. */
const isFeeOrRateAlone = (header: string): boolean => {
  const words = header.split(/[^\p{L}]+/u).filter((word) => word !== "");
  const known = (word: string) => FEE_OR_RATE.includes(word) || BESIDE_FEE.includes(word);
  return isFeeOrRate(header) && words.every((word) => known(word.toLowerCase()) || isCurrencyCode(word));
};
const isPurchase = (kind: HeaderKind): boolean => kind === "original" || kind === "purchase";

/** Whether a figure can be stored as an amount: the bound of the kernel. */
const isStorable = (value: Decimal): boolean =>
  value.e < AMOUNT_MAX_INTEGER_DIGITS && value.decimalPlaces() <= AMOUNT_MAX_SCALE;

/** Whether nothing a text says is against these currencies. A text that says nothing is against none. */
const admits = (codes: ReadonlySet<string>, { mention }: Said): boolean =>
  mention.codes.every((own) => codes.has(own)) &&
  mention.shared.every((candidates) => candidates.some((own) => codes.has(own)));

const isIsoDate = (text: string): boolean => {
  const parts = typeof text === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(text) : null;
  return !!parts && exists(Number(parts[1]), Number(parts[2]), Number(parts[3]));
};

function assertCode(code: string | null, refuse: () => Error): void {
  if (code !== null && !isCurrencyCode(code)) throw refuse();
}

export function moneyOf(input: MoneyInput, refuse: () => Error): Money {
  const { cells, table, chain } = input;
  // What is no code of the table chooses nothing, as in `decideAmounts`.
  const chosen =
    input.chosenCurrency !== null && isCurrencyCode(input.chosenCurrency) ? input.chosenCurrency : null;
  // Only the start of a text and that it is longer are read, so that is the key: long texts of one length share a hash.
  const known = new Map<string, Said | null>();
  const alike = new Map<string, Mention>();
  const said = (text: string | null): Said | null => {
    if (text === null) return null;
    const key = text.slice(0, MAX_SHAPED_CHARS + 1);
    let found = known.get(key);
    if (found === undefined) {
      const mention = isNoValue(key) ? null : mentionOf(key, "cell");
      const says = JSON.stringify(mention);
      if (mention && !alike.has(says)) alike.set(says, mention);
      known.set(key, (found = mention && { text: key, mention: alike.get(says)! }));
    }
    return found;
  };
  /** The texts of one row, each thing said once: a table may have hundreds of currency columns. */
  const distinct = (all: readonly (Said | null)[]): Said[] => {
    const once = new Map<Mention, Said>();
    for (const one of all) if (one && !once.has(one.mention)) once.set(one.mention, one);
    return [...once.values()];
  };
  const perRecord = (read: (record: number) => Said[]) => {
    const kept = new Map<number, Said[]>();
    return (record: number): Said[] => {
      let own = kept.get(record);
      if (!own) kept.set(record, (own = read(record)));
      return own;
    };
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
  // Two columns of one amount whose names write different money («Debit (UAH),Credit (USD)»): each holds its own rows.
  const sideNames = own.map((c) => sideCurrencies(c.header));
  const sidesDiffer = new Set(sideNames.map((codes) => codes?.join())).size > 1;
  // The side the money moved on: the zero of the other one («0.00» beside «7.00») names nothing.
  const movedOn = (record: number) => own.find((c) => c.values(record)?.isZero() === false) ?? sideOf(record);
  const namedOf = (record: number) => (sidesDiffer ? sideNames[own.indexOf(movedOn(record))]! : null);
  const besideA = (record: number) => said(sideOf(record).beside(record));

  const taken = new Set(own.map((c) => table.figures.get(c.column)!.sameAs));
  const others = [...table.figures.values()]
    .filter((figure) => {
      const { column, hint } = figure;
      // Of equal columns one speaks, but a copy of the balance column still does: the person may have named it wrongly.
      if (figure.excluded || (figure.sameAs !== column && figure.sameAs !== input.balance)) return false;
      if (taken.has(column)) return false;
      if (column === input.balance || hint.balance || hint.contradicts || hint.quantity) return false;
      return !isFeeOrRate(table.headers[column]!);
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
  const othersAt = new Set(others.map((c) => c.column));
  // ENG-05 FR 4: a cashback is no sum of the purchase, so it is never kept as the original. The rate's proof of a column
  // is stronger than its name.
  const saysCashback = others.filter((c) => namesCashback(c.header));
  const proved = saysCashback.length > 0 ? ratePurchaseOf(cells, table, input.amount) : null;
  const cashbacks = new Set(saysCashback.map((c) => c.column).filter((column) => column !== proved));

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

  // A column of three letters that are mostly no currency (kinds of operation) is not read as one. One named a currency
  // is, also where its cells are names, small letters or unknown: such a cell must never be silently the account's.
  // No list of words for «currency» is complete, so a column of whole currency names is one under any header.
  const whole = new Map<string, boolean>();
  const isWhole = (text: string): boolean => {
    let found = whole.get(text);
    if (found === undefined) whole.set(text, (found = text.trim().length <= 3 || isCurrencyText(text)));
    return found;
  };
  const textColumns = new Set(table.texts);
  const currencies = [...table.currencies, ...textColumns]
    .sort((a, b) => a - b)
    .filter((column) => {
      if (namesCurrency(table.headers[column]!)) return true;
      let [filled, money] = [0, 0];
      for (const record of records) {
        const own = said(cells[record]![column] ?? "");
        if (!own) continue;
        filled++;
        const { codes, shared } = own.mention;
        const says = codes.length > 0 || shared.some((candidates) => candidates.length > 0);
        if (says && (!textColumns.has(column) || isWhole(own.text))) money++;
      }
      return money * 2 > filled;
    })
    .map((column) => ({
      column,
      kind: headerKind(table.headers[column]!),
      named: namesCurrency(table.headers[column]!),
      ofFee: namesFee(table.headers[column]!),
    }));
  // The currency of a fee is not that of the amounts: it may speak against one, never for it.
  const ofAmounts = currencies.filter((c) => !c.ofFee);
  const textsOf = (record: number, columns: typeof currencies) =>
    distinct(columns.map(({ column }) => said(cells[record]![column] ?? "")));
  // The currency of the account says nothing of a column of purchases, nor of one beside the account's own amount.
  const ofAnother =
    isPurchase(kind) ||
    (kind !== "account" && others.some((c) => c.kind === "account" || c.kind === "converted"));
  const accountColumns = ofAnother ? [] : ofAmounts.filter((c) => c.kind === "account");
  // A purchase's currency column speaks of the amount only where the amount is the purchase or stands alone.
  const speaking = ofAmounts.filter((c) =>
    ofAnother
      ? c.kind !== "account" && (isPurchase(kind) || !isPurchase(c.kind))
      : !isPurchase(c.kind) || others.length === 0,
  );
  /** What the row says of the currency of the amount itself. */
  const ownTexts = perRecord((record) => {
    const account = textsOf(record, accountColumns);
    return distinct([besideA(record), ...(account.length > 0 ? account : textsOf(record, speaking))]);
  });
  const allTexts = perRecord((record) => distinct([besideA(record), ...textsOf(record, currencies)]));

  // What the names say: of the amount column, of the lines above, of the other money columns.
  const balanceColumn =
    typeof input.balance === "number" ? columnOf(table.figures.get(input.balance)!) : null;
  const balanceHeader = balanceColumn ? [balanceColumn.header] : [];
  const balanceSaid = balanceColumn
    ? records.flatMap((record) => said(balanceColumn.beside(record)) ?? [])
    : [];
  const lineCodes = [
    ...new Set([
      ...[...input.lines, ...balanceHeader].flatMap((l) => mentionOf(l, "line").codes),
      ...codesOf(balanceSaid),
    ]),
  ];
  const headerSaid = mentionOf(header, "header");
  const headerCode = sole(headerSaid.codes);
  const accountSaid = records.flatMap((record) => textsOf(record, accountColumns));
  const accountCode =
    accountSaid.length > 0 && accountSaid.every((s) => sole(s.mention.codes) !== null)
      ? sole(codesOf(accountSaid))
      : null;
  const named =
    headerCode !== null && accountCode !== null && headerCode !== accountCode
      ? null
      : (headerCode ?? accountCode);
  const codeOfColumn = (c: Column, among: readonly number[] = records) => {
    const inName = mentionOf(c.header, "header").codes;
    const beside = among.flatMap((record) => said(c.beside(record)) ?? []);
    return sole([...new Set([...inName, ...codesOf(beside)])]);
  };
  const otherCodes = new Map(others.map((c) => [c.column, codeOfColumn(c)]));

  const texts = records.flatMap(allTexts);
  const rowCodes = codesOf(records.flatMap(ownTexts));
  // The currency of a purchase is not that of the account (IMP-06 FR 3), also where its column stands alone.
  const proving = speaking.filter((c) => isPurchase(kind) || !isPurchase(c.kind));
  const everyRowOwn = records.every((record) =>
    [besideA(record), ...textsOf(record, accountColumns), ...textsOf(record, proving)].some(
      (s) => s !== null && s.mention.codes.length > 0,
    ),
  );
  const names = [
    ...new Set(
      [named, ...lineCodes, ...otherCodes.values(), chosen].filter((code): code is string => code !== null),
    ),
  ];
  const fileCodes = [...new Set([...headerSaid.codes, ...(accountCode ? [accountCode] : []), ...lineCodes])];
  // A sign in the name of the amount column proves nothing, but keeps a code it does not fit from being proven.
  const signDiffers = headerSaid.shared.some((candidates) => fileCodes.some((c) => !candidates.includes(c)));
  const differsIn = (said: readonly Said[], codes: readonly string[]): boolean =>
    fileCodes.length > 1 ||
    signDiffers ||
    codesOf(said).length > 1 ||
    said.some((text) => codes.some((code) => !allows(text, code)));
  const differs = differsIn(texts, names);

  // Beside another figure a currency column not named as the account's may speak of that figure: alone it is no proof
  // of the account's currency (IMP-06 FR 3).
  const second = [...table.figures.values()].some((figure) => {
    const { column, hint } = figure;
    if (figure.excluded || taken.has(figure.sameAs) || column === input.balance) return false;
    if (hint.balance || hint.contradicts || hint.quantity || isFeeOrRate(table.headers[column]!))
      return false;
    if (headerKind(table.headers[column]!) === "converted") return false;
    // A whole number may be a reference; money of a column nobody names prints its fraction.
    const money = othersAt.has(column) || figure.values.some((value) => value && !value.isInteger());
    return (
      money &&
      records.some((record) => {
        const [value, amount] = [figure.values[rowOf.get(record) ?? -1], amountOf(record)];
        return !!value && !!amount && !value.abs().equals(amount.abs());
      })
    );
  });
  const doubted =
    second &&
    chosen === null &&
    fileCodes.length === 0 &&
    !isPurchase(kind) &&
    rowCodes.length > 0 &&
    !records.some((record) =>
      [besideA(record), ...textsOf(record, accountColumns)].some((s) => s && s.mention.codes.length > 0),
    );

  // A currency in the name of the amount or the balance column, or beside a balance, that is not the one of each chain:
  // the column of currencies then speaks of something else («Amount (GBP)» of wallets in EUR and USD).
  const partCodes = [...new Set(input.parts?.values() ?? [])];
  const columnNames = [header, ...balanceHeader].map((text) => mentionOf(text, "header"));
  const elsewhere =
    columnNames.some(({ codes, shared }) =>
      partCodes.some(
        (code) =>
          (codes.length > 0 && !codes.includes(code)) ||
          shared.some((candidates) => !candidates.includes(code)),
      ),
    ) ||
    (!!balanceColumn &&
      records.some((record) => {
        const [own, code] = [said(balanceColumn.beside(record)), input.parts?.get(record)];
        return !!own && !!code && !allows(own, code);
      }));
  const parts = elsewhere ? null : (input.parts ?? null);
  // Nor does the split cover the currency beside another money nobody names, that differs on the same rows: the column
  // of currencies may be that one's. A number printed without a fraction or a currency is a reference, not money.
  const uncovered =
    !!parts &&
    chosen === null &&
    fileCodes.length === 0 &&
    accountSaid.length === 0 &&
    !isPurchase(kind) &&
    [...table.figures.values()].some((figure) => {
      const { column, hint, excluded } = figure;
      if (excluded || taken.has(figure.sameAs) || column === input.balance) return false;
      const name = table.headers[column]!;
      if (hint.balance || hint.contradicts || hint.quantity || isFeeOrRate(name)) return false;
      if (headerKind(name) !== null || mentionOf(name, "header").codes.length > 0) return false;
      const money = records.some((record) => {
        const cell = cells[record]![column] ?? "";
        const beside = said(besideOf(cell))?.mention;
        const value = figure.values[rowOf.get(record) ?? -1];
        return (
          (value && !value.isInteger()) ||
          /[.,]\d{2}(?!\d)/.test(cell) ||
          !!beside?.codes.length ||
          !!beside?.shared.flat().length
        );
      });
      return (
        money &&
        records.some((record) => {
          const [value, amount] = [figure.values[rowOf.get(record) ?? -1], amountOf(record)];
          // A nothing is no money of another currency: a column of «0,00» stays beside the proof.
          return !!value && !value.isZero() && !!amount && !value.abs().equals(amount.abs());
        })
      );
    });
  let proven: string | null = null;
  const byColumn = !!input.byRate && headerCode !== null;
  if (doubted || parts) {
    // Stays open.
  } else if (byColumn) {
    proven = signDiffers ? null : sole(fileCodes);
  } else if (!chain) {
    const code = sole([...new Set([...fileCodes, ...rowCodes])]);
    if (!differs && (fileCodes.length > 0 || everyRowOwn)) proven = code;
  } else if (fileCodes.length > 0) {
    proven = signDiffers ? null : sole(fileCodes);
  } else if (chosen !== null) {
    // The person's account proves it only where the file prints that code too.
    if (rowCodes.includes(chosen)) proven = chosen;
  } else if (everyRowOwn) {
    // A few filled cells may be the purchases abroad: they only order the choices (IMP-06 FR 3).
    proven = sole(rowCodes);
  }
  // A balance chain proves no code against what stands beside the figures themselves: «грн» in some rows and «€» in
  // others is two monies, whatever the balance column or the chosen account says (ENG-05 FR 2, FR 3).
  const besides =
    chain || byColumn ? [...records.flatMap((record) => besideA(record) ?? []), ...balanceSaid] : [];
  // A sign the list does not know («₼», «₡») names no money, so it contradicts none.
  const namesMoney = ({ mention }: Said) =>
    mention.codes.length > 0 || mention.shared.some((own) => own.length > 0);
  if (proven !== null && besides.some((text) => namesMoney(text) && !allows(text, proven!))) proven = null;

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
  const likely = [
    ...(chosen !== null ? [chosen] : lineCodes.length > 0 ? lineCodes : rowCodes),
    ...(signDiffers ? headerSaid.shared.flat() : []),
  ];
  // ENG-05@engine FR 3: a sign or a short name beside the account's own money that is of no such currency as the chosen
  // one proves no code, so the person says which. With no account chosen the currency is asked together with it, and here
  // only when no one currency fits every sign.
  const shownSigns = [
    ...[...records.flatMap(ownTexts), ...balanceSaid].map(({ mention }) => mention),
    ...columnNames,
    ...input.printed,
  ].flatMap(({ shared }) => shared.filter((candidates) => candidates.length > 0));
  const oneFits =
    chosen === null &&
    shownSigns.length > 0 &&
    shownSigns[0]!.some((code) => shownSigns.every((candidates) => candidates.includes(code)));
  const unsettled = oneFits
    ? []
    : shownSigns.filter((candidates) => chosen === null || !candidates.includes(chosen));
  const bySigns = ones([chosen, ...unsettled.flat()]);
  const listed: CurrencyChoice[] = named
    ? ones([named])
    : chain
      ? ones([chosen, ...lineCodes, ...rowCodes, ...likely])
      : [...(hasRowCodes ? [byRow] : []), ...(otherAccount ? [] : ones(likely))];
  const listedCodes = new Set(listed.map((choice) => (choice.kind === "one" ? choice.code : null)));
  const variants =
    unsettled.length > 0
      ? [...listed, ...bySigns.filter((choice) => choice.kind === "one" && !listedCodes.has(choice.code))]
      : listed;
  const conflict =
    unsettled.length > 0 ||
    (chain
      ? rowCodes.length + fileCodes.length > 0
      : doubted || differs || (rowCodes.length > 0 && !everyRowOwn && fileCodes.length === 0));
  const asked = !parts && proven === null && conflict && variants.length > 0;

  const { answer } = input;
  if (parts && answer) {
    // One currency cannot be that of chains in several.
    if (answer.kind !== "by-row") throw refuse();
    assertCode(answer.rest, refuse);
  } else if (answer?.kind === "one") {
    assertCode(answer.code, refuse);
    if (answer.code === null || (proven !== null && answer.code !== proven)) throw refuse();
  } else if (answer) {
    if (answer.kind !== "by-row" || chain || !hasRowCodes) throw refuse();
    assertCode(answer.rest, refuse);
    const against = proven !== null && answer.rest !== null && answer.rest !== proven;
    if (against && !everyRowOwn) throw refuse();
  }
  const mode: CurrencyChoice | null = parts
    ? { kind: "by-row", rest: null }
    : (answer ?? (proven ? { kind: "one", code: proven } : null));

  // The other column that may hold the purchase: a converted figure and the account's own are none.
  const bought = others.filter(
    (c) => c.kind !== "converted" && c.kind !== "account" && !cashbacks.has(c.column),
  );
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

  /** The purchase another column prints for this row in a money other than `currency`, or in an unnamed one. */
  const spentBeside = (record: number, currency: string): Purchase | null => {
    const foreign = codesOf(allTexts(record)).filter((code) => code !== currency);
    const differs = allTexts(record).some((text) => !allows(text, currency));
    for (const other of others) {
      const value = other.values(record);
      if (other.kind === "converted" || cashbacks.has(other.column) || !value || value.isZero()) continue;
      const code =
        sole(said(other.beside(record))?.mention.codes ?? []) ??
        otherCodes.get(other.column) ??
        sole(codesOf(textsOf(record, purchaseColumns))) ??
        sole(foreign);
      if (differs || (isPurchase(other.kind) && code !== currency)) {
        return Object.freeze({ amount: value.abs(), currency: code });
      }
    }
    return null;
  };

  // Rows whose number is the purchase's under «the account holds C only».
  const aside = new Map<number, Purchase>();
  if (mode?.kind === "one") {
    const C = mode.code;
    const debitedName = (headerCode === C || kind === "account") && others.length > 0;
    const unverified = new Set(input.unverified);
    // A column equal to the chain's on every row the balance verifies fits the balance as well as it does.
    const verified = chain ? input.operations.filter((record) => !unverified.has(record)) : [];
    const twins = !chain
      ? []
      : [...table.figures.values()]
          .filter(({ column, excluded }) => !excluded && column !== input.balance)
          .filter(({ column }) => !isFeeOrRate(table.headers[column]!))
          .filter(({ column }) => headerKind(table.headers[column]!) !== "converted")
          .map(columnOf)
          .filter((c) =>
            verified.every((record) => {
              const [value, amount] = [c.values(record), amountOf(record)];
              return !!value && !!amount && value.abs().equals(amount.abs());
            }),
          );
    for (const record of input.operations) {
      // The balance proves the rows it verifies, whatever their codes and the other columns say.
      if (chain && !unverified.has(record)) continue;
      const texts = allTexts(record);
      const amount = amountOf(record);
      if (!amount) continue;
      // A zero beside a purchase in another money is not silently an operation of nothing: the debit is typed.
      const spent = amount.isZero() && !isPurchase(kind) ? spentBeside(record, C) : null;
      if (spent) {
        aside.set(record, spent);
        continue;
      }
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
          // A figure that the column of the account leaves empty is confirmed by nothing.
          if (value === null) return true;
          return !value.abs().equals(amount.abs());
        });
      const printed = ownTexts(record);
      if (elsewhere && !(printed.length > 0 && printed.every((text) => allows(text, C)))) {
        const code = sole(codesOf(texts).filter((other) => other !== C));
        aside.set(record, Object.freeze({ amount: amount.abs(), currency: code }));
        continue;
      }
      if (debitedName || texts.every((text) => allows(text, C))) continue;
      // On a row the balance cannot verify, the chain's column is doubted only beside one as proven as it is.
      const another = (c: Column) => {
        const value = c.values(record);
        return !!value && !value.isZero() && !value.abs().equals(amount.abs());
      };
      if (chain && !twins.some(another)) continue;
      const code = sole(codesOf(texts).filter((other) => other !== C));
      // Only a column that says it holds the purchase explains the code: a cashback or a tax beside it does not.
      const value = candidate?.values(record) ?? null;
      const beside = candidate && said(candidate.beside(record));
      const purchase =
        !!candidate &&
        (isPurchase(candidate.kind) ||
          (code !== null &&
            (sole(beside?.mention.codes ?? []) ?? otherCodes.get(candidate.column)) === code));
      const explained = purchase && value && !value.isZero() && !value.abs().equals(amount.abs());
      if (!isPurchase(kind) && explained) continue;
      aside.set(record, Object.freeze({ amount: amount.abs(), currency: code }));
    }
  }
  const typable = [...lacking, ...aside.keys()].sort((a, b) => a - b);

  // ENG-06 FR 9: under «the account holds C only», a row that prints no sum of the account and one purchase in one
  // other currency needs no person: the caller converts it. Anything else printed on the row leaves it to a person.
  const ownColumns = new Set(own.map((c) => c.column));
  // The columns whose figure may be a sum of the account. The headers are read once: a file may have long ones.
  let tellingColumns: readonly number[] | null = null;
  const telling = (C: string): readonly number[] =>
    (tellingColumns ??= [...table.figures.values()]
      .filter(({ column, excluded, hint }) => {
        if (excluded || column === input.balance || ownColumns.has(column)) return false;
        const name = table.headers[column]!;
        const kind = headerKind(name);
        // «Amount incl. fee» is a sum that has the word of a fee in its name: it may be the debit itself.
        if (isFeeOrRateAlone(name) && !hint.amount && !kind) return false;
        // A figure the bank converted into a third currency is no sum of the account.
        const third = sole(mentionOf(name, "header").codes);
        return kind !== "converted" || third === null || third === C;
      })
      .map(({ column }) => column));
  const calculableAt = (record: number, C: string): Purchase | null => {
    const inColumn = aside.get(record);
    if (inColumn && (amountOf(record)?.isZero() ?? true)) return null;
    if (!inColumn && !(candidate && (isPurchase(candidate.kind) || candidate.hint.amount))) return null;
    const bought = inColumn ?? purchaseIn(record, C);
    const row = rowOf.get(record);
    if (!bought?.currency || bought.currency === C || row === undefined) return null;
    const filled = (column: number) => !isNoValue(cells[record]![column] ?? "");
    const printsMore = telling(C).some(
      (column) => filled(column) && (inColumn || column !== candidate!.column),
    );
    if (printsMore || table.unreadColumns.some((u) => !u.balance && u.filled[row])) return null;
    const codes = new Set([C, bought.currency]);
    const beside = inColumn ? null : said(candidate!.beside(record));
    const clear = [...allTexts(record), ...(beside ? [beside] : [])].every(
      (one) => admits(codes, one) && (one.mention.codes.length > 0 || one.mention.shared.length > 0),
    );
    const unread = currencies.some(
      ({ column, named: isNamed }) => isNamed && filled(column) && !said(cells[record]![column]!),
    );
    return clear && !unread ? bought : null;
  };
  const calculable = new Map<number, Purchase>();
  if (mode?.kind === "one") {
    for (const record of typable) {
      const bought = calculableAt(record, mode.code);
      if (bought) calculable.set(record, bought);
    }
  }

  // A row with no figure of the account has no direction of its own: the purchase column lends its sign only where
  // every operation that prints both has them alike, and the direction reads all of those one way. Where words or the
  // side of a pair say the direction, the sign of a purchase says nothing: a refund may be printed without a minus.
  const signOfPurchases = (): boolean | null => {
    if (!input.bySign || table.marks !== null) return null;
    const ways = new Set<boolean | null>();
    for (const record of input.operations) {
      const [signed, value, bought] = [
        input.signed.get(record),
        amountOf(record),
        candidate?.values(record) ?? null,
      ];
      if (!signed || !value || value.isZero() || !bought || bought.isZero()) continue;
      ways.add(
        value.isNegative() === bought.isNegative() ? signed.isNegative() === value.isNegative() : null,
      );
    }
    const [way] = ways;
    return ways.size === 1 ? way! : null;
  };
  const purchaseWord = (record: number) =>
    directionCell(table.figures.get(candidate!.column)!, cells[record]![candidate!.column] ?? "")?.word ??
    null;
  const way = signOfPurchases();
  const byRate: RateRow[] = [];
  const signs = new Map<number, boolean>();
  for (const [record, bought] of calculable) {
    let negative: boolean | null = null;
    if (aside.has(record)) negative = input.signed.get(record)?.isNegative() ?? null;
    else if (way !== null && !purchaseWord(record))
      negative = candidate!.values(record)!.isNegative() === way;
    if (negative === null) continue;
    signs.set(record, negative);
    const amount = negative ? bought.amount.negated() : bought.amount;
    byRate.push(Object.freeze({ record, amount, currency: bought.currency! }));
  }

  const open = new Set(typable);
  const typed = new Map<number, Decimal>();
  const rateDates = new Map<number, string>();
  for (const { record, value, rateDate } of input.debited) {
    const valid = value instanceof Decimal && value.isFinite() && !value.isZero() && isStorable(value);
    if (!valid || !open.has(record) || typed.has(record)) throw refuse();
    typed.set(record, value);
    if (rateDate === undefined) continue;
    // A calculated sum goes the way of its purchase.
    if (!isIsoDate(rateDate) || signs.get(record) !== value.isNegative()) throw refuse();
    rateDates.set(record, rateDate);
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
      currency =
        parts?.get(record) ?? sole(codes) ?? (codes.length === 0 && fits(mode.rest) ? mode.rest : null);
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
    const rateDate = rateDates.get(record);
    // A sum the person typed is in no column of the file.
    const named = typed.has(record) || amountOf(record) === null ? null : namedOf(record);
    let columnCurrency: RowMoney["columnCurrency"];
    if (named !== null && currency !== null && !named.includes(currency)) {
      // The screen is told the usual currencies of a sign, not every one that prints it.
      const usual = headerCurrencies(movedOn(record).header);
      const codes = usual?.length ? usual : named;
      columnCurrency = { named: codes[0]!, codes, row: currency };
    }
    if (columnCurrency && !marks.includes("row-code-differs")) marks.push("row-code-differs");
    rows.set(
      record,
      Object.freeze({
        currency: columnCurrency ? null : currency,
        original,
        marks: Object.freeze(marks),
        ...(rateDate && { rateDate }),
        ...(columnCurrency && { columnCurrency }),
      }),
    );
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
  const decideOver = (among: readonly number[], beside = others): AmountsReading | null => {
    const places = new Set(among);
    const at = <T>(all: readonly T[]) => all.filter((_, i) => places.has(records[i]!));
    const only = ({ header, cells: figures, beside }: AmountColumn): AmountColumn => ({
      header,
      cells: at(figures),
      beside: at(beside!),
    });
    const read = decideAmounts({
      amounts: [first, ...beside.map(columnData)].map(only),
      currencies: currencies.map(({ column }) => ({
        header: table.headers[column]!,
        cells: among.map((record) => cells[record]![column] ?? ""),
      })),
      lines: [...input.lines, ...balanceHeader],
      moments: at(records.map((record) => table.moments[rowOf.get(record) ?? -1])),
      chosenCurrency: chosen,
      country: input.country,
    });
    if (read.column.value === "0") return read;
    // Fewer rows may prove another column: that says nothing of the chosen one, and all rows are read instead.
    return read.column.basis === "proof" ? null : answerAmounts(read, { field: "column", value: 0 });
  };
  // A row filled for its purchase is explained (FR 9): the guards of review read every other row.
  const unexplained = records.filter((record) => !(typed.has(record) && calculable.has(record)));
  // All rows may prove another column too (one unread cell tells two equal ones apart): the chosen one is then read alone.
  const decided = decideOver(unexplained) ?? decideOver(records) ?? decideOver(records, [])!;

  const code = mode?.kind === "one" ? mode.code : null;
  const contradiction =
    chosen !== null && code !== null && code !== chosen
      ? Object.freeze({ chosen, file: Object.freeze([code]), example: null })
      : decided.contradiction;

  // The rows keep their codes: the status counts each currency by itself. The field says that nobody proved them.
  const splitOpen = uncovered && !answer;
  const currency: Rule<string> | ByRowCurrency =
    mode?.kind === "by-row" && !splitOpen
      ? Object.freeze({
          value: null,
          basis: parts && !uncovered ? ("proof" as const) : ("person" as const),
          rest: mode.rest,
        })
      : proven !== null
        ? makeRule<string>({
            field: "currency",
            value: proven,
            basis: "proof",
            because: chain ? "balance-chain" : byColumn ? "printed-rate" : "printed-code",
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
              alive: splitOpen ? partCodes : openCodes(variants, chosen),
            });
  /**
   * The one guard of money: `review` is false only where everything printed that is read here agrees with the currency
   * taken, whatever rule took it: names of money and currency columns, lines above, the balance, the texts beside
   * numbers and the currency cells, where a cell nobody reads in a column named a currency agrees with nothing.
   */
  const disagrees = (): boolean => {
    if (!mode) return false;
    const taken = new Set(
      mode.kind === "one" ? [mode.code] : [...rows.values()].flatMap((row) => row.currency ?? []),
    );
    const names = [
      ...[...table.figures.keys(), ...currencies.map(({ column }) => column)].map((column) =>
        mentionOf(table.headers[column]!, "header"),
      ),
      ...input.lines.map((line) => mentionOf(line, "line")),
    ];
    if (names.some((mention) => !admits(taken, { text: "", mention }))) return true;
    const printed = [...table.figures.values()].filter((figure) => !figure.number.excel);
    return unexplained.some((record) => {
      const code = rows.get(record)?.currency;
      const codes = code ? new Set([code]) : taken;
      // An empty mention stands for a text nobody reads, beside a number or in a column named a currency.
      const reads = (one: Said | null) =>
        one !== null &&
        (!admits(codes, one) || (one.mention.codes.length === 0 && one.mention.shared.length === 0));
      return (
        printed.some(({ column }) => {
          const cell = cells[record]![column] ?? "";
          // Most cells are digits only: they are not parsed again.
          return /[\p{L}\p{Sc}]/u.test(cell) && reads(said(besideOf(cell)));
        }) ||
        currencies.some(({ column, named: isNamed }) => {
          const one = said(cells[record]![column] ?? "");
          return isNamed ? reads(one) : one !== null && !admits(codes, one);
        })
      );
    });
  };

  const differsWithout =
    unexplained.length === records.length
      ? differs
      : differsIn(
          unexplained.flatMap(allTexts),
          [named, ...lineCodes, ...others.map((c) => codeOfColumn(c, unexplained)), chosen].filter(
            (one): one is string => one !== null,
          ),
        );

  const offered = variants.length === 0 || variants.some((v) => v.kind === "one" && v.code === chosen);
  return {
    money: Object.freeze({
      currency,
      marks: decided.marks,
      contradiction,
      prefill: currency.basis === "open" && offered ? chosen : null,
      review:
        splitOpen ||
        doubted ||
        (hasRowCodes && differsWithout) ||
        typable.some((record) => !(typed.has(record) && calculable.has(record))) ||
        contradiction !== null ||
        decided.marks.length > 0 ||
        [...rows.values()].some((row) => row.marks.length > 0) ||
        disagrees(),
      typable: Object.freeze(typable),
      byRate: Object.freeze(byRate),
    }),
    rows,
    excluded,
    typed,
    calculable: new Set(calculable.keys()),
    ask: splitOpen ? [byRow] : asked && !answer ? variants : null,
    withoutCode,
  };
}

function openCodes(variants: readonly CurrencyChoice[], chosen: string | null): readonly string[] {
  const codes = variants.flatMap((v) => (v.kind === "one" ? [v.code] : []));
  if (codes.length > 0) return codes;
  return chosen !== null && isCurrencyCode(chosen) ? [chosen] : COMMON_CODES;
}

/**
 * The currency of the account while no sum is chosen yet (ENG-05@engine FR 5): the one code the currency column prints in
 * every dated row, where `moneyOf` proves it for each column the sum may be. A column of a purchase, another money beside
 * it, a row without a code or of another one: nothing is told. Each column the sum
 * may be reads every row again, so `spend` takes those rows off the file's bound first; past it nothing is told either.
 * A `$` in the figures, a balance header or a line of another code is not weighed here: this is a hint for the account
 * step, no row takes it, and `moneyOf` weighs them all once the sum is chosen.
 */
export function unreadCurrencyOf(
  input: Omit<MoneyInput, "amount" | "operations">,
  amounts: readonly AmountColumns[],
  columns: readonly number[],
  spend: (rows: number) => boolean,
): string | null {
  const { cells, table } = input;
  const records = table.data.filter((_, row) => !table.optional[row]);
  const own = columns.filter(
    (column) => !namesFee(table.headers[column]!) && !isPurchase(headerKind(table.headers[column]!)),
  );
  if (records.length === 0 || own.length === 0 || amounts.length === 0) return null;
  // A column named as a balance is the sum only where no other can be.
  const named = (amount: AmountColumns) =>
    columnsOfAmount(amount).some((column) => table.figures.get(column)!.hint.balance);
  const rest = amounts.filter((amount) => !named(amount));
  const tried = rest.length > 0 ? rest : amounts;
  if (!spend(tried.length * table.data.length)) return null;
  const codes = new Set<string | null>();
  for (const amount of tried) {
    const refuse = () => new RangeError("no answer is given here");
    const { currency } = moneyOf({ ...input, amount, operations: records }, refuse).money;
    codes.add(currency.value);
    if (codes.has(null)) return null;
  }
  const [code] = codes;
  if (codes.size !== 1 || !code) return null;
  const printed = (record: number) =>
    own.some((column) => {
      const said = mentionOf(cells[record]![column] ?? "", "cell").codes;
      return said.length === 1 && said[0] === code;
    });
  return records.every(printed) ? code : null;
}
