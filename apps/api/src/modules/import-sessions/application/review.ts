import {
  historyGap,
  readingFits,
  type BatchFlag,
  type BatchFlagCode,
  type HistoryGap,
  type MismatchReason,
  type StatementBounds,
  type StatementChecks,
} from "../../file-parsers/index.ts";
import { isCurrencyAcceptedOn, isCurrencyCode } from "@willowsum/domain-kernel";
import type { FileChecks } from "./account-balances.ts";
import { filledAfterGroup, isKeptHeader, keptHeader, withFilledSigns } from "./fill-amount.ts";
import { typedRows, checkedFields, type RowFacts, type RowFields } from "./typed-fields.ts";
import { createdAccountId, OWN_ACCOUNT } from "./account-ids.ts";
import { categoryKey, cutLabel } from "./category-ids.ts";
import { ibanVerdict, type AccountIbanTails } from "../domain/iban-tail.ts";

/**
 * The batch's review of its statements (IMP-05@PoC FR 2–4, FR 7, FR 10, FR 11; AC1, AC3, AC6–AC8): each file's checks
 * from the parse (`StatementChecks`, file-parsers) with its history gap against the last applied statement of the same
 * account, the person's decisions, and the readiness to apply. Pure: no clock, no I/O.
 *
 * Decisions sit in slots; a new decision in a slot replaces the old one, so a decision can be repeated until the batch is
 * applied (FR 10). A row's own decision wins over its file's group decision, which wins over the batch's (Рішення
 * ведучого, 2026-11-20). Among group decisions «виключити» wins over «перевернути знак», which wins over «прийняти».
 */
export const ROW_ACTIONS = ["accept", "flip-sign", "exclude", "include", "import-anyway"] as const;
export type RowAction = (typeof ROW_ACTIONS)[number];
export const GROUPS = ["review", "clarify"] as const;
export type Group = (typeof GROUPS)[number];
export const GROUP_ACTIONS = ["accept", "exclude", "flip-sign"] as const;
export type GroupAction = (typeof GROUP_ACTIONS)[number];
export const BALANCE_CHOICES = ["update", "keep"] as const;
/** FR 2: «Застосувати й оновити залишок до виписки» (`update`) or «Застосувати без оновлення залишку» (`keep`). */
export type BalanceChoice = (typeof BALANCE_CHOICES)[number];
export const DATE_ORDER_CHOICES = ["dmy", "mdy"] as const;

/** A decision as the person sends it. `fileId` is the batch file's id; null in a group or flag decision — the batch. */
export type DecisionInput =
  /** ENG-07@engine FR 14: «Я переглянув рядки» of a file whose new reading asks for it; any new reading drops it. */
  | { readonly kind: "rows-reviewed"; readonly fileId: string; readonly parseId?: string }
  /** IMP-05@main-flows FR 7: the fields of a row the person typed by hand; `fields: null` takes them back. */
  | {
      readonly kind: "row-fields";
      readonly fileId: string;
      readonly row: number;
      readonly fields: RowFields | null;
    }
  /**
   * IMP-05@main-flows: an empty amount is taken from the column `column` of no role, in `currency`; `column: null` takes
   * the choice back. `header` and `unsure` are the check's own (`fill-amount.ts`), never the person's.
   */
  | {
      readonly kind: "fill-amount";
      readonly fileId: string;
      readonly column: number | null;
      readonly currency: string | null;
      readonly header?: string;
      readonly unsure?: readonly number[];
    }
  | { readonly kind: "row"; readonly fileId: string; readonly row: number; readonly action: RowAction }
  | {
      readonly kind: "reading";
      readonly fileId: string;
      readonly row: number;
      /** The chosen reading as a decimal text, e.g. «1234» or «1.234». */
      readonly value: string;
      /** «застосувати до файлу» (FR 7, AC6): the same decimal separator for the file's other ambiguous amounts. */
      readonly applyToFile: boolean;
    }
  | { readonly kind: "date-order"; readonly fileId: string; readonly order: "dmy" | "mdy" }
  | {
      readonly kind: "group";
      readonly fileId: string | null;
      readonly group: Group;
      readonly action: GroupAction;
    }
  | { readonly kind: "flag"; readonly fileId: string | null; readonly code: BatchFlagCode }
  /** FR 4, AC3: «Так, це правильний рахунок». */
  | { readonly kind: "account"; readonly fileId: string }
  | {
      readonly kind: "balance";
      readonly fileId: string;
      readonly choice: BalanceChoice;
      readonly parseId?: string;
    }
  /**
   * IMP-15@main-flows FR 3 (G2 part 2): the decision on one account of a file with several (`FileAccount.key`):
   * «Це мій наявний» (`existing`, with the space's account), «Додати до іншого…» (`merge`, into another account of the
   * file that is `existing` or `create`) or «Пропустити» (`skip`). IMP-08@main-flows FR 8 (G3): «Створити рахунок»
   * (`create`) is a decision too — the apply makes the account (nothing before it). The only account of a file with no
   * list of accounts has the key `own`.
   */
  | {
      readonly kind: "file-account";
      readonly fileId: string;
      readonly account: string;
      readonly action: FileAccountAction;
      readonly accountId?: string;
      readonly into?: string;
      /**
       * IMP-08@main-flows FR 21, only a file's own account with `merge`: another file of the batch whose own account this
       * file's operations go to (files of one account over different periods). Never chained.
       */
      readonly intoFile?: string;
      /**
       * FR 7 (the wide format's column): the account's name as the person renamed it; IMP-08@main-flows FR 8 (G3) with
       * `create`: the name the account is made under (a file's own: required).
       */
      readonly name?: string;
      /** IMP-08@main-flows FR 8 (G3), with `create`: the currency the account is made in; absent — the file's. */
      readonly currency?: string;
      /**
       * IMP-08@main-flows FR 8, FIN-01@main-flows FR 2 (G3 part 2), with `create` or `existing`: the balance for today
       * of the account, one figure per currency (decimal text in the currency's units, never a float); absent or empty
       * — none given, the account shows «Вказати залишок». The apply sets the opening balance back from it.
       */
      readonly balances?: readonly FileAccountBalance[];
      /**
       * IMP-02@main-flows FR 3, AC3 (G14 part 2), with `existing`: the currencies of the file the apply adds to the
       * account as wallets («+ додати ще валюту»); codes only, each once, sorted, at most {@link ADD_CURRENCIES_MAX},
       * each one a currency the file has. Absent — none.
       */
      readonly addCurrencies?: readonly string[];
      /**
       * IMP-08@main-flows FR 8 (#2379), set by the server, with `existing` for an account of a file with several: the
       * currency of the chosen account when it was chosen; null — it holds several. Never taken from a request or sent.
       */
      readonly heldCurrency?: string | null;
      /**
       * ENG-08@engine FR 4, set by the server, with `create`: sent with a change of which files are one account, so it
       * is no answer of what the account holds. Never taken from a request or sent.
       */
      readonly regrouped?: true;
      /**
       * IMP-08@main-flows FR 21, only a file's own account with `create` and no `intoFile`: the screen saved its default
       * and the person did not answer. The apply does the same with it; an offer to join the file comes back.
       */
      readonly byDefault?: true;
    }
  /**
   * IMP-08@main-flows FR 7: the currency of one account of a file as the person says it — in one currency (`currency`)
   * or in several (`currency` null). Its own decision, apart from the account's; it changes only how the draft is read
   * (`account-currency.ts`).
   */
  | {
      readonly kind: "account-currency";
      readonly fileId: string;
      readonly account: string;
      readonly currency: string | null;
      readonly multiCurrency: boolean;
    }
  /**
   * IMP-15@main-flows FR 7 (G2 part 3): «Підтвердити рахунки» — the person has looked at the accounts the columns of a
   * file in the wide format became. Until it is stored, no decision on those columns counts and their rows wait.
   */
  | { readonly kind: "file-accounts-confirm"; readonly fileId: string }
  /**
   * IMP-08@main-flows FR 9, FR 10 (G3 part 3): the decision on one category the file's rows name (`value`, as the file
   * prints it): «Створити категорію» (`create`; the apply makes it — nothing before it — in the space's group
   * `groupId` or in a new group `newGroup`) or «Пропустити» (`skip`; the rows stay without a category). The slot is
   * the label's key (a hash of the folded label).
   */
  | {
      readonly kind: "file-category";
      readonly fileId: string;
      readonly value: string;
      readonly action: FileCategoryAction;
      /** With `create`: the name the category is made under; absent — the value. */
      readonly name?: string;
      /** With `create`: an existing group of the space (exactly one of `groupId` and `newGroup`). */
      readonly groupId?: string;
      readonly newGroup?: FileCategoryNewGroup;
      /** With `map` (G15 part 1): the category of the space the rows of this label go to. */
      readonly categoryId?: string;
    }
  /**
   * IMP-08@main-flows FR 9, FR 10 (G15 part 1): «Імпортувати без категорій» (`none`) — the file's rows take no category,
   * whatever the decisions on its labels say and whatever the names match — or the transfer of the file's own
   * categories back (`carry`, the default). One decision for a file, the later replaces the earlier.
   */
  | { readonly kind: "file-categories"; readonly fileId: string; readonly mode: FileCategoriesMode };

