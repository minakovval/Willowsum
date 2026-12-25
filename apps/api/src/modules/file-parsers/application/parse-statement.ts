import {
  analyzeTable,
  preambleFigures,
  preambleRows,
  rowsAboveSecondHeader,
  checkControls,
  detectAccount,
  feesTaken,
  hasCardMask,
  maskedMismatch,
  matchAccount,
  isTradeJournal,
  readCardDebt,
  readFigures,
  reviewStatement,
  settleAmountDecimal,
  withoutDoubtfulThousands,
  unprovenChainRows,
  withoutZeroTailFees,
  balanceDoubt,
  isCreditCard,
  type StatementChecks,
  type AccountBindingKind,
  type AccountMatch,
  readEvents,
  readFileAccounts,
  withReadRows,
  withRowCurrencies,
  readFeeBasis,
  withFeeBasis,
  type StatementAnalysis,
  type StatementEvents,
  type StatementOptions,
  ignoringColumns,
  userAnalysisColumns,
  isTransferMark,
  readsYesMarks,
  looksLikeHistory,
  EVENT_LIMITS,
  applyExtract,
  alignToTable,
  withLabelColumns,
  alignSecondHeaders,
  blankEmptyMarks,
  withCutSums,
  applyRules,
  RULE_GROUPS,
  ruleRows,
  zeroAmountRows,
  type ParseRules,
  type RecipeReport,
  type RuleGroup,
  type RuleWarning,
  wordSigns,
} from "../domain/index.ts";
import { fileCard } from "./file-card.ts";
import { sheetNotes } from "./sheet-notes.ts";
import { isExcelPackage } from "./xlsx.ts";
import { readDelimitedFile, type FileReading, type ReadOptions } from "./read-file.ts";

/**
 * A statement file read, analysed and read into events (IMP-06@PoC FR 8; IMP-02@PoC FR 3–5, FR 8–12): the reading of
 * the file (encoding and delimiter with their alternatives, the format fingerprint), the engine's decisions on its
 * table, each with alternatives and evidence, and its rows as events with a main leg and a fee leg. Runs only in the
 * isolated parse worker (`isolatedStatementParser`; #607 item 3): the bytes are untrusted. Never logged or audited:
 * the analysis and the events hold the file's cells.
 */
export interface StatementParse {
  readonly reading: Omit<FileReading, "rows" | "headerRow">;
  readonly analysis: StatementAnalysis;
  readonly events: StatementEvents;
  /** The binding to the recipe's account (IMP-06 FR 1): its outcome only, never the value; null without one. */
  readonly account: AccountMatch | null;
  /**
   * IMP-05@PoC FR 1–9: the control checks, the bounds for the history gap, the other-account evidence (masked to the
   * last 4 characters), the signs, the clarifications and the batch's flags.
   */
  readonly checks: StatementChecks;
  /** IMP-06 FR 5, FR 6: what the recipe's rules did — the format fingerprint match, the groups that changed something, the warnings and the rows left out; null without a recipe. */
  readonly recipe: RecipeReport | null;
  /**
   * IMP-09@main-flows FR 2: the column whose cells are read into each of the person's own fields (`category`,
   * `transferMark`, …) — the recipe's roles and the engine's own finds; empty when there is none.
   */
  readonly userCells: readonly { readonly column: number; readonly role: string }[];
}

/** The recipe's account value, opened in the worker (wave 2 row 41 part 3). Never leaves the worker. */
export interface OpenedAccountBinding {
  readonly by: AccountBindingKind;
  readonly value: string;
}

/**
 * BUD-01@main-flows FR 4, IMP-09@main-flows FR 2: the person's own columns read into the events — the recipe's roles
 * first (read also for a file imported as a statement), then the engine's own finds for the roles and columns the recipe
 * did not name.
 */
function withUserCells(
  options: StatementOptions,
  found: readonly { readonly column: number; readonly role: string }[],
): StatementOptions {
  const given = options.userCells ?? [];
  const cells = [
    ...given,
    ...found.filter((f) => !given.some((g) => g.role === f.role || g.column === f.column)),
  ];
  return cells.length === 0 ? options : { ...options, userCells: cells };
}

