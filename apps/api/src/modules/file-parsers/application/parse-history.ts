import {
  alignSecondHeaders,
  amountCandidates,
  amountMark,
  analyzeHistoryColumns,
  analyzeTable,
  type Role,
  preambleFigures,
  preambleRows,
  rowsAboveSecondHeader,
  blankEmptyMarks,
  dataRowIndexes,
  dateSources,
  directedAmount,
  inferDateOrder,
  headerCurrency,
  historyMissing,
  historyRows,
  isAmountHeader,
  operationKind,
  operationTypes,
  readEvents,
  recognizeCurrency,
  repeatsHeader,
  shownColumns,
  sourceDate,
  statementView,
  transferValues,
  withColumnRoles,
  type AmountVariant,
  type CurrencyAnalysis,
  type DateSourceVariant,
  type OperationTypes,
  type StatementAnalysis,
  type DateFormat,
  type Decision,
  type HistoryColumn,
  type HistoryMissing,
  type HistoryReadOptions,
  type HistoryRow,
  type NumberFormat,
  type SignMode,
  type TableAnalysis,
  type TransferValue,
} from "../domain/index.ts";
import {
  isAccountCurrencyHeader,
  isAccountSumHeader,
  purchaseBeside,
  roleHeaderWord,
} from "../domain/analysis.ts";
import { currencySide, NO_SIDE, ofSide, saysPurchase, type NamedSide } from "../domain/history-sides.ts";
import { readStatementFile } from "./parse-statement.ts";
import type { FileReading, ReadOptions } from "./read-file.ts";

/**
 * A history file read (BUD-21@PoC FR 3–5): the reading of the file, the table, every column's role — the statement's
 * and the user's own (category, subcategory, transfer mark, tags, account) — with alternatives and evidence, the
 * formats, the rows as read, the transfer column's values and what the file lacks for rules. Runs only in the isolated
 * parse worker, like a statement's parse (#607 item 3). Holds the file's cells: never logged or audited.
 */
export interface HistoryParse {
  readonly reading: Omit<FileReading, "rows" | "headerRow">;
  readonly table: TableAnalysis;
  readonly columns: readonly HistoryColumn[];
  readonly dates: Decision<DateFormat> | null;
  readonly numbers: Decision<NumberFormat> | null;
  readonly sign: Decision<SignMode> | null;
  readonly currency: CurrencyAnalysis;
  readonly rows: readonly HistoryRow[];
  readonly transfers: { readonly values: readonly TransferValue[]; readonly more: boolean };
  readonly missing: readonly HistoryMissing[];
  /**
   * FR 27: the sources of the date — every variant with its rows and examples, the engine's choice and the one the rows
   * are read with (the user's, when given); a question when there are several. Null — none; absent — read before it.
   */
  readonly dateSource?: HistorySourceChoice<DateSourceVariant, readonly number[]> | null;
  /** FR 28: the columns that can be the amount, as `dateSource`. */
  readonly amountColumn?: HistorySourceChoice<AmountVariant, number> | null;
  /** FR 31: the operation-type column's values and what the engine reads each as; null — no such column. */
  readonly operationTypes?: OperationTypes | null;
}

/** FR 27, FR 28: a choice the review step shows as a question when it has several variants (the engine's preselected). */
export interface HistorySourceChoice<V, K> {
  readonly variants: readonly V[];
  readonly system: K;
  readonly chosen: K;
  /** The rows are read with the user's choice (FR 6), not the engine's. */
  readonly user: boolean;
}

const sameColumns = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((c, i) => c === b[i]);
const userRole = (columns: readonly HistoryColumn[], role: string): number | null =>
  columns.find((c) => c.role.chosen.value === role && c.role.evidence.some((e) => e.code === "user-choice"))
    ?.column ?? null;

/** FR 28: the currency of the file — its currency column, else the ISO code in the chosen amount column's header. */
function historyCurrency(view: StatementAnalysis, amount: AmountVariant | null): CurrencyAnalysis {
  if (view.currency.mode === "column" || !amount) return view.currency;
  const code = amount.header ? headerCurrency(amount.header) : null;
  return code
    ? { mode: "file", code, evidence: [{ code: "currency-in-header", column: amount.column, word: code }] }
    : { mode: "unknown", code: null, evidence: [{ code: "no-currency" }] };
}