export const FILE_CATEGORIES_MODES = ["carry", "none"] as const;
export type FileCategoriesMode = (typeof FILE_CATEGORIES_MODES)[number];

export const FILE_CATEGORY_ACTIONS = ["create", "skip", "map"] as const;
export type FileCategoryAction = (typeof FILE_CATEGORY_ACTIONS)[number];
export interface FileCategoryNewGroup {
  readonly name: string;
  readonly type: "expense" | "income";
}
/** The longest category or group name (categories' `NAME_MAX`). */
export const CATEGORY_NAME_MAX = 60;

/** The balance for today of one currency of an account made or taken from a file. */
export interface FileAccountBalance {
  readonly currency: string;
  readonly amount: string;
}

/** IMP-02@main-flows FR 3 (G14 part 2, issue #1774): at most this many currencies one decision adds to an account. */
export const ADD_CURRENCIES_MAX = 20;

/** At most this many currencies of one account carry a balance in a decision. */
export const BALANCES_MAX = 10;

export const FILE_ACCOUNT_ACTIONS = ["existing", "merge", "skip", "create"] as const;
export type FileAccountAction = (typeof FILE_ACCOUNT_ACTIONS)[number];

/** A stored decision: a reading keeps the chosen decimal separator too (for «застосувати до файлу»). */
export type StoredDecision =
  | Exclude<DecisionInput, { kind: "reading" }>
  | (Extract<DecisionInput, { kind: "reading" }> & { readonly decimal: "," | "." });

export interface Decided {
  readonly slot: string;
  readonly fileId: string | null;
  readonly decision: StoredDecision;
  readonly decidedBy: string;
  readonly decidedAt: Date;
}

/** One file's review as stored: its checks, its account and the history gap found when they were recorded. */
export interface FileReview {
  readonly batchFileId: string;
  readonly batchId: string;
  /** The account the file is bound to or chosen for (accounts' id); null — not known yet. */
  readonly accountId: string | null;
  /** That account's currency (a single-currency account), for the readings (FR 7) when the file names none. */
  readonly accountCurrency: string | null;
  /** FR 4: the space's account that fits the file, offered with «чужий рахунок»; null — none found. */
  readonly suggestedAccountId: string | null;
  readonly checks: StatementChecks;
  readonly history: HistoryGap;
  /** The previous statement the history was compared with (a batch file of an applied batch); null — none. */
  readonly previousFileId: string | null;
  readonly recordedAt: Date;
}

/** FR 3: the history gap against the previous statement's bounds (null — no applied statement of the account yet). */
export const historyOf = (previous: StatementBounds | null, checks: StatementChecks): HistoryGap =>
  historyGap(previous, checks.bounds);

/** The slot a decision fills; a new decision in the same slot replaces the old one (FR 10). */
/** The rows of each file's parse; a map also says what was read of a row. */
export type EventRows = ReadonlyMap<string, ReadonlySet<number> | ReadonlyMap<number, RowFacts>>;

export function slotOf(d: DecisionInput): string {
  const scope = d.fileId ?? "batch";
  switch (d.kind) {
    case "row":
      return `row:${scope}:${d.row}`;
    case "row-fields":
      return `row-fields:${scope}:${d.row}`;
    case "fill-amount":
      return `fill-amount:${scope}`;
    case "reading":
      return d.applyToFile ? `reading:${scope}:file` : `reading:${scope}:${d.row}`;
    case "date-order":
      return `date-order:${scope}`;
    case "group":
      return `group:${scope}:${d.group}`;
    case "flag":
      return `flag:${scope}:${d.code}`;
    case "account":
      return `account:${scope}`;
    case "balance":
      return `balance:${scope}`;
    case "file-account":
      return `file-account:${scope}:${d.account}`;
    case "account-currency":
      return `account-currency:${scope}:${d.account}`;
    case "file-accounts-confirm":
      return `file-accounts-confirm:${scope}`;
    case "file-category":
      return `file-category:${scope}:${categoryKey(cutLabel(d.value))}`;
    case "file-categories":
      return `file-categories:${scope}`;
    case "rows-reviewed":
      return `rows-reviewed:${scope}`;
  }
}

/**
 * G3 part 2: the balances of a decision as stored — each currency once, a known code, the amount a plain decimal with no
 * more decimals than the currency has (the figure is money: never rounded here), at most {@link BALANCES_MAX}.
 */
function checkedBalances(
  given: readonly FileAccountBalance[] | undefined,
  refuse: (issue: DecisionIssue) => never,
): readonly FileAccountBalance[] {
  if (!given || given.length === 0) return [];
  if (given.length > BALANCES_MAX) return refuse("ACCOUNT_BALANCE_INVALID");
  const seen = new Set<string>();
  return given.map(({ currency, amount }) => {
    if (!isCurrencyCode(currency) || seen.has(currency) || !/^-?\d{1,15}(\.\d{1,8})?$/.test(amount))
      return refuse("ACCOUNT_BALANCE_INVALID");
    seen.add(currency);
    if (!readingFits(amount.replace(/^-/, ""), currency)) return refuse("ACCOUNT_BALANCE_INVALID");
    return { currency, amount };
  });
}

/**
 * G14 part 2: the currencies a decision adds to the account — a known code, each once, sorted, at most
 * {@link ADD_CURRENCIES_MAX}, and only a currency the file has (its checks list it): the person never adds one the file
 * does not bring.
 */
function checkedAddCurrencies(
  given: readonly string[] | undefined,
  file: FileReview,
  refuse: (issue: DecisionIssue) => never,
): readonly string[] {
  if (!given || given.length === 0) return [];
  if (given.length > ADD_CURRENCIES_MAX) return refuse("ADD_CURRENCY_INVALID");
  const inFile = new Set(fileCurrencies(file));
  const codes = new Set<string>();
  for (const c of given) {
    if (typeof c !== "string" || !isCurrencyCode(c) || !inFile.has(c)) return refuse("ADD_CURRENCY_INVALID");
    codes.add(c);
  }
  return [...codes].sort();
}

/** Every currency a file's checks name: the statement's, its list, its accounts' and the account's. */
function fileCurrencies(f: FileReview): readonly string[] {
  return [
    ...(f.checks.currencies ?? []),
    ...(f.checks.currency ? [f.checks.currency] : []),
    ...f.checks.account.reasons.flatMap((r) => (r.kind === "currency" ? r.file.split(", ") : [])),
    ...(f.checks.accounts?.accounts.flatMap((a) => (a.currency ? [a.currency] : [])) ?? []),
  ];
}