/**
 * `readDelimitedFile` with the sheet of a workbook chosen by the statement's own reading (IMP-15 FR 8, #2294): every
 * reader of a statement file — the parse, the original page, the history parse — reads the same sheet.
 */
export function readStatementFile(bytes: Uint8Array, options: ReadOptions = {}): FileReading {
  return readDelimitedFile(bytes, options, (sheet) => parseStatement(sheet).events.events);
}

export function parseStatement(
  bytes: Uint8Array,
  options: ReadOptions = {},
  statement: StatementOptions = {},
  binding?: OpenedAccountBinding,
): StatementParse {
  const { rows: fileRows, headerRow, ...reading } = readStatementFile(bytes, options);
  // IMP-06 v2 FR 10, FR 11: the file's locale and the currency the caller names are hints of the analysis.
  const hinted =
    statement.fixedCurrency ??
    (statement.account?.multiCurrency === false ? statement.account.currencies[0] : undefined);
  const context = {
    ...(statement.locale !== undefined ? { locale: statement.locale } : {}),
    ...(hinted !== undefined ? { currencyHint: hinted } : {}),
  };
  const rules =
    statement.rules && headerRow !== null
      ? alignToTable(statement.rules, fileRows[headerRow] ?? [])
      : statement.rules;
  const firstRow = options.skipRows ?? 0;
  // IMP-06 FR 5: rows the recipe skips or filters are blanked for every stage and kept as notes.
  const left = ruleRows(fileRows, headerRow, firstRow, rules);
  const kept =
    left.excluded.size === 0
      ? fileRows
      : fileRows.map((r, i) => (left.excluded.has(i) && i >= firstRow ? [] : r));
  // IMP-06@main-flows FR 1 (BUD-21 FR 29): «—», «N/A» and the like print «no value»: an empty cell in every column.
  // A second header of the same table reads as a repeated one (`alignSecondHeaders`).
  const rows = alignSecondHeaders(
    blankEmptyMarks(kept, headerRow === null ? firstRow : headerRow + 1),
    firstRow,
    headerRow,
  );
  // The figure lines of a block above a second table's header are no operations, when the engine chose the header (a
  // given header reads every row under it). Told from the file's own rows, as `findHeaderRow` does.
  const above =
    options.headerRow === undefined ? preambleFigures(fileRows, firstRow, headerRow) : new Set<number>();
  const operations = above.size === 0 ? rows : rows.map((r, i) => (above.has(i) ? [] : r));
  // The lines about the file keep the figure lines: «Opening balance: 100,000 JPY» or an IBAN there still counts.
  const preamble = preambleRows(rows, firstRow, headerRow, above);
  const upper = options.headerRow === undefined ? rowsAboveSecondHeader(rows, firstRow, headerRow) : null;
  // IMP-05 FR 1: the statement's own figures («Вхідний залишок», «Разом») are found first and left out of the table's
  // analysis and of the events; their values are then read under the table's number format.
  const labelled = new Set([
    ...above,
    ...readFigures(
      rows,
      headerRow,
      firstRow,
      analyzeTable(operations, headerRow, firstRow, upper ? { ...context, preamble: upper } : context),
      above,
    ).exclude,
  ]);
  const table = labelled.size === 0 ? rows : rows.map((r, i) => (labelled.has(i) ? [] : r));
  const told = upper?.map((r, i) => (labelled.has(firstRow + i) && !above.has(firstRow + i) ? [] : r));
  const engine = analyzeTable(table, headerRow, firstRow, told ? { ...context, preamble: told } : context);
  // BUD-21 FR 2, IMP-08 FR 17 (row 243): the columns of the user's own analysis, recognised as a history file's are;
  // for a file imported as a statement they are not read (each is «ignore» for the figures, the events and the checks).
  const userColumns = userAnalysisColumns(table, headerRow, firstRow, engine);
  // BUD-01@main-flows FR 4 (G6 part 2): for a file that is not imported as a statement the cells of the category and the
  // subcategory are read apart (`userCells`, with the transfer mark) and are no part of the description.
  const named =
    statement.userColumns === "ignore"
      ? ignoringColumns(engine, userColumns)
      : ignoringColumns(
          engine,
          userColumns.filter((c) => c.role === "category" || c.role === "subcategory"),
        );
  // IMP-06@main-flows FR 1, IMP-15@main-flows FR 1: the column that names the account is the account role; columns of
  // repeated labels are no part of the description.
  const own = withLabelColumns(named, table, headerRow);
  // IMP-06 FR 4: the overrides come right after the stage they belong to, where they differ from the engine's reading.
  const ruled = rules ? applyRules(own, rows, headerRow, firstRow, rules, preamble) : null;
  const read0 = ruled?.analysis ?? own;
  const options2: StatementOptions = ruled
    ? {
        ...statement,
        ...ruled.statement,
        ...(rules?.dates?.baseYear && statement.baseYear === undefined
          ? { baseYear: rules.dates.baseYear }
          : {}),
      }
    : statement;
  // IMP-15 FR 1, FR 2: several accounts in the table — each row is tagged with its account (the recipe's role «рахунок»
  // names the column; else the engine looks). The wide format's columns become the rows of their accounts (FR 6, FR 7).
  const multi = readFileAccounts(
    operations,
    headerRow,
    read0.columns.find((c) => c.role.chosen.value === "account")?.column,
    read0.columns.some(
      (c) =>
        ["amount", "debit", "credit", "balance"].includes(c.role.chosen.value) &&
        c.role.evidence.some((e) => ["header-word", "recipe-rule", "debit-credit-columns"].includes(e.code)),
    ) ||
      // A trade journal's quantity and price columns are no accounts (IMP-06 v2 FR 13): the engine's own verdict stands.
      isTradeJournal(headerRow === null ? [] : (rows[headerRow] ?? [])),
  );
  // #2278: in a three-decimal currency the balances settle how the amounts write decimals; a recipe's mark stands.
  const analysis = rules?.numbers
    ? read0
    : settleAmountDecimal(
        rows,
        headerRow,
        firstRow,
        read0,
        options2,
        statement.account?.kind,
        labelled,
        multi.byRow,
      );
  const { figures: printed, exclude } = readFigures(rows, headerRow, firstRow, analysis, above);
  // #2287: «####» in a debit or credit column is a sum the sheet cut, never a zero.
  const sides = analysis.columns.filter((c) => ["debit", "credit"].includes(c.role.chosen.value));
  const summed = withCutSums(
    rows,
    alignSecondHeaders(kept, firstRow, headerRow),
    sides.map((c) => c.column),
  );
  const zero = rules?.filters?.skipZeroAmounts
    ? zeroAmountRows(
        summed,
        headerRow === null ? firstRow : headerRow + 1,
        analysis,
        new Set([...labelled, ...exclude]),
      )
    : new Set<number>();
  // BUD-01@main-flows FR 4 (G6 part 2): a file not imported as a statement has its own columns read into the events —
  // but not a column the recipe gives a role: the person's choice, «ignore» included, wins over the engine's find.
  const chosen = new Set(rules?.columns?.map((c) => c.column));
  const withCells = withUserCells(
    options2,
    statement.userColumns === "ignore" ? [] : userColumns.filter((c) => !chosen.has(c.column)),
  );
  const raw = readEvents(
    summed,
    headerRow,
    firstRow,
    analysis,
    { ...withCells, preamble },
    new Set([...labelled, ...exclude, ...zero]),
    multi.byRow,
  );
  // A code of the operation («1», «+») in a «Тип» column is no transfer: the apply would take it for «yes».
  const flag = withCells.userCells?.find((c) => c.role === "transfer-flag");
  const yes =
    flag === undefined ||
    readsYesMarks(
      analysis.columns.find((c) => c.column === flag.column)?.header ?? null,
      options2.userCells?.includes(flag) === true,
    );
  const extracted = yes
    ? raw
    : {
        ...raw,
        events: raw.events.map((e) =>
          e.transferMark != null &&
          isTransferMark(e.transferMark, true) &&
          !isTransferMark(e.transferMark, false)
            ? { ...e, transferMark: null }
            : e,
        ),
      };
  const extract = rules?.extract
    ? applyExtract(extracted.events, rows, rules.extract, EVENT_LIMITS.textChars)
    : null;
  const read = extract ? { ...extracted, events: extract.events } : extracted;
  // IMP-05 FR 6 (Рішення власника (2026-11-20), п. 6): a credit card's positive balance is debt; the reading is
  // inverted only when the balance chain confirms it.
  const card = readCardDebt(read, printed, statement.account?.kind);
  const { figures, debt } = card;
  // IMP-02 FR 5 (#698): whether the amounts include their fees; the checks count what the account moved.
  const printedBasis = readFeeBasis(card.events, figures, analysis);
  const feesExcluded = printedBasis?.basis === "excluded";
  const { chainRows, equationVerified } = checkControls(
    figures,
    feesExcluded ? feesTaken(card.events) : card.events,
  );
  // #2378: the chain proves a reading of a mark only where it confirms fewer rows under the other one.
  const unproven =
    multi.wide === null
      ? unprovenChainRows(rows, analysis, figures, card.events, chainRows)
      : new Set<number>();
  const numberRows = new Set([...chainRows].filter((row) => !unproven.has(row)));
  // #2318: a fee that may be a fraction or a thousand, as the amounts beside it, is not taken — unless the balances,
  // counted with the fees, prove the reading.
  // #2471: nor are the thousands of a doubtful operation's cell, unless the balances prove them.
  const certain = equationVerified
    ? card.events
    : withoutDoubtfulThousands(rows, analysis, card.events, chainRows);
  const taken = withoutZeroTailFees(rows, analysis, certain, numberRows);
  const feeReading = readFeeBasis(taken, figures, analysis);
  const read2 = withFeeBasis(taken, feeReading);
  const events =
    multi.wide !== null
      ? // IMP-15 FR 6, FR 7: the columns of the wide format are rows of their accounts, waiting for confirmation.
        {
          ...read2,
          events: multi.wide,
          currencies: [...new Set(multi.wide.flatMap((e) => (e.currency ? [e.currency] : [])))].sort(),
        }
      : multi.byRow.size === 0
        ? read2
        : {
            ...read2,
            events: read2.events.map((e) => {
              const account = multi.byRow.get(e.row - 1);
              return account === undefined ? e : { ...e, account };
            }),
          };
  // IMP-05 FR 5: a printed sign its direction word denies is «знак не підтверджено», unless the balance chain proves it.
  // Amounts stay as printed. Not where a recipe chose the sign, nor where the engine reads it from elsewhere.
  const signChosen = rules?.sign !== undefined && rules.sign.mode !== "auto";
  const printedBoth =
    analysis.sign?.chosen.value === "as-printed" &&
    analysis.sign.evidence.some((e) => e.code === "negative-amounts");
  const words = printedBoth && !signChosen && multi.wide === null ? wordSigns(kept, analysis, events) : null;
  const moved = (e: typeof events) => (feeReading?.basis === "excluded" ? feesTaken(e) : e);
  // A card's debt the chain does not confirm (FR 6), or a balance that may be a debt or a running total (FR 5): that
  // chain proves no sign.
  const chainOfSigns = () => {
    const controls = checkControls(figures, moved(events));
    const kind = statement.account?.kind;
    const doubt = balanceDoubt(moved(events), analysis, {
      creditCard: isCreditCard(kind, hasCardMask(preamble) || binding?.by === "mask"),
      signChosen,
      startsAtZero: controls.startsAtZero,
      debtInverted: debt?.status === "inverted",
    });
    return doubt.balance ? new Set<number>() : controls.chainRows;
  };
  const proven =
    words && words.denied.size > 0 && debt?.status !== "unconfirmed" ? chainOfSigns() : new Set<number>();
  const marked =
    words === null || words.denied.size === 0
      ? events
      : {
          ...events,
          events: events.events.map((e) =>
            words.denied.has(e.row) && !proven.has(e.row) && !e.flags.includes("sign-unclear")
              ? { ...e, flags: [...e.flags, "sign-unclear" as const] }
              : e,
          ),
        };
  const account = binding ? matchAccount(preamble, binding.by, binding.value) : null;
  const sheets = sheetNotes(bytes);
  const checks = reviewStatement({
    unprovenRows: unproven,
    rows,
    firstRow,
    analysis,
    events: moved(marked),
    figures,
    signChosen,
    ...(words ? { wordRows: words.agreeing } : {}),
    ...(statement.account ? { account: statement.account } : {}),
    match: account,
    masked: binding ? maskedMismatch(preamble, binding.by, binding.value) : null,
    cardInFile: hasCardMask(preamble),
    cardDebt: debt,
    sources: multi.wideSources,
    // IMP-05@main-flows AC 3: a user's table (not imported as a statement) carries no «залишок не перевірявся».
    userTable:
      statement.userColumns !== "ignore" &&
      (looksLikeHistory(userColumns) || multi.wide !== null || multi.byRow.size > 0),
  });
  // IMP-08 FR 2 (row 230): the bank, the one currency and the masked number the file names for its own account.
  const fileCurrencies = [...events.currencies, ...(figures.currency ? [figures.currency] : [])];
  const detected = detectAccount(preamble, fileCurrencies, statement.institutions);
  return {
    reading,
    analysis,
    events: marked,
    account,
    // Per role the first column is the one read; a table with one amount column per account reads none of them.
    userCells: (multi.wide !== null ? [] : (withCells.userCells ?? [])).filter(
      (c, i, all) => all.findIndex((x) => x.role === c.role) === i,
    ),
    checks: {
      ...checks,
      detected,
      ...(userColumns.length > 0 ? { userColumns } : {}),
      // IMP-08@main-flows FR 7: an account named in the rows takes the one currency its rows print.
      ...(multi.summary
        ? {
            accounts: withReadRows(
              withRowCurrencies(multi.summary, events.events, events.derivedCurrencies),
              events.events,
            ),
          }
        : events.derivedCurrencies
          ? { currencyDerived: true as const }
          : {}),
      ...(sheets.length > 0 ? { sheets } : {}),
      card: fileCard({
        workbook: isExcelPackage(bytes),
        encoding: reading.encoding.chosen.encoding,
        delimiter: reading.delimiter.chosen.delimiter,
        events: events.events,
        dataRows: analysis.table.dataRows,
        userColumns,
        multiAccount: multi.wide !== null || multi.byRow.size > 0,
        bank: detected.bank !== undefined,
      }),
    },
    recipe: rules
      ? recipeReport(
          rules,
          reading.format?.fingerprint ?? null,
          ruled?.changed ?? new Set(),
          [...left.warnings, ...(ruled?.warnings ?? []), ...(extract?.warnings ?? [])],
          [...left.notes, ...[...zero].map((i) => ({ row: i + 1, note: "filtered-by-recipe" as const }))],
          extract?.changed === true,
        )
      : null,
  };
}

function recipeReport(
  rules: ParseRules,
  fingerprint: string | null,
  changed: ReadonlySet<RuleGroup>,
  warnings: readonly RuleWarning[],
  notes: RecipeReport["notes"],
  extracted: boolean,
): RecipeReport {
  const groups = new Set(changed);
  if (notes.some((n) => n.note === "skipped-by-recipe")) groups.add("file");
  if (notes.some((n) => n.note === "filtered-by-recipe")) groups.add("filters");
  if (extracted) groups.add("extract");
  const expected = rules.expectedFingerprint ?? null;
  return {
    format:
      expected === null || fingerprint === null ? "unknown" : expected === fingerprint ? "match" : "changed",
    changed: RULE_GROUPS.filter((g) => groups.has(g)),
    warnings,
    notes: [...notes].sort((a, b) => a.row - b.row),
  };
}
