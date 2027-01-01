import { Decimal } from "@willowsum/domain-kernel";
import type { UserAnalysisColumn } from "./history.ts";
import type { DetectedAccount } from "./detect.ts";
import type { AccountBindingKind, AccountMatch } from "./account.ts";
import type { StatementAnalysis } from "./analysis.ts";
import type { FileAccounts } from "./file-accounts.ts";
import type { CardDebt } from "./card-debt.ts";
import { checkControls, type ControlCheck, type StatementBounds } from "./checks.ts";
import { clarifications, type Clarification } from "./clarify.ts";
import type { StatementEvents } from "./events.ts";
import type { DeclaredFigures } from "./figures.ts";
import { balanceDoubt, reviewSigns, type SignReview } from "./signs.ts";

/**
 * The batch's review of one statement (IMP-05@PoC FR 1–9): the control checks, the bounds the next statement is
 * compared with (FR 3), the evidence of another account (FR 4), the signs (FR 5, FR 6), the clarifications (FR 7,
 * FR 8) and the batch's flags with their level — «блокування» (`block`) or «перегляд» (`review`). Any flag means «не
 * приймати документ автоматично». Storing decisions and refusing to apply (FR 10, FR 11) are import-sessions'.
 */
export type Severity = "block" | "review";

export type BatchFlagCode =
  /** FR 2, AC1: a control check does not agree. */
  | "checksum-mismatch"
  /** FR 4, AC3, EC3: the file's IBAN, card or currency is another account's. */
  | "foreign-account"
  /** FR 6, AC5. */
  | "card-sign"
  /** FR 9. */
  | "formula-cells"
  | "hidden-sheets"
  | "balance-not-checked"
  | "no-transactions";

export interface BatchFlag {
  readonly code: BatchFlagCode;
  readonly severity: Severity;
  /** `checksum-mismatch`: the difference of the first check that does not agree, and its kind. */
  readonly difference?: string;
  readonly check?: ControlCheck["kind"];
  /** `formula-cells`, `hidden-sheets`: how many. */
  readonly count?: number;
  /** `card-sign`. */
  readonly positive?: number;
  readonly negative?: number;
}

export const FLAG_SEVERITY: Readonly<Record<BatchFlagCode, Severity>> = {
  "checksum-mismatch": "review",
  "foreign-account": "block",
  "card-sign": "review",
  "formula-cells": "review",
  "hidden-sheets": "review",
  "balance-not-checked": "review",
  "no-transactions": "review",
};

/** A reason of «чужий рахунок», masked to the last 4 characters (IBAN, card); a currency is its code. */
export interface MismatchReason {
  readonly kind: "iban" | "card" | "currency";
  readonly file: string;
  readonly account: string;
}

export interface AccountEvidence {
  readonly status: "match" | "mismatch" | "not-checked";
  readonly reasons: readonly MismatchReason[];
}

/**
 * FLW-10@main-flows AC1, IMP-08@main-flows FR 4, AC27 (main-flows PR 7): the facts the file's card shows besides the
 * checks — what kind of data the file is, how it was read, the period of its rows, the share parsed and whether the
 * card asks «категорії банку чи ваш розбір». Never a value of the file.
 */
export interface FileCard {
  /** `statement` — a bank statement; `table` — the user's own table (a history file, several accounts, the wide format). */
  readonly kind: "statement" | "table";
  /** The chosen encoding and delimiter (the card's «Кодування»); null — not known (a workbook has none). */
  readonly encoding: string | null;
  readonly delimiter: string | null;
  /** First and last date (ISO) of the file's rows; null — no row has a date. */
  readonly period: { readonly from: string; readonly to: string } | null;
  /** Rows parsed of the rows the table has (`inTable` is never below `parsed`). */
  readonly rows: { readonly parsed: number; readonly inTable: number };
  /** A statement with a column of categories: the card asks whose categories they are (FR 4). */
  readonly categoryQuestion: boolean;
}

/** What a new reading leaves to the person: codes, table and row numbers and counts only. */
export interface EngineChecks {
  /** The open fields that block «Застосувати»; `table` null — a field of the file or of an account. */
  readonly open: readonly { readonly field: string; readonly table: number | null }[];
  /** Open fields that do not block: the system's choice stands. */
  readonly systemAnswered: number;
  /** The rows are numbered as the «original» view counts a workbook of several sheets; absent — in file order. */
  readonly numbering?: "sheets";
  /** Null — the person need not confirm a look at the rows. */
  readonly review: { readonly reason: string; readonly rows: readonly number[] } | null;
  /** IMP-17@engine FR 2: every group that does not agree, so a balance choice is told apart from another mismatch. */
  readonly mismatches?: readonly EngineMismatch[];
  /** IMP-15@engine: every account of the file is «Не імпортувати» — it has no operations and nothing is asked of it. */
  readonly skipped?: true;
}

export interface EngineMismatch {
  /** IMP-17@engine: what a balance mismatch looks like (`domain/engine/status/looks.ts`); absent — not told. */
  readonly looks?: "missing" | "half" | "sign" | "comma";
  /** The group's place among the reading's groups (one per account and currency). */
  readonly group: number;
  readonly currency: string | null;
  readonly kind: string;
  readonly value: string;
}