/** Why a decision is refused (nothing of the request is written). */
export type DecisionIssue =
  /** FR 7, AC7: the reading has more decimals than the currency allows. */
  | "READING_TOO_PRECISE"
  /** The file is not one of the batch's checked files. */
  | "UNKNOWN_FILE"
  /** IMP-15 FR 3: the account is not one of the space's open accounts (another space's, unknown or closed: one answer). */
  | "UNKNOWN_ACCOUNT"
  /** IMP-15@main-flows FR 4 (owner decision 2026-12-18, «5. в»): the file account's IBAN is not the IBAN of the account chosen for it (or of its saved setting). */
  | "ACCOUNT_IBAN_MISMATCH"
  /** The row, the reading, the flag or the question is not in the file's checks. */
  | "NOT_IN_CHECKS"
  /** IMP-08@main-flows FR 8: «Створити рахунок» has no name (a file's own account) or no currency to be made in. */
  | "ACCOUNT_NAME_REQUIRED"
  | "ACCOUNT_CURRENCY_REQUIRED"
  /** IMP-08@main-flows FR 7, AC49: the existing account has another currency (or several): its own wins. */
  | "ACCOUNT_CURRENCY_MISMATCH"
  /** IMP-08@main-flows FR 8: a balance with an unknown currency, a repeated one, more decimals than the currency has, or not a number. */
  | "ACCOUNT_BALANCE_INVALID"
  /** IMP-02@main-flows FR 3 (G14 part 2): a currency to add that is not a known code, not one the file has, repeated beyond use, or too many. */
  | "ADD_CURRENCY_INVALID"
  /** IMP-08@main-flows FR 9: «Створити категорію» with no value, a name or group name that is too long or empty, or with no group (or both). */
  | "CATEGORY_INVALID"
  /** IMP-05@main-flows FR 7: a typed field that is not a value of its kind (a date, an amount, a text), or none at all. */
  | "FIELD_INVALID"
  /** IMP-05@main-flows FR 7: a typed currency that is not known, or not accepted on the row's date. */
  | "FIELD_CURRENCY_INVALID"
  /** ENG-08@engine FR 10: a look or a balance choice on a new reading without the parse it was made on. */
  | "PARSE_ID_REQUIRED"
  /** ENG-08@engine FR 16: the space left the new engine — the file is read again first. */
  | "read-again";

export class DecisionRefused extends Error {
  readonly issue: DecisionIssue;
  readonly index: number;

  constructor(issue: DecisionIssue, index: number) {
    super(`Decision ${index} refused: ${issue}`);
    this.name = "DecisionRefused";
    this.issue = issue;
    this.index = index;
  }
}

/** The currency a file's readings are checked against (FR 7): the statement's, else its account's. */
const currencyOf = (f: FileReview): string | null => f.checks.currency ?? f.accountCurrency;

/** The rows the column holds a number for, with the date of each. */
const offeredBy = (rows: ReadonlyMap<number, RowFacts>, column: number) =>
  [...rows].flatMap(([row, facts]) => {
    const filler = facts.fillers?.find((f) => f.column === column);
    return filler ? [[row, { ...filler, date: facts.date }] as const] : [];
  });

/**
 * The choices a differing balance takes. «apply and set the balance» needs a balance to set: the printed figure of a file
 * with several accounts belongs to none of them (IMP-15 FR 4), and a new reading may have none (IMP-17@engine FR 2); a
 * file read the old way: as before.
 */
const balanceChoicesOf = ({ checks }: FileReview): readonly BalanceChoice[] =>
  (checks as FileChecks).accountBalances === undefined &&
  (checks.engine === undefined || checks.bounds.closing !== null)
    ? BALANCE_CHOICES
    : ["keep"];

/**
 * IMP-17@engine: every place the file's balances do not add up looks like operations missing from it. Such a mismatch
 * asks nothing: the server takes the choice itself. A balance of unknown meaning or typed by a person is not one.
 */
const missingOnly = ({ checks }: FileReview): boolean => {
  const mismatches = checks.engine?.mismatches ?? [];
  return (
    checks.flags.some((flag) => flag.code === "checksum-mismatch") &&
    !checks.bounds.balanceUnclear &&
    !checks.bounds.closingEntered &&
    mismatches.length > 0 &&
    mismatches.every((m) => m.looks === "missing")
  );
};

/** What the server does with the balance of a file whose mismatch asks nothing. */
export type BalanceAuto = "update" | "keep" | "keep-newer";

/** A balance of an account of the space, as far as a file's closing balance may replace it. */
export interface AccountBalanceState {
  /** The date of its latest operation or balance; null — none. */
  readonly latest: string | null;
  /** The date of its latest balance alone; null — none, absent — not told (then `latest` stands for it). */
  readonly balanceOn?: string | null;
  /** A statement cannot change it (a manual account's permanent adjustment). */
  readonly locked: boolean;
  /** A file that ends before the account was opened changes nothing. */
  readonly openedOn?: string;
}

/** Keyed `accountId:currency`; an account with no entry (one this batch makes) takes the file's balance. */
export type AccountBalanceStates = ReadonlyMap<string, AccountBalanceState>;

/** The states {@link readiness} needs for the files that ask nothing about their balance (read by the accounts module). */
export async function balanceStates(
  files: readonly Pick<FilePlan, "balanceTarget">[],
  read: ((accountId: string, currency: string) => Promise<AccountBalanceState | null>) | undefined,
): Promise<AccountBalanceStates> {
  const states = new Map<string, AccountBalanceState>();
  for (const { balanceTarget: target } of files) {
    const state = target && (await read?.(target.accountId, target.currency));
    if (target && state) states.set(`${target.accountId}:${target.currency}`, state);
  }
  return states;
}

/** Flags with a decision of their own: the account (FR 4) and the balance choice (FR 2). */
const OWN_DECISION: ReadonlySet<BatchFlagCode> = new Set(["foreign-account", "checksum-mismatch"]);

/**
 * A decision checked against the batch's files; returns it as stored or throws DecisionRefused. A reading must be one
 * of the clarification's readings and fit the currency (AC7: EUR and three decimals — refused).
 */