const columnOfRole = (view: StatementAnalysis, role: string): number | undefined =>
  view.columns.find((c) => c.role.chosen.value === role)?.column;

/**
 * #2458: the two sides of a purchase the statement's reading does not name «original amount» («Foreign amount», «Сума
 * покупки»). Both sides are told by the columns' names, not by the reading's roles, which lose or swap a currency column
 * where the charge has gaps: two currency columns, one the account's, and two sums, one of them the account's («Local»
 * says no account). Null — the sides are not that clear.
 */
function namedPair(view: StatementAnalysis) {
  // A column of a balance, a fee, a rate or a cashback is neither a side's currency nor its sum.
  const codes = view.columns.filter(
    ({ header }) =>
      ofSide(header) &&
      !isAmountHeader(header) &&
      (roleHeaderWord(header, "currency") || roleHeaderWord(header, "original-currency")),
  );
  const [code, otherCode] = [true, false].map((own) =>
    codes.filter((c) => isAccountCurrencyHeader(c.header!) === own),
  );
  const sums = view.columns.filter(({ header }) => ofSide(header) && isAmountHeader(header));
  const account = sums.filter((c) => isAccountSumHeader(c.header!) && !/local/i.test(c.header!));
  let others = sums.filter((c) => c !== account[0]);
  // A third sum that is no side («Tax amount») does not stop telling the other two.
  if (others.length > 1) others = others.filter((c) => !NO_SIDE.test(c.header!));
  // A third currency column of the account («Card currency») is not the purchase's.
  if (otherCode!.length > 1)
    otherCode!.splice(
      0,
      Infinity,
      ...otherCode!.filter((c) => !/card|account|billing|картк|рахунк/iu.test(c.header!)),
    );
  // Of two of the account's («Currency», «Card currency») the one beside the account's sum is the charge's.
  const besideCharge = code!.filter((c) => Math.abs(c.column - (account[0]?.column ?? 0)) === 1);
  if (code!.length > 1 && besideCharge.length === 1) code!.splice(0, Infinity, ...besideCharge);
  if (code!.length !== 1 || otherCode!.length !== 1 || account.length !== 1 || others.length !== 1)
    return null;
  return {
    charge: account[0]!.column,
    purchase: others[0]!.column,
    chargeCode: code![0]!.column,
    purchaseCode: otherCode![0]!.column,
  };
}

/**
 * The view with the currency column of the chosen amount's side (#2408): `column` — that side's currency column, absent
 * when the table has none for it; then the other side's column is no currency of the sum.
 */
function sideCurrency(view: StatementAnalysis, column: number | undefined): StatementAnalysis {
  const columns = view.columns.map((c) => {
    const role = c.role.chosen.value;
    const next: Role | null = c.column === column ? "currency" : role === "currency" ? "ignore" : null;
    if (next === null || next === role) return c;
    return { ...c, role: { ...c.role, chosen: { ...c.role.chosen, value: next, label: next } } };
  });
  // `historyCurrency` asks the column or the chosen amount's header; the other column's evidence goes with its role.
  const mode = column === undefined ? "unknown" : "column";
  return { ...view, columns, currency: { mode, code: null, evidence: [] } };
}