export interface StatementChecks {
  readonly currency: string | null;
  /**
   * IMP-02@main-flows FR 1 (G14): every currency the file's rows and its figures print, sorted; the step «Рахунки» shows
   * them. Absent in checks recorded before it (the step then has the one `currency`).
   */
  readonly currencies?: readonly string[];
  /** The file's one account: its currency was told by the equal card and operation amounts, an assumption. */
  readonly currencyDerived?: true;
  readonly figures: DeclaredFigures;
  readonly controls: readonly ControlCheck[];
  readonly bounds: StatementBounds;
  readonly account: AccountEvidence;
  readonly signs: SignReview;
  readonly clarifications: readonly Clarification[];
  readonly flags: readonly BatchFlag[];
  /** A credit card's printed debt (Рішення власника (2026-11-20), п. 6, `readCardDebt`): null — the rule did not apply. */
  readonly cardDebt?: CardDebt | null;
  /**
   * IMP-08@PoC FR 2 (row 230): what the file says about its own account — bank, currency, number masked to its last 4
   * characters — for «Створити рахунок». Absent in checks recorded before it.
   */
  readonly detected?: DetectedAccount;
  /**
   * BUD-21@PoC FR 2, IMP-08@PoC FR 17 (row 243): the columns of the user's own analysis the file has (numbers and roles,
   * never a value); absent — none, or checks recorded before it.
   */
  readonly userColumns?: readonly UserAnalysisColumn[];
  /**
   * IMP-15@main-flows FR 1, FR 2 (G2 part 2): the accounts the file holds when it holds several (an account column,
   * blocks, the wide format); absent — one account (the file's own), or checks recorded before it.
   */
  readonly accounts?: FileAccounts;
  /**
   * IMP-15@main-flows FR 8 (G2 part 3): the sheets of a workbook that are not accounts, with the reason the file's card
   * shows: `continuation` — read as the continuation of an earlier sheet's table (sheets of years or months with the
   * same columns), `no-transactions` — a summary or an empty sheet. Absent — no workbook, one sheet, or nothing skipped.
   */
  readonly sheets?: readonly {
    readonly sheet: string;
    readonly reason: "continuation" | "no-transactions";
  }[];
  /** FLW-10@main-flows AC1, IMP-08@main-flows FR 4, AC27: the facts of the file's card; absent in checks recorded before. */
  readonly card?: FileCard;
  /** ENG-07@engine FR 9, FR 14, ENG-08@engine FR 8: present whenever the new engine made the statement. */
  readonly engine?: EngineChecks;
}

export interface ReviewInput {
  /** #2378: rows whose reading of a mark the balance chain does not prove. */
  readonly unprovenRows?: ReadonlySet<number>;
  readonly rows: readonly (readonly string[])[];
  readonly firstRow: number;
  readonly analysis: StatementAnalysis;
  readonly events: StatementEvents;
  readonly figures: DeclaredFigures;
  /** The account the file is bound to or chosen for: its currencies and kind (accounts' `ACCOUNT_KINDS`). */
  readonly account?: {
    readonly currencies: readonly string[];
    readonly multiCurrency: boolean;
    readonly kind?: string;
  };
  /** The binding's outcome and its masked reason (`maskedMismatch`). */
  readonly match: AccountMatch | null;
  readonly masked: { readonly file: string; readonly account: string } | null;
  /** A masked card in the rows before the table. */
  readonly cardInFile: boolean;
  /** Hidden sheets of a workbook (none in CSV and TSV). */
  readonly hiddenSheets?: number;
  /** The sign comes from the recipe's bank profile. */
  readonly profileSign?: boolean;
  /** `readCardDebt`'s outcome: `events` and `figures` are then its reading (inverted when the chain confirmed it). */
  readonly cardDebt?: CardDebt | null;
  /**
   * IMP-05@main-flows FR 4, AC 3, EC 1: the file is a user's table with its own analysis (a column of categories or of
   * transfer marks read as the user's, an account column, blocks or the wide format), not a bank statement: «залишок не
   * перевірявся» is a fact about a statement only, so a table has no such flag.
   */
  readonly userTable?: boolean;
  /** IMP-15 FR 7: the cell of each wide event (`readFileAccounts().wideSources`); absent — an event's number is its file row. */
  readonly sources?: ReadonlyMap<number, { readonly index: number; readonly column: number }> | null;
  /** A recipe chose the sign (`SignContext.signChosen`). */
  readonly signChosen?: boolean;
  /** Rows (from 1) whose direction word says what the printed sign says (`wordSigns`). */
  readonly wordRows?: ReadonlySet<number>;
}