export function checkDecision(
  d: DecisionInput,
  files: ReadonlyMap<string, FileReview>,
  index: number,
  tails?: ReadonlyMap<string, AccountIbanTails>,
  ownBound: ReadonlySet<string> = new Set(),
  /** The accounts («file:key») the person said are in several currencies. */
  several: ReadonlySet<string> = new Set(),
  eventRows?: EventRows,
): StoredDecision {
  const file = d.fileId === null ? null : files.get(d.fileId);
  if (d.fileId !== null && !file) throw new DecisionRefused("UNKNOWN_FILE", index);
  const refuse = (issue: DecisionIssue = "NOT_IN_CHECKS"): never => {
    throw new DecisionRefused(issue, index);
  };
  const all = file ? [file] : [...files.values()];
  switch (d.kind) {
    case "row": {
      const rows = new Set(file!.checks.signs.rows.map((r) => r.row));
      for (const c of file!.checks.clarifications) if (c.kind === "amount") rows.add(c.row);
      // IMP-01 FR 11: leaving a row out (and back) is for any row of the file, also one with no amount (not in the checks).
      const any = d.action === "exclude" || d.action === "include";
      // IMP-05@main-flows FR 12 (#2485): consent to write a row a column may fill, though the checks do not list it.
      const events = eventRows?.get(d.fileId);
      const facts = events && "get" in events ? events.get(d.row) : undefined;
      const consent = d.action === "import-anyway" && (facts?.fillers?.length ?? 0) > 0;
      return rows.has(d.row) || (any && events?.has(d.row)) || consent ? d : refuse();
    }
    case "fill-amount": {
      const { kind, fileId, column, currency } = d;
      if (column === null) return { kind, fileId, column: null, currency: null };
      const rows = eventRows?.get(fileId);
      const offered = !rows || !("get" in rows) ? [] : offeredBy(rows, column);
      const printed = offered[0]?.[1].header;
      if (printed === undefined || (d.header !== undefined && !isKeptHeader(d.header, printed)))
        return refuse();
      const header = keptHeader(printed);
      if (
        currency === null ||
        !isCurrencyCode(currency) ||
        offered.some(([, f]) => f.date !== null && !isCurrencyAcceptedOn(currency, f.date))
      )
        return refuse("FIELD_CURRENCY_INVALID");
      // «Знак картки»: the file's printed signs are not trusted, so a filled one is not either (and flips with them).
      const card = file!.checks.flags.some((flag) => flag.code === "card-sign");
      const unsure = offered.flatMap(([row, f]) =>
        (f.unsure || card) && (f.printed?.includes(currency) ?? true) ? [row] : [],
      );
      return { kind, fileId, column, currency, header, unsure };
    }
    case "row-fields": {
      const rows = eventRows?.get(d.fileId);
      if (!rows?.has(d.row)) return refuse();
      if (d.fields === null) return d;
      const fields = checkedFields(d.fields, "get" in rows ? rows.get(d.row) : undefined);
      if (fields === "precision") return refuse("READING_TOO_PRECISE");
      if (fields === "currency") return refuse("FIELD_CURRENCY_INVALID");
      return fields === "invalid" ? refuse("FIELD_INVALID") : { ...d, fields };
    }
    case "reading": {
      if (!readingFits(d.value, currencyOf(file!))) return refuse("READING_TOO_PRECISE");
      const question = file!.checks.clarifications.find((c) => c.kind === "amount" && c.row === d.row);
      const reading =
        question?.kind === "amount" ? question.readings.find((r) => r.value === d.value) : undefined;
      return reading ? { ...d, decimal: reading.decimal } : refuse();
    }
    case "date-order":
      return file!.checks.clarifications.some((c) => c.kind === "date-order") ? d : refuse();
    case "group":
      // «Перевернути знак» is for the rows whose sign is not confirmed (FR 6), never for a reading.
      return d.action === "flip-sign" && d.group !== "review" ? refuse() : d;
    case "flag":
      return !OWN_DECISION.has(d.code) && all.some((f) => f.checks.flags.some((x) => x.code === d.code))
        ? d
        : refuse();
    case "account":
      return file!.checks.account.status === "mismatch" ? d : refuse();
    case "balance":
      // A choice the file cannot take is refused, never silently acted as the other one.
      if (!balanceChoicesOf(file!).includes(d.choice)) return refuse();
      // An account of a file with several can have the mismatch of its own.
      return file!.checks.flags.some((x) => x.code === "checksum-mismatch") ||
        (file!.checks as FileChecks).accountBalances?.some((b) => b.status === "mismatch")
        ? { kind: d.kind, fileId: d.fileId, choice: d.choice }
        : refuse();
    case "file-account": {
      const found = file!.checks.accounts;
      const listed = found?.accounts.find((a) => a.key === d.account);
      // The key of the file's own account only for a file that has no list (and none bound to an account yet).
      // G14 part 2: also the file bound to an account whose currency does not fit it — «+ додати ще валюту» is decided on it.
      const own =
        d.account === OWN_ACCOUNT &&
        !found &&
        (file!.accountId === null ||
          file!.checks.account.status === "mismatch" ||
          // IMP-05 FR 10: the account came from the file's own decision — that decision is replaced like any.
          ownBound.has(d.fileId));
      if (!listed && !own) return refuse();
      if (d.byDefault && (!own || d.action !== "create" || d.intoFile !== undefined)) return refuse();
      if (d.intoFile !== undefined) {
        // FR 21: two files with one account each; this one bound to none. Chains are refused by `decide`.
        if (!own || d.action !== "merge" || d.into !== undefined || file!.accountId !== null) return refuse();
        const target = files.get(d.intoFile.toLowerCase());
        if (!target) throw new DecisionRefused("UNKNOWN_FILE", index);
        if (target === file || target.checks.accounts) return refuse();
        // A target bound to a space account makes none («create» on it is never applied); bound by its own decision, it may.
        if (target.accountId !== null && !ownBound.has(target.batchFileId)) return refuse();
        const intoFile = target.batchFileId;
        return { kind: d.kind, fileId: d.fileId, account: d.account, action: d.action, intoFile };
      }
      // FR 7: only a column of the wide format can be renamed; the name is text as the person wrote it, cut and tidied.
      const name =
        (found?.source === "wide" || d.action === "create") && d.name !== undefined ? tidyName(d.name) : "";
      const named = name === "" ? {} : { name };
      // G3 part 2: the balances belong to an account the batch writes to (made, or the space's own), no other.
      const given =
        d.action === "create" || d.action === "existing" ? checkedBalances(d.balances, refuse) : [];
      const balances = given.length === 0 ? {} : { balances: given };
      // G14 part 2: only «Це мій наявний» takes currencies to add.
      if (d.action !== "existing" && d.addCurrencies !== undefined && d.addCurrencies.length > 0)
        return refuse("ADD_CURRENCY_INVALID");
      // IMP-08@main-flows FR 7, AC49: a bound file's rows go to its account whatever is decided here (`accountParts`), so
      // «Створити рахунок» is never stored for it — it would lift the refusal of a currency that is not the account's.
      if (d.action === "create" && !found && file!.accountId !== null && !ownBound.has(d.fileId))
        return refuse();
      if (d.action === "create") {
        // IMP-08@main-flows FR 8 (G3): the name and the currency the account is made under are fixed here, from the
        // person's or the file's, so the apply needs nothing else.
        const made = name || listed?.name || "";
        if (made === "") return refuse("ACCOUNT_NAME_REQUIRED");
        // FR 7: an account in several currencies names none; the apply takes the wallets from its rows.
        const currency =
          d.currency ??
          listed?.currency ??
          file!.checks.currency ??
          (several.has(`${d.fileId}:${d.account}`) ? (fileCurrencies(file!)[0] ?? null) : null);
        if (currency === null) return refuse("ACCOUNT_CURRENCY_REQUIRED");
        return {
          kind: d.kind,
          fileId: d.fileId,
          account: d.account,
          action: "create",
          name: made,
          currency,
          ...balances,
          ...(d.byDefault ? { byDefault: true as const } : {}),
        };
      }
      if (d.action === "existing") {
        if (!d.accountId) return refuse();
        // A file already bound to an account keeps it: only «+ додати ще валюту» is decided on it.
        if (
          !found &&
          file!.accountId !== null &&
          !ownBound.has(d.fileId) &&
          d.accountId.toLowerCase() !== file!.accountId.toLowerCase()
        )
          return refuse("UNKNOWN_ACCOUNT");
        // IMP-15@main-flows FR 4: the IBAN of the file's account against the chosen account's own, else its setting's.
        if (listed && found && ibanVerdict(listed.name, tails?.get(d.accountId.toLowerCase())) === "mismatch")
          return refuse("ACCOUNT_IBAN_MISMATCH");
        const added = checkedAddCurrencies(d.addCurrencies, file!, refuse);
        return {
          kind: d.kind,
          fileId: d.fileId,
          account: d.account,
          action: d.action,
          accountId: d.accountId.toLowerCase(),
          ...named,
          ...balances,
          ...(added.length > 0 ? { addCurrencies: added } : {}),
        };
      }
      if (d.action === "merge")
        return listed &&
          d.into !== undefined &&
          d.into !== d.account &&
          found!.accounts.some((a) => a.key === d.into)
          ? { kind: d.kind, fileId: d.fileId, account: d.account, action: d.action, into: d.into, ...named }
          : refuse();
      return { kind: d.kind, fileId: d.fileId, account: d.account, action: "skip" };
    }
    case "account-currency": {
      const found = file!.checks.accounts;
      const listed = found ? found.accounts.some((a) => a.key === d.account) : d.account === OWN_ACCOUNT;
      if (!listed) return refuse();
      if (d.multiCurrency) return { ...d, currency: null };
      return d.currency !== null && isCurrencyCode(d.currency) ? d : refuse("ACCOUNT_CURRENCY_REQUIRED");
    }
    case "file-accounts-confirm":
      return file!.checks.accounts?.source === "wide" ? d : refuse();
    case "rows-reviewed": {
      // ENG-07@engine FR 14: of a file that asks for it, once nothing that changes what is read is still open.
      const engine = file!.checks.engine;
      return engine?.review && engine.open.length === 0 ? { kind: d.kind, fileId: d.fileId } : refuse();
    }
    case "file-categories":
      return { kind: d.kind, fileId: d.fileId, mode: d.mode };
    case "file-category": {
      const value = cutLabel(d.value);
      if (value === "") return refuse("CATEGORY_INVALID");
      if (d.action === "skip") return { kind: d.kind, fileId: d.fileId, value, action: "skip" };
      // G15 part 1: «зіставити з наявною» — one category of the space (the route checks it is the space's).
      if (d.action === "map") {
        if (
          d.categoryId === undefined ||
          d.groupId !== undefined ||
          d.newGroup !== undefined ||
          d.name !== undefined
        )
          return refuse("CATEGORY_INVALID");
        return {
          kind: d.kind,
          fileId: d.fileId,
          value,
          action: "map",
          categoryId: d.categoryId.toLowerCase(),
        };
      }
      if (d.categoryId !== undefined) return refuse("CATEGORY_INVALID");
      // IMP-08@main-flows FR 9: exactly one group — the space's own, or a new one the batch makes.
      if ((d.groupId === undefined) === (d.newGroup === undefined)) return refuse("CATEGORY_INVALID");
      const name = d.name === undefined ? value : tidyName(d.name);
      const groupName = d.newGroup === undefined ? "" : tidyName(d.newGroup.name);
      if (
        name === "" ||
        name.length > CATEGORY_NAME_MAX ||
        (d.newGroup && (groupName === "" || groupName.length > CATEGORY_NAME_MAX))
      )
        return refuse("CATEGORY_INVALID");
      return {
        kind: d.kind,
        fileId: d.fileId,
        value,
        action: "create",
        name,
        ...(d.groupId === undefined
          ? { newGroup: { name: groupName, type: d.newGroup!.type } }
          : { groupId: d.groupId.toLowerCase() }),
      };
    }
  }
}