export function parseHistory(
  bytes: Uint8Array,
  options: ReadOptions = {},
  corrections: HistoryReadOptions = {},
): HistoryParse {
  // FR 6: the structure as the user chose it (FR 4: encoding, delimiter, table) over the engine's.
  const {
    rows: raw,
    headerRow,
    ...reading
  } = readStatementFile(bytes, {
    ...options,
    ...(corrections.encoding ? { encoding: corrections.encoding } : {}),
    ...(corrections.delimiter ? { delimiter: corrections.delimiter } : {}),
    ...(corrections.headerRow ? { headerRow: corrections.headerRow - 1 } : {}),
  });
  const firstRow = options.skipRows ?? 0;
  // FR 29: an empty marker («—», «N/A», «TBD») is an empty cell in every column.
  // The figure lines of a block above a second table's header are no operations either (`preambleFigures`), when the
  // engine chose the header: a header the user or a recipe gave reads every row under it.
  const given0 = options.headerRow !== undefined || Boolean(corrections.headerRow);
  const above = given0 ? new Set<number>() : preambleFigures(raw, firstRow, headerRow);
  const rows = alignSecondHeaders(
    blankEmptyMarks(
      raw.map((r, i) => (above.has(i) ? [] : r)),
      headerRow === null ? firstRow : headerRow + 1,
    ),
    firstRow,
    headerRow,
  );
  // The lines about the file, told from its own rows: the figure lines blanked above still name a currency.
  const upper = given0 ? null : rowsAboveSecondHeader(raw, firstRow, headerRow);
  const preamble = preambleRows(raw, firstRow, headerRow, above);
  const analysis = analyzeTable(rows, headerRow, firstRow, {
    history: true,
    ...(upper ? { preamble: upper } : {}),
  });
  const given = withColumnRoles(
    analyzeHistoryColumns(rows, headerRow, firstRow, analysis),
    corrections.columns,
  );
  // A header repeated below holds no values of a column (`repeatsHeader`), here as in the statement's analysis.
  const header = headerRow === null ? null : (rows[headerRow] ?? []);
  const data = dataRowIndexes(rows, headerRow === null ? firstRow : headerRow + 1).filter(
    (i) => header === null || !repeatsHeader(rows[i]!, header),
  );

  // FR 27: every source of the date; the user's (a source, or a column given the role «дата»), else the engine's.
  const order = corrections.dateOrder ?? analysis.dates?.chosen.value.order ?? inferDateOrder(rows, data);
  // FR 6: a column the user gave another role is no source of the date.
  const dates = dateSources(
    rows,
    data,
    given.filter(
      (c) => c.role.chosen.value === "date" || !c.role.evidence.some((e) => e.code === "user-choice"),
    ),
    order,
  );
  const userDate = corrections.dateSource ?? (userRole(given, "date") ? [userRole(given, "date")!] : null);
  const dateChoice =
    dates.length === 0
      ? null
      : ((given: DateSourceVariant | undefined) => ({
          variants: dates,
          system: dates[0]!.columns,
          chosen: (given ?? dates[0]!).columns,
          user: given !== undefined,
        }))(userDate ? dates.find((v) => sameColumns(v.columns, userDate)) : undefined);

  // FR 28: every column that can be the amount; the user's, else the engine's.
  const decimal = corrections.decimalSeparator ?? analysis.numbers?.chosen.value.decimalSeparator ?? ",";
  const userAmount = corrections.amountColumn ?? userRole(given, "amount");
  // #2408: a purchase printed beside the charge, as the statement's reading tells the two apart (#2341).
  const pairs = analyzeTable(rows, headerRow, firstRow, {
    ...(upper ? { preamble: upper } : {}),
  });
  const originalColumn = columnOfRole(pairs, "original-amount");
  const named = originalColumn === undefined ? namedPair(pairs) : null;
  const purchaseColumn = originalColumn ?? named?.purchase;
  const chargeColumn = originalColumn === undefined ? named?.charge : columnOfRole(pairs, "amount");
  // Whose currency a column holds, its name decides in that reading (`purchaseCurrency`).
  const purchaseCode = named?.purchaseCode ?? columnOfRole(pairs, "original-currency");
  const chargeCode = named?.chargeCode ?? columnOfRole(pairs, "currency");
  const historyCode = columnOfRole(analysis, "currency");
  const headerOf = (column: number | undefined) =>
    pairs.columns.find((c) => c.column === column)?.header ?? "";
  // IMP-06@main-flows FR 1 (owner decision 2026-12-21): a sum converted to one currency («SUM in EUR») is never the
  // amount — the statement reading gives it no role while it reads the operation's own amount; the history does the
  // same for a column whose header names a currency and that the reading leaves out.
  const engineAmount = analysis.columns.some((c) => c.role.chosen.value === "amount");
  const notAmount = new Set(
    engineAmount ? analysis.columns.filter((c) => c.role.chosen.value === "ignore").map((c) => c.column) : [],
  );
  const amounts = amountCandidates(
    rows,
    data,
    given,
    decimal,
    new Set(dates.flatMap((v) => v.columns)),
    chargeColumn,
  ).filter((v) => v.column === userAmount || v.currency === null || !notAmount.has(v.column));
  // FR 28: of a pair the engine's choice is the charge, also where the history reads the purchase's currency. There the
  // purchase's sum stays when the person named that currency column, or when the charge has gaps the purchase has not:
  // the charge would leave those rows unread (IMP-06@main-flows FR 1: they are read by the operation's amount).
  const readCode = userRole(given, "currency") ?? historyCode;
  const rowsOf = (column: number | undefined) => amounts.find((v) => v.column === column)?.rows ?? 0;
  // FR 28: beside a currency column named «Original», «Transaction» or «Валюта операції», the charge is the choice.
  const namesOriginal =
    named !== null && roleHeaderWord(headerOf(purchaseCode), "original-currency") !== null;
  const purchaseStays =
    readCode !== undefined &&
    readCode === purchaseCode &&
    (userRole(given, "currency") !== null ||
      (!namesOriginal &&
        rowsOf(chargeColumn) < rowsOf(purchaseColumn) &&
        // «Amount» beside «Original amount», each with its currency: the gaps do not change the pair (AC 55).
        !(chargeCode !== undefined && purchaseBeside(headerOf(chargeColumn), headerOf(purchaseColumn)))));
  if (chargeColumn !== undefined && amounts[0]?.column === purchaseColumn && !purchaseStays)
    amounts.sort((a, b) => Number(b.column === chargeColumn) - Number(a.column === chargeColumn));
  const amount = amounts.find((v) => v.column === userAmount) ?? amounts[0] ?? null;
  const amountChoice =
    amount === null
      ? null
      : {
          variants: amounts,
          system: amounts[0]!.column,
          chosen: amount.column,
          user: userAmount !== null && amount.column === userAmount,
        };

  // The roles the rows are read with: the chosen date column (a source of parts — no date column, the parts left
  // alone) and the chosen amount column; another column that had the role is «ignore».
  const source = dateChoice?.chosen ?? null;
  const columns = withColumnRoles(
    given,
    [
      // A column of a source not chosen is no description nor a figure: «ignore» (a value date keeps its role); with
      // a source of parts, no column is the date.
      ...[
        ...new Set([
          ...dates.flatMap((v) => v.columns),
          ...(source?.length === 3
            ? given.filter((c) => c.role.chosen.value === "date").map((c) => c.column)
            : []),
        ]),
      ]
        .filter(
          (column) =>
            !(source?.length === 1 && source[0] === column) &&
            given.find((c) => c.column === column)?.role.chosen.value !== "value-date",
        )
        .map((column) => ({ column, role: "ignore" as const })),
      ...(source && source.length === 1 ? [{ column: source[0]!, role: "date" as const }] : []),
      // A candidate not chosen keeps no money role but the operation's own amount (`original-amount`).
      ...amounts
        .filter(
          (v) =>
            v.column !== amount?.column &&
            given.find((c) => c.column === v.column)!.role.chosen.value !== "original-amount",
        )
        .map((v) => ({ column: v.column, role: "ignore" as const })),
      ...(amount ? [{ column: amount.column, role: "amount" as const }] : []),
    ],
    false,
  );
  const statement = statementView(analysis, columns, corrections);
  // The currency is the one of the chosen sum's side, whoever chose the column; a currency column the user named stays.
  // A charge empty in every row read for the roles is no column of the pair, but its currency column is still its own.
  const bought =
    amount !== null &&
    amount.column === purchaseColumn &&
    (chargeColumn !== undefined || (purchaseCode !== undefined && chargeCode !== undefined));
  const charged = amount !== null && chargeColumn !== undefined && amount.column === chargeColumn;
  const code = bought ? purchaseCode : charged ? chargeCode : undefined;
  const otherCode = bought ? chargeCode : purchaseCode;
  const mixed =
    (bought || charged) &&
    userRole(given, "currency") === null &&
    historyCode !== code &&
    historyCode === otherCode;
  // #2515, #2549: whose the currency column is, by the names or the place; the one the person named stays.
  const pairSides: NamedSide[] = [
    ...(chargeColumn !== undefined && chargeCode !== undefined
      ? [{ at: chargeColumn, code: chargeCode }]
      : []),
    ...(purchaseColumn !== undefined && purchaseCode !== undefined
      ? [{ at: purchaseColumn, code: purchaseCode, purchase: true as const }]
      : []),
  ];
  const side =
    amount === null || userRole(given, "currency") !== null
      ? null
      : currencySide({
          columns: pairs.columns,
          rows,
          data,
          decimal,
          candidates: amounts.map((v) => v.column),
          chosen: amount.column,
          named: pairSides,
        });
  const unproven = new Set(side ? data.filter((i) => !side.proven(rows[i]!)).map((i) => i + 1) : []);
  const sided = side
    ? sideCurrency(statement, unproven.size === data.length ? undefined : side.column)
    : mixed
      ? sideCurrency(statement, code)
      : statement;
  const view = { ...sided, currency: historyCurrency(sided, amount) };
  const fileCode = view.currency.mode === "file" ? view.currency.code : null;
  const extracted = readEvents(rows, headerRow, firstRow, view, { history: true, preamble });
  const read = historyRows(rows, columns, extracted).map((r) => {
    const cells = rows[r.row - 1] ?? [];
    let next = r;
    // FR 27: the date from the chosen source, as its rows were counted (a source of parts has no date column).
    if (source) {
      const date = sourceDate(cells, source, order);
      const flags = r.flags.filter((f) => f !== "date-unreadable");
      next = { ...next, date, flags: date === null ? [...flags, "date-unreadable" as const].sort() : flags };
    }
    // FR 28 (#2477): where the charge is empty, the purchase's sum does not stand in for it in the charge's currency.
    if (charged && next.amount !== null && (cells[amount.column - 1] ?? "").trim() === "")
      next = { ...next, amount: null, flags: [...next.flags, "amount-unreadable" as const].sort() };
    // FR 28: a currency only from the amount column's header gives way to a matched account's, but not a purchase's.
    if (
      !bought &&
      fileCode !== null &&
      r.currency === fileCode &&
      amount !== null &&
      amountMark(cells[amount.column - 1] ?? "") === null
    )
      next = { ...next, currencyFromHeader: true };
    // No side of the row says the purchase's currency: a matched account's is not lent to it.
    if (bought && next.currency === null) next = { ...next, currencyUnknown: true };
    // FR 28: nothing shows that the column's currency is the sum's: only the sum's own mark or name stands.
    const mark = amount === null ? null : amountMark(cells[amount.column - 1] ?? "");
    if (unproven.has(r.row) && mark !== null && view.currency.mode === "column") {
      // The column stands for other rows of the file: this one is in the currency its own cell prints.
      const printed = recognizeCurrency(mark);
      const code = printed?.status === "code" ? printed.code : null;
      const rest = { ...next };
      delete rest.currencyUnknown;
      const flags = rest.flags.filter((f) => !f.startsWith("currency-"));
      next = code
        ? { ...rest, currency: code, flags }
        : {
            ...rest,
            currency: null,
            flags: [...flags, "currency-missing" as const].sort(),
            currencyUnknown: true,
          };
    }
    if (amount !== null && unproven.has(r.row) && mark === null) {
      const own = amount.header ? headerCurrency(amount.header) : null;
      const rest = { ...next };
      delete rest.currencyFromHeader;
      delete rest.currencyUnknown;
      const flags = rest.flags.filter((f) => f !== "currency-missing");
      const accountSum = charged || isAccountSumHeader(amount.header ?? "");
      next = own
        ? {
            ...rest,
            currency: own,
            flags,
            ...(bought || saysPurchase(amount.header!) ? {} : { currencyFromHeader: true as const }),
          }
        : {
            ...rest,
            currency: null,
            flags: [...flags, "currency-missing" as const].sort(),
            // A matched account's currency is lent only to a sum that is the account's by its name or the pair.
            ...(accountSum && !bought ? {} : { currencyUnknown: true as const }),
          };
    }
    return next;
  });
  // FR 31: where no amount has a sign, an expense is read negative and an income positive.
  const types = operationTypes(read, columns);
  const directed =
    types && !types.signed
      ? read.map((r) => ({
          ...r,
          amount: directedAmount(r.amount, r.transferMark === null ? null : operationKind(r.transferMark)),
        }))
      : read;
  return {
    reading,
    table: view.table,
    columns: shownColumns(
      columns,
      rows,
      data,
      source ? (dates.find((v) => sameColumns(v.columns, source)) ?? null) : null,
    ),
    dates: view.dates,
    numbers: view.numbers,
    sign: view.sign,
    currency: view.currency,
    rows: directed,
    transfers: transferValues(directed, columns),
    missing: historyMissing(columns, source !== null),
    dateSource: dateChoice,
    amountColumn: amountChoice,
    operationTypes: types,
  };
}