/** A cell a spreadsheet would run: «=…», «@…», or a function after a sign («+SUM(», «-cmd|»). Never run here. */
const FORMULA = /^(?:[=@]\S|[+-][A-Za-z_][\w.]*[(|])/;

export function accountEvidence(
  match: AccountMatch | null,
  masked: ReviewInput["masked"],
  account: ReviewInput["account"],
  currencies: readonly string[],
): AccountEvidence {
  const reasons: MismatchReason[] = [];
  if (match?.status === "mismatch" && masked) {
    const kind: Record<AccountBindingKind, MismatchReason["kind"]> = {
      iban: "iban",
      "account-number": "iban",
      mask: "card",
    };
    reasons.push({ kind: kind[match.by], ...masked });
  }
  // EC3: a file in a currency a single-currency account does not hold.
  if (account && !account.multiCurrency && account.currencies.length > 0) {
    const foreign = currencies.filter((c) => !account.currencies.includes(c));
    if (foreign.length > 0)
      reasons.push({ kind: "currency", file: foreign.join(", "), account: account.currencies.join(", ") });
  }
  // A mismatch stays one even without a masked reason: it never fails open to «not-checked».
  if (reasons.length > 0 || match?.status === "mismatch") return { status: "mismatch", reasons };
  return { status: match?.status === "match" ? "match" : "not-checked", reasons };
}

/** The account's kind says whether it is a credit card; without one, a card shown by the file does. */
export const isCreditCard = (kind: string | undefined, cardShown: boolean): boolean =>
  kind === undefined ? cardShown : kind === "credit-card";

export function reviewStatement(input: ReviewInput): StatementChecks {
  const { rows, analysis, events, figures } = input;
  const controls = checkControls(figures, events);
  const kind = input.account?.kind;
  const card = input.cardInFile || kind === "credit-card" || input.match?.by === "mask";
  const creditCard = isCreditCard(kind, card);
  const signs = reviewSigns(events, analysis, {
    chainRows: controls.chainRows,
    totalsVerified: controls.totalsVerified,
    equationVerified: controls.equationVerified,
    startsAtZero: controls.startsAtZero,
    profile: input.profileSign ?? false,
    card,
    creditCard,
    debtUnconfirmed: input.cardDebt?.status === "unconfirmed",
    debtInverted: input.cardDebt?.status === "inverted",
    signChosen: input.signChosen ?? false,
    ...(input.wordRows ? { wordRows: input.wordRows } : {}),
  });
  // IMP-17@poc FR 3 (#2492): what the closing balance means is not known. A figure the file labels the closing balance
  // says what it is; only one taken from a balance column may be a debt or a running total.
  // A debt is printed positive here and a running total of money in is positive: a closing balance of zero or below, on a
  // chain that holds and does not start from zero, is money.
  const chains = controls.checks.filter((c) => c.kind === "balance-chain");
  const owedOrEmpty =
    controls.bounds.closing !== null &&
    !new Decimal(controls.bounds.closing).greaterThan(0) &&
    !controls.startsAtZero &&
    chains.every((c) => c.status === "verified");
  const balanceUnclear =
    input.cardDebt?.status === "unconfirmed" ||
    (figures.closing === null &&
      !owedOrEmpty &&
      balanceDoubt(events, analysis, {
        creditCard,
        signChosen: input.signChosen ?? false,
        startsAtZero: controls.startsAtZero,
        debtInverted: input.cardDebt?.status === "inverted",
      }).balance);
  // EC3: the file's currencies are the rows' and the one printed with the statement's own figures — rows without a
  // currency take the account's, so only the figures show that the file is another currency's.
  const fileCurrencies = [
    ...new Set([...events.currencies, ...(figures.currency ? [figures.currency] : [])]),
  ].sort();
  const account = accountEvidence(input.match, input.masked, input.account, fileCurrencies);
  const flags: BatchFlag[] = [];
  const add = (code: BatchFlagCode, extra: Omit<BatchFlag, "code" | "severity"> = {}) =>
    flags.push({ code, severity: FLAG_SEVERITY[code], ...extra });
  const mismatch = controls.checks.find((c) => c.status === "mismatch");
  if (mismatch)
    add("checksum-mismatch", {
      check: mismatch.kind,
      ...(mismatch.difference !== null ? { difference: mismatch.difference } : {}),
    });
  if (account.status === "mismatch") add("foreign-account");
  if (signs.card) add("card-sign", signs.card);
  let formulas = 0;
  for (let i = input.firstRow; i < rows.length; i++)
    for (const cell of rows[i]!) if (FORMULA.test(cell.trim())) formulas++;
  if (formulas > 0) add("formula-cells", { count: formulas });
  if ((input.hiddenSheets ?? 0) > 0) add("hidden-sheets", { count: input.hiddenSheets! });
  if (
    input.userTable !== true &&
    controls.checks.find((c) => c.kind === "balance-equation")!.status === "not-checked"
  )
    add("balance-not-checked");
  if (events.events.length === 0) add("no-transactions");
  return {
    currency: controls.currency,
    currencies: fileCurrencies,
    figures,
    controls: controls.checks,
    bounds: balanceUnclear ? { ...controls.bounds, balanceUnclear: true } : controls.bounds,
    account,
    signs,
    clarifications: clarifications(
      rows,
      analysis,
      events,
      new Set([...controls.chainRows].filter((row) => !input.unprovenRows?.has(row))),
      input.sources ?? null,
    ),
    flags,
    cardDebt: input.cardDebt ?? null,
  };
}