/** The name of a renamed account: spaces collapsed, cut to the length the step shows (file-parsers' `nameChars`). */
const NAME_CHARS = 80;
const tidyName = (name: string): string =>
  name.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, NAME_CHARS);

// ——— Readiness (FR 11) ———

export const READINESS_CODES = [
  "confirm-account",
  "file-accounts",
  "clarifications",
  "review-rows",
  "flags",
  "engine-fields",
] as const;
export type ReadinessCode = (typeof READINESS_CODES)[number];

/** FR 11: the explanation of each refusal. */
export const READINESS_MESSAGES: Readonly<Record<ReadinessCode, { uk: string; en: string }>> = {
  "confirm-account": { uk: "Підтвердіть рахунок", en: "Confirm the account" },
  "file-accounts": { uk: "Визначте рахунки файлу", en: "Decide the file's accounts" },
  clarifications: { uk: "Потрібні уточнення", en: "Clarifications needed" },
  "review-rows": { uk: "Потрібен перегляд рядків", en: "Rows need review" },
  flags: { uk: "Розбіжність підсумків", en: "Totals do not match" },
  "engine-fields": { uk: "Підтвердьте, як читати файл", en: "Confirm how to read the file" },
};

/** How many row numbers a refusal lists per file; `count` has them all. */
export const LISTED_ROWS = 100;

export interface RowsLeft {
  readonly fileId: string;
  readonly rows: readonly number[];
  readonly count: number;
}

export type Refusal =
  | {
      readonly code: "confirm-account";
      readonly files: readonly {
        readonly fileId: string;
        /** The file has no account yet: one is chosen for it first (no decision confirms it). */
        readonly missing: boolean;
        /** Masked to the last 4 characters (IBAN, card); a currency by its code. */
        readonly reasons: readonly MismatchReason[];
        readonly suggestedAccountId: string | null;
      }[];
    }
  | {
      /** IMP-15 FR 3, FR 7: accounts of a file with several that have no decision yet (the wide format's: always). */
      readonly code: "file-accounts";
      readonly files: readonly {
        readonly fileId: string;
        readonly accounts: readonly string[];
        readonly wide: boolean;
        readonly flags: readonly (BatchFlag & { readonly choices?: readonly BalanceChoice[] })[];
      }[];
    }
  | {
      readonly code: "clarifications";
      readonly files: readonly (RowsLeft & { readonly dateOrder: boolean })[];
    }
  /** ENG-07@engine FR 14: files whose rows the person has to confirm having looked at, each with why. */
  | { readonly code: "review-rows"; readonly files: readonly (RowsLeft & { readonly reason?: string })[] }
  /** ENG-08@engine FR 8: files with an open field that changes what is read. */
  | {
      readonly code: "engine-fields";
      readonly files: readonly {
        readonly fileId: string;
        readonly fields: NonNullable<FileReview["checks"]["engine"]>["open"];
        readonly flags: readonly (BatchFlag & { readonly choices?: readonly BalanceChoice[] })[];
      }[];
    }
  | {
      readonly code: "flags";
      readonly files: readonly {
        readonly fileId: string;
        /** `checksum-mismatch` is confirmed by a balance choice (FR 2, AC1): `choices` names both. */
        readonly flags: readonly (BatchFlag & {
          readonly choices?: readonly BalanceChoice[];
          /** IMP-15 FR 4: the accounts of a file with several whose own reconciliation does not agree, each with its reason. */
          readonly accounts?: readonly AccountMismatch[];
        })[];
      }[];
    };

/** IMP-15@main-flows FR 4: one account of a multi-account file whose balances do not add up — the batch waits for it. */
export interface AccountMismatch {
  readonly key: string;
  readonly name: string;
  /** Printed balance less the expected one at the first broken link. */
  readonly difference: string;
  /** The file's row where the chain first breaks, from 1. */
  readonly row: number;
  readonly breaks: number;
}

/** The accounts of a file with several that go into the batch (not skipped) and whose own balances do not agree. */
function accountMismatches(
  checks: FileChecks,
  plan: readonly { key: string; accountId: string | null }[],
): AccountMismatch[] {
  const going = new Set(plan.filter((p) => p.accountId !== null).map((p) => p.key));
  return (checks.accountBalances ?? []).flatMap((b) => {
    const named = checks.accounts?.accounts.find((a) => a.key === b.key);
    return b.status === "mismatch" && going.has(b.key) && named
      ? [{ key: b.key, name: named.name, difference: b.difference ?? "0", row: b.row ?? 0, breaks: b.breaks }]
      : [];
  });
}

export const SYSTEM_ANSWER_KINDS = ["reading", "date-order", "sign", "flag"] as const;
export type SystemAnswerKind = (typeof SYSTEM_ANSWER_KINDS)[number];

/** What the apply does with one file once the batch is ready (the apply step's input). */
export interface FilePlan {
  readonly fileId: string;
  /** FR 2: null — the statement's figures agree, no choice was needed. */
  readonly balance: BalanceChoice | null;
  /** IMP-17 FR 2: of a file whose balance differs, the choices it takes. */
  readonly balanceChoices?: readonly BalanceChoice[];
  /** IMP-17@engine: the server took `balance` itself, nothing was asked. */
  readonly balanceAuto?: BalanceAuto;
  /** The account and currency `balanceAuto` speaks of; absent — not one account. */
  readonly balanceTarget?: { readonly accountId: string; readonly currency: string };
  readonly excluded: readonly number[];
  readonly flipped: readonly number[];
  /** «Імпортувати все одно» (FR 10): rows imported although a later rule would hold them back. */
  readonly forced: readonly number[];
  readonly readings: readonly { readonly row: number; readonly value: string }[];
  readonly dateOrder: "dmy" | "mdy" | null;
  /**
   * IMP-05@main-flows FR 6: what the system answered because no person did — the questions with a chosen variant that
   * do not block the apply (amount readings, the order of day and month, unconfirmed signs, other flags), counted by
   * kind. The apply records them in the batch's history.
   */
  readonly system?: Readonly<Record<SystemAnswerKind, number>>;
  /** The flags with no answer (not blocking): the review shows each with its chosen variant and the way to answer. */
  readonly openFlags?: readonly string[];
  /**
   * IMP-17@main-flows (owner decision 2026-12-18, #1629, «6. в»): the accounts of a file with several whose balance
   * differs, for a warning only — no choice step, nothing blocks. A skipped account has none.
   */
  readonly balanceWarnings?: readonly AccountMismatch[];
  /**
   * IMP-15 FR 3: for a file with several accounts, where each goes (`accountId` null — skipped); absent — one account,
   * the file's own.
   */
  readonly accounts?: readonly { readonly key: string; readonly accountId: string | null }[];
  /**
   * IMP-08@main-flows FR 8 (G3): the account of a file that had none bound, as the person decided — the space's own
   * («Це мій наявний») or the one the apply makes («Створити рахунок», its derived id); absent — the file's bound one.
   */
  readonly ownAccountId?: string;
  /**
   * IMP-15 FR 4 (set by the apply for each part of such a file, never by `readiness`): the keys of the accounts the
   * file's other parts take, and whether this part is the one that counts the rows no part takes — so the parts'
   * `excluded` add up to each row once.
   */
  readonly elsewhere?: readonly string[];
  readonly leader?: boolean;
}

export interface Readiness {
  readonly ready: boolean;
  readonly refusals: readonly Refusal[];
  readonly files: readonly FilePlan[];
}

export type Disposition = RowAction | GroupAction | null;

/** A file's decisions as the readiness and the review's rows read them (one rule for both). */
export interface FileDispositions {
  /** The file's own group decision, else the batch's. */
  readonly group: (g: Group) => GroupAction | null;
  /** A row's own decision, else its groups' («виключити» over «перевернути знак» over «прийняти»). */
  readonly disposition: (row: number) => Disposition;
  /** The row counts with the opposite sign: its disposition, or the group's flip on a row taken by «імпортувати все одно». */
  readonly flips: (row: number) => boolean;
  /**
   * What answers one question of a row (#2392; `review` — the sign, `clarify` — the amount): the row's own decision,
   * else «виключити» of any of its groups, else the decision of that question's group. «Повернути» answers nothing: only
   * the question's group does, without its «виключити».
   */
  readonly answer: (row: number, question: Group) => Disposition;
  /** The row's own decision; null — none (its groups may still decide it). */
  readonly own: (row: number) => RowAction | null;
  /** The rows with an amount question (FR 7). */
  readonly amountRows: ReadonlySet<number>;
}

/** FR 7, FR 8: an amount question with no reading is closed by taking the row as read or leaving it out. */
export const closesQuestion = (d: Disposition): boolean =>
  d === "accept" || d === "exclude" || d === "import-anyway";

/** The slots of the decisions, as `readiness` and `dispositionsOf` read them. */
const slotsOf = (decisions: readonly Decided[]): ReadonlyMap<string, StoredDecision> =>
  new Map(decisions.map((d) => [d.slot, d.decision]));

/** One file's dispositions under the batch's decisions (IMP-08@PoC FR 6, AC6: the review shows what readiness reads). */
export const dispositionsOf = (f: FileReview, decisions: readonly Decided[]): FileDispositions =>
  dispositionsAt(
    withFilledSigns(f, decisions),
    slotsOf(decisions),
    filledAfterGroup(f.batchFileId, decisions),
  );

function dispositionsAt(
  f: FileReview,
  at: ReadonlyMap<string, StoredDecision>,
  /** The rows the decision on the group «review» does not answer (`filledAfterGroup`). */
  later: ReadonlySet<number>,
): FileDispositions {
  const id = f.batchFileId;
  const { checks } = f;
  const group = (g: Group): GroupAction | null => {
    const own = at.get(`group:${id}:${g}`) ?? at.get(`group:batch:${g}`);
    return own?.kind === "group" ? own.action : null;
  };
  const rowOwn = (row: number): RowAction | null => {
    const d = at.get(`row:${id}:${row}`);
    return d?.kind === "row" ? d.action : null;
  };
  const unconfirmed = new Set(checks.signs.unconfirmed);
  // FR 6: «знак картки» answered by flipping the sign for the file (its flag not confirmed) flips every row of the
  // file, also the ones the balance chain holds as printed — the chain of a card confirms no sign (#654, #655: the
  // flag was closed and nothing flipped, so purchases were written as income).
  const cardFlip =
    checks.flags.some((flag) => flag.code === "card-sign") &&
    at.get(`flag:${id}:card-sign`)?.kind !== "flag" &&
    at.get("flag:batch:card-sign")?.kind !== "flag";
  const amountRows = new Set(checks.clarifications.flatMap((c) => (c.kind === "amount" ? [c.row] : [])));
  const groupsOf = (row: number): GroupAction[] =>
    [
      ...((unconfirmed.has(row) && !later.has(row)) || cardFlip ? [group("review")] : []),
      ...(amountRows.has(row) ? [group("clarify")] : []),
    ].filter((g): g is GroupAction => g !== null);
  const disposition = (row: number): Disposition => {
    const own = rowOwn(row);
    if (own && own !== "include") return own;
    const groups = groupsOf(row);
    // «Повернути» takes back the exclusion only: a sign flipped for the group stays flipped on the row.
    if (own === "include") return groups.includes("flip-sign") ? "flip-sign" : own;
    return groups.includes("exclude")
      ? "exclude"
      : groups.includes("flip-sign")
        ? "flip-sign"
        : (groups[0] ?? null);
  };
  const answer = (row: number, question: Group): Disposition => {
    const own = rowOwn(row);
    if (own && own !== "include") return own;
    const decided = question === "review" && later.has(row) ? null : group(question);
    // «Повернути» answers no question: the group's «виключити» is taken back, its other decision stands.
    if (own === "include") return decided === "exclude" ? null : decided;
    return groupsOf(row).includes("exclude") ? "exclude" : decided;
  };
  // IMP-05@main-flows FR 12 (#2545): «імпортувати все одно» says whether the row is written, not which way it counts:
  // the sign flipped for the group stays flipped.
  const flips = (row: number) =>
    disposition(row) === "flip-sign" ||
    (rowOwn(row) === "import-anyway" && groupsOf(row).includes("flip-sign"));
  return { group, disposition, flips, answer, own: rowOwn, amountRows };
}

/**
 * IMP-15 FR 3, FR 7: where each account of a file with several goes. `open` — the keys with no usable decision: the
 * wide format's columns until the person confirms the accounts, a «додати до іншого» whose target is not an «наявний».
 */
function fileAccountPlan(
  batchId: string,
  fileId: string,
  found: NonNullable<StatementChecks["accounts"]>,
  at: ReadonlyMap<string, StoredDecision>,
): { plan: { key: string; accountId: string | null }[]; open: string[] } {
  // FR 7: until the person confirms the accounts of a wide file, no decision on its columns counts.
  const confirmed =
    found.source !== "wide" || at.get(`file-accounts-confirm:${fileId}`)?.kind === "file-accounts-confirm";
  const decisionOf = (key: string) => {
    const d = at.get(`file-account:${fileId}:${key}`);
    return confirmed && d?.kind === "file-account" ? d : null;
  };
  const plan: { key: string; accountId: string | null }[] = [];
  const open: string[] = [];
  // Where one decision goes: «наявний» — its account, «створити» — the account the apply makes (its derived id),
  // «пропустити» — nowhere; undefined — not a place yet.
  const placeOf = (key: string, d: ReturnType<typeof decisionOf>): string | null | undefined => {
    if (d?.action === "existing" && d.accountId) return d.accountId;
    if (d?.action === "create") return createdAccountId(batchId, fileId, key, found, d.name);
    if (d?.action === "skip") return null;
    return undefined;
  };
  for (const { key } of found.accounts) {
    const d = decisionOf(key);
    const into = d?.action === "merge" && d.into !== undefined ? d.into : null;
    const place = into === null ? placeOf(key, d) : placeOf(into, decisionOf(into));
    if (place === undefined) open.push(key);
    else plan.push({ key, accountId: place });
  }
  return { plan, open };
}

/**
 * IMP-02@main-flows FR 3, AC3 (G14 part 2): the account of a bound file does not fit only by its currency, and the person
 * decided «Це мій наявний» with «+ додати ще валюту» for every currency of the file the account lacks — the
 * `foreign-account` flag then asks nothing more. Any other reason (the number, the bank) still needs «Так, це правильний
 * рахунок». Currency codes only; no amount is read.
 */
function foreignCurrenciesAdded(f: FileReview, at: ReadonlyMap<string, StoredDecision>): boolean {
  const reasons = f.checks.account.reasons;
  if (reasons.length === 0 || reasons.some((r) => r.kind !== "currency")) return false;
  const d = at.get(`file-account:${f.batchFileId}:${OWN_ACCOUNT}`);
  if (d?.kind !== "file-account" || d.action !== "existing" || d.accountId !== f.accountId) return false;
  const added = new Set(d.addCurrencies ?? []);
  const foreign = reasons.flatMap((r) => r.file.split(", "));
  return foreign.length > 0 && foreign.every((c) => added.has(c));
}

/**
 * IMP-08@main-flows FR 13, IMP-15@main-flows FR 3: «Пропустити» on the only account of a file (no list of accounts) —
 * the whole file is left out, whether it has an account bound or not. It asks nothing and none of its rows are written.
 * Of a new reading, the same when the person skipped every account of it (`engine.skipped`).
 */
export function ownSkipped(f: FileReview, at: ReadonlyMap<string, StoredDecision>): boolean {
  const d = at.get(`file-account:${f.batchFileId}:${OWN_ACCOUNT}`);
  return (
    f.checks.engine?.skipped === true ||
    (!f.checks.accounts && d?.kind === "file-account" && d.action === "skip")
  );
}

/** The plan of a skipped file: its one account goes nowhere, so no part of it is applied. */
const skippedPlan = (fileId: string): FilePlan => ({
  fileId,
  balance: null,
  excluded: [],
  flipped: [],
  forced: [],
  readings: [],
  dateOrder: null,
  system: { reading: 0, "date-order": 0, sign: 0, flag: 0 },
  openFlags: [],
  accounts: [{ key: OWN_ACCOUNT, accountId: null }],
});

/** The account a file with none bound goes to by the person's decision on its `own` account; null — no decision yet (or «Пропустити»: {@link ownSkipped}). */
export function ownAccountOf(f: FileReview, at: ReadonlyMap<string, StoredDecision>): string | null {
  const d = at.get(`file-account:${f.batchFileId}:${OWN_ACCOUNT}`);
  if (d?.kind !== "file-account") return null;
  if (d.action === "existing") return d.accountId ?? null;
  if (d.action === "create") return createdAccountId(f.batchId, f.batchFileId, OWN_ACCOUNT, undefined);
  // IMP-08@main-flows FR 21: the account made for the target file. Anything else decided there (or nothing, or a new
  // reading dropped it) leaves this file undecided — never written elsewhere, never dropped.
  if (d.intoFile === undefined) return null;
  const target = at.get(`file-account:${d.intoFile}:${OWN_ACCOUNT}`);
  return target?.kind === "file-account" && target.action === "create"
    ? createdAccountId(f.batchId, d.intoFile, OWN_ACCOUNT, undefined)
    : null;
}

/**
 * FR 11, AC3, AC8, AC9; IMP-05@main-flows FR 5, FR 6 (the blocking-flags policy): the batch may be applied only when
 * every file's account is confirmed (FR 4) and a control-sum mismatch has its balance choice (FR 2). Nothing else
 * blocks: an unanswered clarification, an unconfirmed sign, the order of day and month and the other flags are
 * questions with the system's chosen variant; the plan counts them in `system` (what the system answered).
 * With no mismatch it is ready with no decision at all (AC9).
 *
 * IMP-08@main-flows FR 21: `unanswered` — files whose saved default no longer stands (`overtakenDefaults`), given where
 * the answer lets an apply start: each is asked for its account, as the step asks. The plans do not depend on it.
 */
export function readiness(
  files: readonly FileReview[],
  decisions: readonly Decided[],
  unanswered: ReadonlySet<string> = new Set(),
  states: AccountBalanceStates = new Map(),
  // `balanceCurrency` of account-currency.ts, handed in by the caller: that module reads this one.
  currencyIn: (f: FileReview, decisions: readonly Decided[]) => string | null = (f) =>
    f.checks.bounds.currency ?? currencyOf(f),
): Readiness {
  const at = slotsOf(decisions);
  const accounts: Extract<Refusal, { code: "confirm-account" }>["files"][number][] = [];
  const flagsLeft: Extract<Refusal, { code: "flags" }>["files"][number][] = [];
  const undecided: Extract<Refusal, { code: "file-accounts" }>["files"][number][] = [];
  const plans: FilePlan[] = [];
  const unconfirmed: Extract<Refusal, { code: "engine-fields" }>["files"][number][] = [];
  const unlooked: Extract<Refusal, { code: "review-rows" }>["files"][number][] = [];

  // The account each file of one account goes to, with the end of its period: an older file sets no balance.
  const goes = files.flatMap((file) => {
    const accountId = file.accountId ?? ownAccountOf(file, at);
    const end = file.checks.bounds?.end;
    return accountId === null || !end || file.checks.accounts || ownSkipped(file, at)
      ? []
      : [{ fileId: file.batchFileId, accountId, end }];
  });

  for (const file of files) {
    const f = withFilledSigns(file, decisions);
    const id = f.batchFileId;
    const { checks } = f;
    // Before anything is asked of the file: a skipped one holds nothing up, also when it is bound to an account.
    if (ownSkipped(f, at)) {
      plans.push(skippedPlan(id));
      continue;
    }
    const { group, disposition, flips, answer, amountRows } = dispositionsAt(
      f,
      at,
      filledAfterGroup(id, decisions),
    );

    // IMP-15 FR 3: a file with several accounts needs a decision for each; its own account is not asked for.
    const several = checks.accounts ? fileAccountPlan(f.batchId, id, checks.accounts, at) : null;

    // FR 4, AC3; a file with no account yet is never applied: the account is chosen first (`missing`).
    // IMP-08@main-flows FR 8 (G3): a file with no account of its own yet goes where the person decided («Це мій
    // наявний» or «Створити рахунок»).
    const own = several || f.accountId !== null ? null : ownAccountOf(f, at);
    // IMP-08@main-flows FR 21: a default saved for this file alone answers nothing once it is proven one of several.
    if (!unanswered.has(id) && (several || own !== null)) {
      // Decided above.
    } else if (f.accountId === null)
      accounts.push({ fileId: id, missing: true, reasons: [], suggestedAccountId: f.suggestedAccountId });
    else if (
      checks.account.status === "mismatch" &&
      at.get(`account:${id}`)?.kind !== "account" &&
      !foreignCurrenciesAdded(f, at)
    )
      accounts.push({
        fileId: id,
        missing: false,
        reasons: checks.account.reasons,
        suggestedAccountId: f.suggestedAccountId,
      });

    // IMP-05@main-flows FR 8: a typed amount answers the row's reading and sign.
    const typed = typedRows(id, decisions);
    const amountTyped = (row: number) => typed.get(row)?.amount !== undefined;

    // FR 7, FR 8, AC6, AC8: a row's own reading, else the file's («застосувати до файлу»), else the row is accepted as
    // read or excluded (its own decision or the group's).
    const fileReading = at.get(`reading:${id}:file`);
    const readings: { row: number; value: string }[] = [];
    const unread: number[] = [];
    for (const c of checks.clarifications) {
      if (c.kind !== "amount") continue;
      const own = at.get(`reading:${id}:${c.row}`);
      const decimal =
        own?.kind === "reading" ? own.decimal : fileReading?.kind === "reading" ? fileReading.decimal : null;
      // AC7: a file-wide answer never brings in a reading the currency refuses; such a row stays a question.
      const reading =
        decimal === null
          ? undefined
          : c.readings.find((r) => r.decimal === decimal && readingFits(r.value, currencyOf(f)));
      if (reading) readings.push({ row: c.row, value: reading.value });
      else {
        if (!closesQuestion(answer(c.row, "clarify")) && !amountTyped(c.row)) unread.push(c.row);
      }
    }
    const order = at.get(`date-order:${id}`);
    const dateOrder = order?.kind === "date-order" ? order.order : null;
    // FR 8: the order of day and month needs its own answer; a group decision never closes it (it would leave the
    // engine's assumed order in the plan).
    const dateOpen = checks.clarifications.some((c) => c.kind === "date-order") && dateOrder === null;
    // IMP-05@main-flows FR 6: not blocking; the engine's reading and order stand, and the history says so.

    // FR 5, AC4: every row of «потребує перегляду» has a decision.
    const unreviewed = checks.signs.unconfirmed.filter(
      (row) => answer(row, "review") === null && !amountTyped(row),
    );

    // FR 2, FR 6, FR 9: every flag but the account's is confirmed; a control-sum mismatch by its balance choice.
    const balanceDecision = at.get(`balance:${id}`);
    const chosen = balanceDecision?.kind === "balance" ? balanceDecision.choice : null;
    const choices = balanceChoicesOf(f);
    let balance = chosen;
    let auto: BalanceAuto | null = null;
    let target: FilePlan["balanceTarget"];
    if (missingOnly(f)) {
      const accountId = several ? null : (f.accountId ?? own);
      const currency = currencyIn(f, decisions);
      const { end } = checks.bounds;
      if (accountId !== null && currency !== null) target = { accountId, currency };
      const state = target && states.get(`${target.accountId}:${target.currency}`);
      const newer =
        !!end &&
        (goes.some((o) => o.fileId !== id && o.accountId === accountId && o.end > end) ||
          (state?.latest ?? "") > end);
      // An account this batch makes is dated today: a retried apply finds it, and it takes the file all the same.
      const decided = f.accountId === null ? at.get(`file-account:${id}:${OWN_ACCOUNT}`) : undefined;
      const making = decided?.kind === "file-account" && decided.action === "create";
      // IMP-08@main-flows FR 8: an account the batch makes takes no closing balance by itself where a file of it has «в
      // обробці» rows: they are written to the account too, and a balance that does not add up is not shown to hold them.
      const unheld =
        own !== null &&
        decided?.kind === "file-account" &&
        decided.action !== "existing" &&
        files.some(
          (o) =>
            o.checks.bounds?.pendingRows !== undefined &&
            !ownSkipped(o, at) &&
            (o.accountId ?? ownAccountOf(o, at)) === own,
        );
      const settable =
        !several &&
        !unheld &&
        !!end &&
        currency !== null &&
        choices.includes("update") &&
        !state?.locked &&
        (making || !((state?.openedOn ?? "") > end));
      // An older statement never overwrites a newer balance, whoever chose.
      balance = newer || !settable ? "keep" : (chosen ?? "update");
      auto = balance === "update" ? "update" : newer ? "keep-newer" : "keep";
    }
    const open = checks.flags.filter((flag) => {
      if (flag.code === "foreign-account") return false;
      if (flag.code === "checksum-mismatch") return balance === null;
      const confirmed =
        at.get(`flag:${id}:${flag.code}`)?.kind === "flag" ||
        at.get(`flag:batch:${flag.code}`)?.kind === "flag";
      // FR 6: «знак картки» is confirmed, or the sign is flipped for the file.
      return !(confirmed || (flag.code === "card-sign" && group("review") === "flip-sign"));
    });
    const openFlags = open.map((flag) => (flag.code === "checksum-mismatch" ? { ...flag, choices } : flag));

    // ENG-07@engine FR 14, ENG-08@engine FR 8: the fields first; the look at the rows is asked of a settled reading.
    const { engine } = checks;
    if (engine && engine.open.length > 0)
      unconfirmed.push({ fileId: id, fields: engine.open, flags: openFlags });
    else if (engine?.review && at.get(`rows-reviewed:${id}`)?.kind !== "rows-reviewed") {
      const { rows, reason } = engine.review;
      unlooked.push({ fileId: id, rows: rows.slice(0, LISTED_ROWS), count: rows.length, reason });
    }
    // FR 5: of the flags only the control-sum mismatch blocks (the foreign account is the «confirm-account» refusal).
    const blocking: (typeof openFlags)[number][] = openFlags.filter(
      (flag) => flag.code === "checksum-mismatch",
    );
    // IMP-15 FR 4, IMP-17@main-flows FR 4: an account whose balance differs is a warning naming the account; skipping it clears it.
    // Owner decision (2026-12-18, #1629, «6. в»): only a warning — no choice step, nothing blocks.
    const mismatched = several ? accountMismatches(checks as FileChecks, several.plan) : [];
    if (blocking.length > 0) flagsLeft.push({ fileId: id, flags: blocking });
    // The same `flags` as the «flags» refusal's file carries, so the response's `files[]` item keeps the field (ARC-07).
    if (several && several.open.length > 0)
      undecided.push({
        fileId: id,
        accounts: several.open,
        wide: checks.accounts!.source === "wide",
        flags: openFlags,
      });

    const rows = new Set([...checks.signs.rows.map((r) => r.row), ...amountRows]);
    // A row decided on its own counts also when the checks do not list it (no readable amount).
    for (const d of at.values()) if (d.kind === "row" && d.fileId === id) rows.add(d.row);
    const by = (action: Disposition) =>
      [...rows].filter((r) => disposition(r) === action).sort((a, b) => a - b);
    plans.push({
      fileId: id,
      balance,
      ...(auto && { balanceAuto: auto }),
      ...(auto && target && { balanceTarget: target }),
      // Told also once answered, when no refusal carries them: the screen offers nothing the server refuses.
      ...(checks.flags.some((flag) => flag.code === "checksum-mismatch") ? { balanceChoices: choices } : {}),
      excluded: by("exclude"),
      flipped: [...rows].filter(flips).sort((a, b) => a - b),
      forced: by("import-anyway"),
      readings,
      dateOrder,
      system: {
        reading: unread.length + (engine?.systemAnswered ?? 0),
        "date-order": dateOpen ? 1 : 0,
        sign: unreviewed.length,
        flag: open.filter((flag) => flag.code !== "checksum-mismatch").length,
      },
      openFlags: open.filter((flag) => flag.code !== "checksum-mismatch").map((flag) => flag.code),
      ...(several ? { accounts: several.plan } : {}),
      ...(mismatched.length > 0 ? { balanceWarnings: mismatched } : {}),
      ...(own !== null ? { ownAccountId: own } : {}),
    });
  }

  const refusals: Refusal[] = [];
  if (accounts.length > 0) refusals.push({ code: "confirm-account", files: accounts });
  if (undecided.length > 0) refusals.push({ code: "file-accounts", files: undecided });
  if (flagsLeft.length > 0) refusals.push({ code: "flags", files: flagsLeft });
  if (unconfirmed.length > 0) refusals.push({ code: "engine-fields", files: unconfirmed });
  if (unlooked.length > 0) refusals.push({ code: "review-rows", files: unlooked });
  return { ready: refusals.length === 0, refusals, files: plans };
}
