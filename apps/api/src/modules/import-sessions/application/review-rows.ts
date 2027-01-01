import { eventsInAccountCurrency, reviewUnderChoice } from "./account-currency.ts";
import { Decimal, type Money } from "@willowsum/domain-kernel";
import { wideSourceRow } from "../../file-parsers/index.ts";
import {
  duplicateKey,
  PlanTooLargeError,
  type PlanRequest,
  type RowOutcome,
  type SheetComparison,
  type SheetRowGroup,
} from "../../duplicate-matching/index.ts";
import type {
  AmountReading,
  Decision,
  Evidence,
  Hypothesis,
  RowSign,
  StatementAnalysis,
  EventLeg,
  StatementEvent,
} from "../../file-parsers/index.ts";
import { accountColumns, maskCells, type BatchState } from "../domain/index.ts";
import { maskText } from "./mask-text.ts";
import {
  accountCurrencies,
  accountParts,
  type AccountCurrencies,
  fileRows,
  lentCurrency,
  movementOf,
  type ApplyPorts,
  type ApplyBatchesTx,
  type RowIssue,
  type RowIssueDetail,
} from "./apply.ts";
import { BatchNotFoundError, BatchStateErrorFor } from "./batches.ts";
import type { ReviewBatchesTx } from "./decisions.ts";
import { parsePurpose, type FileParse, type ParseTx, type SealedParse } from "./parse.ts";
import { filesToReadAgain, ReadAgainRequired } from "./read-again.ts";
import {
  closesQuestion,
  dispositionsOf,
  readiness,
  type Decided,
  type FilePlan,
  type FileReview,
  type GroupAction,
  type RowAction,
} from "./review.ts";
import { filledOf, type Filled } from "./fill-amount.ts";
import { TYPED_FIELDS, typedOf, type TypedField } from "./typed-fields.ts";

/**
 * The review of one parsed file for the wizard's step «Перевірка розпізнавання» (IMP-08@PoC FR 5–7, FR 10, AC3–AC6,
 * AC10; IMP-06@PoC FR 8, AC8; plan row 137, server part 1 of 2). Read only, from what the batch already holds: the
 * sealed parse (events, the engine's analysis), the file's checks and the batch's decisions. Every rule is the one the
 * readiness and the apply use — the dispositions (`dispositionsOf`), the readings (`readiness`), the rows that cannot be
 * written (`fileRows`), the duplicate plan (`planImport` through the apply's port) — never a copy of it.
 *
 * Nothing of a row's value goes to a log or an error: a refusal is a state code.
 */

/** A row's state (IMP-01@PoC FR 10): «гаразд», «потребує перегляду», «потребує уточнення», «помилка», «виключено». */
export const REVIEW_ROW_STATES = ["ok", "needs-review", "needs-clarification", "error", "excluded"] as const;
export type ReviewRowState = (typeof REVIEW_ROW_STATES)[number];

/** The bank's status of a row (IMP-08 FR 10, IMP-01 FR 16): «В обробці», «Невдала». */
export const BANK_STATUSES = ["processing", "failed"] as const;
export type BankStatus = (typeof BANK_STATUSES)[number];

/** A filter of the review's rows (IMP-08 FR 5, FR 6). */
export const REVIEW_ROW_FILTERS = [...REVIEW_ROW_STATES, "sign-unconfirmed", "changed"] as const;
export type ReviewRowFilter = (typeof REVIEW_ROW_FILTERS)[number];

/** IMP-05@main-flows FR 7: a field a person typed — the value in the row now and the one that was read (null: none). */
export interface TypedView {
  readonly field: TypedField;
  readonly value: string;
  readonly original: string | null;
}

/** The typed fields of each typed row of the file, in the order of the rows. `events` are the rows the file is read as. */
export function typedViews(
  events: readonly StatementEvent[],
  plan: FilePlan,
  accountCurrency: string | null,
): readonly { readonly row: number; readonly fields: readonly TypedView[] }[] {
  const flipped = new Set(plan.flipped);
  const chosen = new Map(plan.readings.map((r) => [r.row, r.value]));
  return events.flatMap((e) => {
    const typed = typedOf(e);
    if (!typed) return [];
    const { read, fields } = typed;
    const leg = read.legs.length === 1 ? read.legs[0]! : null;
    const moved = () => {
      if (!leg) return null;
      try {
        return movementOf(read, leg.amount, flipped.has(e.row), chosen.get(e.row)).toFixed();
      } catch {
        return maskText(leg.amount);
      }
    };
    const text = (t: string | null) => (t === null ? null : maskText(t));
    const original: Record<TypedField, () => string | null> = {
      date: () => read.date,
      amount: moved,
      currency: () => leg?.currency ?? read.currency ?? lentCurrency(read, accountCurrency),
      description: () => text(read.description),
      counterparty: () => text(read.counterparty),
      fee: () => read.fee?.amount ?? null,
    };
    return [
      {
        row: e.row,
        fields: TYPED_FIELDS.flatMap((field) => {
          const value = fields[field];
          return value === undefined ? [] : [{ field, value, original: original[field]() }];
        }),
      },
    ];
  });
}

export interface ReviewRow {
  readonly row: number;
  readonly state: ReviewRowState;
  /** The person's decision on the row (AC6): its own, or its group's. Null — none. */
  readonly decision: { readonly action: RowAction | GroupAction; readonly from: "row" | "group" } | null;
  /** FR 6, AC6: a value the person changed — the sign flipped or a reading chosen. */
  readonly changed: boolean;
  /** FR 6, AC5: the row is in the group «знак не підтверджено». */
  readonly signUnconfirmed: boolean;
  /** Why the engine believes the row's sign (IMP-05 FR 5); null — the engine read no sign for it. */
  readonly sign: Pick<RowSign, "basis" | "confidence" | "confirmed"> | null;
  /**
   * FR 7, AC4: an amount the engine does not decide alone — the cell, the candidate values a `reading` decision takes,
   * the chosen one, and «чому так» (the evidence of the file's number format).
   */
  readonly reading: {
    readonly cell: string;
    readonly readings: readonly AmountReading[];
    readonly chosen: string | null;
    readonly evidence: readonly Evidence[];
  } | null;
  /** Why the row cannot be written as it is («помилка»); null — it can. */
  readonly issue: RowIssue | null;
  /** #703: what more the issue says (`fee-basis`); null — nothing more. */
  readonly issueDetail: RowIssueDetail | null;
  /** FR 10: null until the parser reads the bank's status (IMP-01 FR 16, a follow-up). */
  readonly bankStatus: BankStatus | null;
  /**
   * IMP-02@import FR 10 (#1265): the parser's flags of the row (`currency-withdrawn`, `currency-ambiguous`, …), codes
   * only, sorted as the parser gives them; empty — none.
   */
  readonly flags: readonly string[];
  /**
   * IMP-02 FR 10 (#2411): the two currencies of a row that disagree. Only where `text` is a code: a mark printed by the
   * file is its content. Absent — no such mark.
   */
  readonly currencyMark?: NonNullable<StatementEvent["currencyMark"]>;
  /**
   * IMP-15 FR 7, AC8: the row is in a column of the wide format whose account the person has not confirmed yet — the «!»
   * of the row; it keeps the state «потребує перегляду» until the accounts are confirmed.
   */
  readonly accountPending: boolean;
  /** IMP-15: the key (`a0`…) of the row's account in a file with several; null — the file's one account. */
  readonly account: string | null;
  /**
   * IMP-15 FR 7 (#1622): the file's row (from 1) the row was read from, for a row of the wide format — there one file
   * row holds an amount for each account and `row` is the event's own number; null — `row` already is the file's row.
   * The window of the original and the list of rows show this one.
   */
  readonly fileRow: number | null;
  /** IMP-05@main-flows FR 7: the fields a person typed into the row; absent — none. */
  readonly typed?: readonly TypedView[];
  /** IMP-05@main-flows: the amount was empty and is taken from a column of no role; absent — it was read or typed. */
  readonly filled?: Filled;
  /** ENG-06@engine FR 9: the sum was calculated at the rate of `rateDate` from the purchase `original`. */
  readonly byRate?: { readonly rateDate: string; readonly original: EventLeg };
}

export interface FileReviewSummary {
  readonly counts: {
    readonly rows: number;
    readonly states: Readonly<Record<ReviewRowState, number>>;
    readonly changed: number;
    readonly signUnconfirmed: number;
  };
  /** FR 6, AC5: the group «знак не підтверджено» — its size and the group's decision («Прийняти групу», «Перевернути знак»). */
  readonly signGroup: { readonly rows: number; readonly action: GroupAction | null };
  /** IMP-06 FR 8, AC8: the engine's decisions with their alternatives and «чому так», examples masked. */
  readonly analysis: StatementAnalysis;
  /** IMP-06 FR 8: the file's encoding and delimiter with their alternatives (scores only: no sample of the file). */
  readonly encoding: { readonly chosen: Guess; readonly alternatives: readonly Guess[] } | null;
  readonly delimiter: { readonly chosen: Guess; readonly alternatives: readonly Guess[] } | null;
}

export interface Guess {
  readonly value: string;
  readonly score: number;
  readonly reason?: string;
}

/**
 * IMP-08@main-flows FR 12: the rows the apply would refuse, judged as the apply judges them: each part of the file with
 * the currency of the account it goes to (`accountParts`). The rows of a skipped account go nowhere, so none of them is
 * refused. A file with no account decided yet is judged alone. The person's choice of currency comes after the parts, as
 * in the apply: «у кількох валютах» is not undone by the currency «Створити рахунок» recorded.
 */
function refusedRows(
  events: readonly StatementEvent[],
  review: FileReview,
  plan: FilePlan,
  currencies: AccountCurrencies,
  decisions: readonly Decided[],
) {
  const parts = accountParts(review, plan, currencies) ?? [{ review, plan }];
  return parts.flatMap((p) => fileRows(events, p.plan, reviewUnderChoice(p.review, decisions)).issues);
}

/**
 * Every row of the file that cannot be written, in the order of the rows: the one judge of the review, the summary of the
 * rows to leave out and the error file. Also a row that still waits for a sign or a reading (these do not hold the apply
 * up, so it refuses the row) and a row of an account with no decision yet. Pure.
 */
export function rowIssues(
  events: readonly StatementEvent[],
  review: FileReview,
  plan: FilePlan,
  currencies: AccountCurrencies,
  decisions: readonly Decided[],
): ReturnType<typeof fileRows>["issues"] {
  return [
    ...refusedRows(events, review, plan, currencies, decisions),
    ...undecidedIssues(events, plan, review),
  ].sort((a, b) => a.row - b.row);
}

/** Each row of the file under the batch's decisions. Pure. */
export function reviewRows(
  events: readonly StatementEvent[],
  analysis: StatementAnalysis,
  review: FileReview,
  decisions: readonly Decided[],
  plan: FilePlan,
  /** The accounts the whole batch makes: a row may be added to an account of another file. */
  currencies: AccountCurrencies = accountCurrencies([review], decisions),
): readonly ReviewRow[] {
  const { checks } = review;
  const d = dispositionsOf(review, decisions);
  const signs = new Map(checks.signs.rows.map((s) => [s.row, s]));
  const unconfirmed = new Set(checks.signs.unconfirmed);
  const questions = new Map(
    checks.clarifications.flatMap((c) => (c.kind === "amount" ? [[c.row, c] as const] : [])),
  );
  const chosen = new Map(plan.readings.map((r) => [r.row, r.value]));
  const flipped = new Set(plan.flipped);
  const found = rowIssues(events, review, plan, currencies, decisions);
  const issues = new Map(found.map((i) => [i.row, i.issue]));
  const details = new Map(found.flatMap((i) => (i.detail ? [[i.row, i.detail] as const] : [])));
  const evidence = analysis.numbers?.evidence ?? [];
  // IMP-15 FR 7: the rows of a wide file's columns wait for «Підтвердити рахунки».
  const awaiting =
    checks.accounts?.source === "wide" &&
    !decisions.some(
      (x) => x.decision.kind === "file-accounts-confirm" && x.decision.fileId === review.batchFileId,
    );
  const wideColumns = checks.accounts?.source === "wide" ? checks.accounts.accounts.length : null;
  const typed = new Map(
    typedViews(events, plan, review.accountCurrency).map((t) => [t.row, t.fields] as const),
  );
  return events.map((e): ReviewRow => {
    const action = d.disposition(e.row);
    const accountPending = awaiting && e.account !== undefined;
    const own = d.own(e.row);
    const question = questions.get(e.row);
    const value = chosen.get(e.row) ?? null;
    const typedFields = typed.get(e.row);
    const filled = filledOf(e);
    // A typed amount is the person's answer about the row's reading and sign.
    const amountTyped = typedOf(e)?.fields.amount !== undefined;
    const signOpen = unconfirmed.has(e.row) && !amountTyped;
    const state: ReviewRowState =
      action === "exclude"
        ? "excluded"
        : question && value === null && !amountTyped && !closesQuestion(d.answer(e.row, "clarify"))
          ? "needs-clarification"
          : (signOpen && d.answer(e.row, "review") === null) || (accountPending && action === null)
            ? "needs-review"
            : issues.has(e.row)
              ? "error"
              : "ok";
    const sign = signs.get(e.row);
    return {
      row: e.row,
      state,
      decision: action === null ? null : { action, from: own === null ? "group" : "row" },
      changed:
        state !== "excluded" && (typedFields !== undefined || flipped.has(e.row) || readsOtherwise(e, value)),
      signUnconfirmed: signOpen,
      sign: sign ? { basis: sign.basis, confidence: sign.confidence, confirmed: sign.confirmed } : null,
      reading: question
        ? {
            cell: question.cell,
            readings: question.readings.map((r) => ({ ...r })),
            chosen: value,
            evidence: evidence.map(maskEvidence),
          }
        : null,
      issue: issues.get(e.row) ?? null,
      issueDetail: details.get(e.row) ?? null,
      bankStatus: e.bankStatus ?? null,
      flags: [...e.flags],
      ...(e.currencyMark && /^[A-Z]{3}$/.test(e.currencyMark.text) ? { currencyMark: e.currencyMark } : {}),
      accountPending,
      account: e.account ?? null,
      fileRow: wideColumns === null ? null : wideSourceRow(e.row, wideColumns),
      ...(typedFields ? { typed: typedFields } : {}),
      // A sum the person typed over a calculated one is theirs: no mark.
      ...(e.rateDate !== undefined && e.original && !amountTyped
        ? { byRate: { rateDate: e.rateDate, original: e.original } }
        : {}),
      ...(filled ? { filled: { ...filled, header: maskText(filled.header) } } : {}),
    };
  });
}

/** `fileRows` takes no row of an account without a decision: each is judged by its own fields (its account lends a currency). */
function undecidedIssues(
  events: readonly StatementEvent[],
  plan: FilePlan,
  review: FileReview,
): ReturnType<typeof fileRows>["issues"] {
  const decided = new Set(plan.accounts?.map((a) => a.key));
  const open = plan.accounts ? (review.checks.accounts?.accounts ?? []) : [];
  return open
    .filter((a) => !decided.has(a.key))
    .flatMap((a) => {
      const own = events.filter((e) => e.account === a.key);
      const bare = new Set(
        own.filter((e) => !(e.legs[0]?.currency ?? e.currency ?? e.currencyAbsent)).map((e) => e.row),
      );
      const part = { ...plan, accounts: [{ key: a.key, accountId: null }] };
      const accountCurrency = a.currency ?? review.accountCurrency;
      return fileRows(own, part, { ...review, accountCurrency }).issues.filter(
        (i) => !(i.issue === "currency" && bare.has(i.row)),
      );
    });
}

/** A chosen reading that is not what the engine read for the row (its size: the sign is the row's own). */
function readsOtherwise(e: StatementEvent, value: string | null): boolean {
  const leg = e.legs.length === 1 ? e.legs[0]! : null;
  if (value === null) return false;
  if (!leg) return true;
  try {
    return !new Decimal(leg.amount).abs().equals(new Decimal(value).abs());
  } catch {
    return true;
  }
}

export function matchesFilter(r: ReviewRow, filter: ReviewRowFilter | undefined): boolean {
  if (filter === undefined) return true;
  if (filter === "sign-unconfirmed") return r.signUnconfirmed;
  if (filter === "changed") return r.changed;
  return r.state === filter;
}

/** The counts of the file's rows (AC3) and its sign group (AC5). Pure. */
export function summaryOf(
  rows: readonly ReviewRow[],
  review: FileReview,
  decisions: readonly Decided[],
): FileReviewSummary["counts"] & { readonly groupAction: GroupAction | null } {
  const states = Object.fromEntries(REVIEW_ROW_STATES.map((s) => [s, 0])) as Record<ReviewRowState, number>;
  for (const r of rows) states[r.state] += 1;
  return {
    rows: rows.length,
    states,
    changed: rows.filter((r) => r.changed).length,
    signUnconfirmed: rows.filter((r) => r.signUnconfirmed).length,
    groupAction: dispositionsOf(review, decisions).group("review"),
  };
}

function maskEvidence(e: Evidence): Evidence {
  return {
    ...e,
    ...(e.word !== undefined ? { word: maskText(e.word) } : {}),
    ...(e.example !== undefined ? { example: maskText(e.example) } : {}),
  };
}

const maskHypothesis = <V>(h: Hypothesis<V>): Hypothesis<V> => ({
  ...h,
  examples: h.examples.map((x) => ({
    cell: maskText(x.cell),
    reads: x.reads === null ? null : maskText(x.reads),
  })),
});

const maskDecision = <V>(x: Decision<V>): Decision<V> => ({
  ...x,
  chosen: maskHypothesis(x.chosen),
  alternatives: x.alternatives.map(maskHypothesis),
  evidence: x.evidence.map(maskEvidence),
});

/** The analysis with every text of the file masked (an IBAN or a card number keeps its last 4 characters). */
export function maskedAnalysis(a: StatementAnalysis): StatementAnalysis {
  // An account column's examples are numbers whatever their length: masked as the column's cells are.
  const accounts = accountColumns(a.columns);
  const asAccount = (t: string) => maskCells([t], new Set([0]))[0]!;
  const maskAccount = <V>(x: Decision<V>): Decision<V> => {
    const examples = (h: Hypothesis<V>): Hypothesis<V> => ({
      ...h,
      examples: h.examples.map((e) => ({
        cell: asAccount(e.cell),
        reads: e.reads === null ? null : asAccount(e.reads),
      })),
    });
    return { ...x, chosen: examples(x.chosen), alternatives: x.alternatives.map(examples) };
  };
  return {
    table: { ...a.table, evidence: a.table.evidence.map(maskEvidence) },
    columns: a.columns.map((c) => ({
      ...c,
      header: c.header === null ? null : maskText(c.header),
      role: accounts.has(c.column - 1) ? maskAccount(maskDecision(c.role)) : maskDecision(c.role),
    })),
    dates: a.dates ? maskDecision(a.dates) : null,
    numbers: a.numbers ? maskDecision(a.numbers) : null,
    sign: a.sign ? maskDecision(a.sign) : null,
    currency: { ...a.currency, evidence: a.currency.evidence.map(maskEvidence) },
  };
}

// ——— The read side in the batch's transaction ———

interface Opened {
  readonly state: BatchState;
  readonly review: FileReview;
  readonly decisions: readonly Decided[];
  readonly plan: FilePlan;
  readonly parse: FileParse;
  readonly sealed: SealedParse;
  /** See `reviewRows`. */
  readonly currencies: AccountCurrencies;
}

/** The file's parse opened and its plan under the batch's decisions; 404 for a file not of the batch, 409 unparsed. */
export async function openFile(
  tx: ReviewBatchesTx & ParseTx,
  open: (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>,
  batchId: string,
  batchFileId: string,
): Promise<Opened> {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  const parse = (await tx.parses(batchId, batchFileId)).find((p) => p.batchFileId === batchFileId);
  if (!parse) throw new BatchNotFoundError();
  const reviews = await tx.reviews(batchId);
  const review = reviews.find((r) => r.batchFileId === batchFileId);
  if (parse.state !== "parsed" || !parse.rowsSealed || !review) throw new BatchStateErrorFor(batch.state);
  const decisions = await tx.decisions(batchId);
  const plan = readiness([review], decisions).files[0]!;
  const plain = await open(parsePurpose(parse.batchFileId, parse.parseId), parse.rowsSealed);
  const sealed = JSON.parse(new TextDecoder().decode(plain)) as SealedParse;
  return {
    state: batch.state,
    review: reviewUnderChoice(review, decisions),
    decisions,
    plan,
    parse,
    // IMP-08@main-flows FR 7: every reader of the file takes its rows in their accounts' currencies.
    sealed: {
      ...sealed,
      events: {
        ...sealed.events,
        events: eventsInAccountCurrency(sealed.events.events, review, decisions, sealed.analysis),
      },
    },
    currencies: accountCurrencies(reviews, decisions),
  };
}

/**
 * IMP-19 AC1 (main-flows): a file with more rows than this shows on «Перевірка» only the rows with questions.
 * Listing every row (`ok`, `excluded`, no filter) is refused by the server, the screen hides those tabs.
 */
export const REVIEW_QUESTIONS_ONLY_ROWS = 20_000;

/** The filters that name a question; a large file lists only these. */
export const REVIEW_QUESTION_FILTERS: readonly ReviewRowFilter[] = [
  "needs-clarification",
  "needs-review",
  "error",
  "sign-unconfirmed",
  "changed",
];

/** The file is large and the filter would list rows without a question: 400 `VALIDATION_FAILED` (`filter`). */
export class ReviewFilterRefused extends Error {
  constructor() {
    super("review filter refused for a large file");
    this.name = "ReviewFilterRefused";
  }
}

/** A page of the file's review rows, after the row `after`, those the filter takes. */
export async function reviewRowsOf(
  tx: ReviewBatchesTx & ParseTx,
  open: (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>,
  batchId: string,
  batchFileId: string,
  page: { readonly limit: number; readonly after: number; readonly filter?: ReviewRowFilter },
): Promise<{ readonly rows: readonly ReviewRow[]; readonly more: boolean }> {
  const f = await openFile(tx, open, batchId, batchFileId);
  const all = reviewRows(
    f.sealed.events.events,
    f.sealed.analysis,
    f.review,
    f.decisions,
    f.plan,
    f.currencies,
  );
  if (
    all.length > REVIEW_QUESTIONS_ONLY_ROWS &&
    !(page.filter && REVIEW_QUESTION_FILTERS.includes(page.filter))
  )
    throw new ReviewFilterRefused();
  const after = all.filter((r) => r.row > page.after && matchesFilter(r, page.filter));
  return { rows: after.slice(0, page.limit), more: after.length > page.limit };
}

/** The file's counts, its sign group and the engine's decisions with their alternatives and evidence. */
export async function fileReviewOf(
  tx: ReviewBatchesTx & ParseTx,
  open: (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>,
  batchId: string,
  batchFileId: string,
): Promise<FileReviewSummary> {
  const f = await openFile(tx, open, batchId, batchFileId);
  const rows = reviewRows(
    f.sealed.events.events,
    f.sealed.analysis,
    f.review,
    f.decisions,
    f.plan,
    f.currencies,
  );
  const { groupAction, ...counts } = summaryOf(rows, f.review, f.decisions);
  const { reading } = f.sealed;
  return {
    counts,
    signGroup: { rows: counts.signUnconfirmed, action: groupAction },
    analysis: maskedAnalysis(f.sealed.analysis),
    encoding: reading?.encoding
      ? {
          chosen: {
            value: reading.encoding.chosen.encoding,
            score: reading.encoding.chosen.score,
            reason: reading.encoding.chosen.reason,
          },
          alternatives: reading.encoding.alternatives.map((g) => ({ value: g.encoding, score: g.score })),
        }
      : null,
    delimiter: reading?.delimiter
      ? {
          chosen: {
            value: reading.delimiter.chosen.delimiter,
            score: reading.delimiter.chosen.score,
            reason: reading.delimiter.chosen.reason,
          },
          alternatives: reading.delimiter.alternatives.map((g) => ({ value: g.delimiter, score: g.score })),
        }
      : null,
  };
}

// ——— IMP-04: the duplicate preview before «Застосувати» ———

/**
 * What a row would be at the apply (IMP-04 FR 1–6), «з чим збіг»: only the rows that are not plain new ones. A «Невдала»
 * row (IMP-01 FR 16: `revert`) is not one of them: the preview plans the written rows only, and the row has its mark.
 */
export type DuplicatePreview = Exclude<RowOutcome, { kind: "import" | "revert" }>;

export interface PreviewPorts {
  /** The apply's plan port (module duplicate-matching's `planImport` for the caller's space). */
  readonly plan: ApplyPorts["plan"];
  /** Reads the account's transactions as the apply's plan does (module transactions' `ImportCandidates`). */
  readonly candidates: Parameters<ApplyPorts["plan"]>[0]["candidates"];
  /** FR 4 (#655): the account is a credit card. */
  readonly creditCard: (accountId: string) => Promise<boolean>;
}

/**
 * IMP-04@PoC FR 1–6 before the apply: the file's writable rows (`fileRows`, as the apply takes them under the batch's
 * decisions) planned by the apply's own port against the account's transactions as they are now, and the earlier
 * applied batch of the same file (FR 3). A file with several accounts is planned account by account, divided as the
 * apply divides it (`accountParts`); a row of a skipped or not yet decided account is not planned. Read only: nothing
 * written or locked. The apply plans each file after the files before it are written: `afterEarlierFile` — an earlier
 * file of the batch goes to one of the same accounts, so its rows, not seen here, may match this file's rows too.
 * `accountId` is the one account the file goes to; null — none decided yet, or the file has several accounts (also
 * when only one of them is decided, or all go to one account).
 */
export async function duplicatePreviewOf(
  run: <T>(work: (tx: ApplyBatchesTx) => Promise<T>) => Promise<T>,
  open: (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>,
  ports: PreviewPorts,
  batchId: string,
  batchFileId: string,
): Promise<{
  readonly accountId: string | null;
  readonly afterEarlierFile: boolean;
  readonly rows: readonly (DuplicatePreview & { readonly importable: boolean })[];
  /**
   * IMP-08@main-flows FR 6: how many rows of the file «Застосувати» would write into each account — the rows
   * {@link fileRows} writes less the held ones. Null — not known yet: no account chosen, or an earlier file of the batch
   * goes to the same account and is written first.
   */
  readonly toWrite: readonly { readonly accountId: string; readonly rows: number }[] | null;
}> {
  // The batch's part in its own transaction; the plan reads the other modules after it (no connection held meanwhile).
  const read = await run(async (tx) => {
    const f = await openFile(tx, open, batchId, batchFileId);
    // Only before the apply: an applied batch's rows are in the books (they would match themselves).
    if (f.state !== "parsed" && f.state !== "needs-review") throw new BatchStateErrorFor(f.state);
    const reviews = await tx.reviews(batchId);
    const plans = readiness(reviews, f.decisions).files;
    const targetsOf = (review: (typeof reviews)[number]) =>
      accountParts(
        review,
        plans.find((p) => p.fileId === review.batchFileId)!,
        f.currencies,
      );
    const partsOf = (review: (typeof reviews)[number]) => targetsOf(review) ?? [];
    const review = reviews.find((r) => r.batchFileId === batchFileId)!;
    const targets = targetsOf(review);
    const own = targets ?? [];
    const files = await tx.files(batchId);
    const position = files.find((x) => x.id === batchFileId)?.position ?? 0;
    const earlier = new Set(files.filter((x) => x.position < position).map((x) => x.id));
    const taken = new Set(
      reviews
        .filter((r) => earlier.has(r.batchFileId))
        .flatMap((r) => partsOf(r).map((p) => p.review.accountId)),
    );
    const filledBefore = own.length > 0 ? await tx.filledBefore(batchId) : [];
    const parts = [];
    for (const part of own) {
      const { accountId } = part.review;
      const rows = fileRows(
        f.sealed.events.events,
        part.plan,
        reviewUnderChoice(part.review, f.decisions),
      ).rows;
      const sameFileAppliedIn = await tx.sameFileApplied(batchFileId, accountId);
      parts.push({
        accountId,
        rows,
        sameFileAppliedIn,
        // IMP-05@main-flows FR 12 (#2545): for the consented rows, asked about here too (`writtenIfConsented`).
        sameFileIds:
          sameFileAppliedIn !== null && rows.some((r) => r.filled || r.consented)
            ? await tx.sameFileIn(batchFileId, sameFileAppliedIn)
            : [],
        filledBefore: rows.some((r) => r.filled) ? filledBefore : [],
      });
    }
    return {
      parts,
      several: (review.checks.accounts?.accounts.length ?? 0) > 1,
      undecided: targets === null,
      afterEarlierFile: parts.some((p) => taken.has(p.accountId)),
    };
  });
  const found: (DuplicatePreview & { readonly importable: boolean })[] = [];
  const toWrite: { accountId: string; rows: number }[] = [];
  for (const part of read.parts) {
    const creditCard = await ports.creditCard(part.accountId);
    const plan = (rows: typeof part.rows) =>
      ports.plan(
        { candidates: ports.candidates },
        {
          batchId,
          accountId: part.accountId,
          rows,
          sameFileAppliedIn: part.sameFileAppliedIn,
          sameFileIds: part.sameFileIds,
          filledBefore: part.filledBefore,
          creditCard,
        },
      );
    const outcomes = await plan(part.rows);
    const importable = await writtenIfConsented(part, outcomes, plan);
    toWrite.push({ accountId: part.accountId, rows: part.rows.length - outcomes.filter(isHeld).length });
    found.push(
      ...outcomes
        .filter((o): o is DuplicatePreview => o.kind !== "import" && o.kind !== "revert")
        .map((o) => ({ ...o, importable: importable.has(o.row) })),
    );
  }
  return {
    accountId: read.several ? null : (read.parts[0]?.accountId ?? null),
    afterEarlierFile: read.afterEarlierFile,
    toWrite: read.undecided || read.afterEarlierFile ? null : toWrite,
    rows: found.sort((a, b) => a.row - b.row),
  };
}

/** The row the apply leaves unwritten: «уже імпортовано», or a «дубль» that is not the merge with a manual one. */
const isHeld = (o: RowOutcome) => o.kind === "already-imported" || (o.kind === "duplicate" && !o.merge);

/**
 * IMP-05@main-flows FR 12 (#2545): the held rows «імпортувати все одно» would really write — asked of the plan itself,
 * with the held filled rows consented to. An exact repeat stays held. Of a file applied before, the other filled rows
 * take no part in the plan, so equal ones of which one stays held are not offered: one alone might write nothing. Nor is
 * a row whose consent would only leave an equal row, written without it, unwritten instead.
 */
export async function writtenIfConsented<R extends PlanRequest["rows"][number]>(
  read: {
    readonly accountId: string;
    readonly rows: readonly R[];
    readonly sameFileAppliedIn: string | null;
  },
  outcomes: readonly RowOutcome[],
  plan: (rows: readonly R[]) => Promise<readonly RowOutcome[]>,
): Promise<ReadonlySet<number>> {
  const held = new Set(outcomes.filter(isHeld).map((o) => o.row));
  const asked = read.rows.filter((r) => r.filled && held.has(r.row));
  if (asked.length === 0) return new Set();
  const numbers = new Set(asked.map((r) => r.row));
  let second: readonly RowOutcome[];
  try {
    second = await plan(
      read.rows.map((r) => (numbers.has(r.row) ? ({ ...r, filled: undefined, consented: true } as R) : r)),
    );
  } catch (error) {
    // Only an offer: a second plan too large to make offers nothing, and the preview of the first one stands.
    if (error instanceof PlanTooLargeError) return new Set();
    throw error;
  }
  const still = new Set(second.filter(isHeld).map((o) => o.row));
  const same = (r: (typeof asked)[number]) =>
    JSON.stringify([duplicateKey(read.accountId, r), r.balance?.amount.toString() ?? null]);
  const doubtful = new Set(
    read.sameFileAppliedIn === null ? [] : asked.filter((r) => still.has(r.row)).map(same),
  );
  const keyOf = (r: R) => duplicateKey(read.accountId, r);
  const displaced = new Set(read.rows.filter((r) => still.has(r.row) && !held.has(r.row)).map(keyOf));
  return new Set(
    asked
      .filter((r) => !still.has(r.row) && !doubtful.has(same(r)) && !displaced.has(keyOf(r)))
      .map((r) => r.row),
  );
}

// ——— IMP-04@main-flows FR 3: the comparison of a re-imported table before «Застосувати» ———

/** The values of a row as the new table writes them, for the side «У таблиці тепер». */
export interface ComparedSheetValues {
  readonly date: string;
  readonly amount: Money;
  readonly description: string | null;
  /** «Категорія › Підкатегорія» as the table writes it; null — none. */
  readonly category: string | null;
}

export type ComparedRow = SheetRowGroup & {
  readonly accountId: string;
  /** The fingerprint the apply writes for the row (what «Взяти» of a changed row stores). */
  readonly fingerprint: string;
  readonly sheet: ComparedSheetValues;
};

export interface TableComparison {
  /** Some account of the file holds rows imported from a table before: the file is a re-import (FR 3). */
  readonly reimport: boolean;
  readonly rows: readonly ComparedRow[];
  readonly missing: readonly { readonly transactionId: string; readonly accountId: string }[];
  readonly counts: SheetComparison["counts"];
}

export interface ComparisonPorts {
  /** The space's engine flag (ENG-08@engine FR 16); absent — the engine is off. */
  readonly engineOn?: () => Promise<boolean>;
  /** Module duplicate-matching's `compareTableRows` for the caller's space (the apply's plan reads the same rows). */
  readonly compare: (
    accountId: string,
    rows: readonly {
      readonly row: number;
      readonly date: string;
      readonly sheetFingerprint: string;
      readonly oldSheetFingerprint?: string | undefined;
    }[],
  ) => Promise<SheetComparison & { readonly known: number }>;
}

const NO_COMPARISON: TableComparison = {
  reimport: false,
  rows: [],
  missing: [],
  counts: { all: 0, changed: 0, new: 0, missing: 0, unchanged: 0 },
};

/**
 * IMP-04@main-flows FR 3, FR 4, AC4; IMP-18@main-flows FR 1 (scenario 5, #1761 part 2): the rows of a parsed table file
 * as the apply writes them (`fileRows` under the batch's decisions, one part for each account of an account column, as
 * the apply splits it), compared by their fingerprints with each account's rows imported from a table before: «Без
 * змін», «Змінені», «Нові», «Зниклі з таблиці», with the counts of the pills. A statement, a file with no account yet,
 * or a table none of whose accounts holds rows imported before — `reimport: false`. Read only: nothing written or locked.
 */
export async function tableComparisonOf(
  run: <T>(work: (tx: ApplyBatchesTx) => Promise<T>) => Promise<T>,
  open: (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>,
  ports: ComparisonPorts,
  batchId: string,
  batchFileId: string,
): Promise<TableComparison> {
  const parts = await run(async (tx) => {
    // A file of the batch that has no rows to apply (its parse failed or is not done) has nothing to compare.
    const parse = (await tx.parses(batchId, batchFileId)).find((p) => p.batchFileId === batchFileId);
    const batch = await tx.findBatch(batchId);
    // ENG-08@engine FR 16: what the new engine read is not shown once the space is off it.
    if (batch && (await filesToReadAgain(tx, batch, ports.engineOn)).has(batchFileId))
      throw new ReadAgainRequired(batch.state);
    if (parse && parse.state !== "parsed" && (batch?.state === "parsed" || batch?.state === "needs-review"))
      return [];
    const f = await openFile(tx, open, batchId, batchFileId);
    if (f.state !== "parsed" && f.state !== "needs-review") throw new BatchStateErrorFor(f.state);
    if (f.review.checks.card?.kind !== "table") return [];
    const events = f.sealed.events.events;
    const plan = f.plan;
    // An account column: the parts and their currencies as the apply takes them (`accountParts`).
    const targets: { review: FileReview & { readonly accountId: string }; plan: FilePlan }[] = [];
    if (plan.accounts) targets.push(...accountParts(f.review, plan, f.currencies)!);
    else {
      const accountId = f.review.accountId ?? plan.ownAccountId ?? null;
      if (accountId !== null) targets.push({ review: { ...f.review, accountId }, plan });
    }
    const byRow = new Map(events.map((e) => [e.row, e]));
    return targets.map(({ review, plan: part }) => ({
      accountId: review.accountId,
      rows: fileRows(events, part, review).rows.flatMap((r) => {
        if (r.sheetFingerprint === undefined) return [];
        const e = byRow.get(r.row);
        const cells = [e?.category, e?.subcategory].map((c) => (c ?? "").trim()).filter((c) => c !== "");
        return [
          {
            row: r.row,
            sheetFingerprint: r.sheetFingerprint,
            oldSheetFingerprint: r.oldSheetFingerprint,
            // The fingerprint is the row's as read, so its earlier transaction is looked for around the date read.
            readOn: r.asRead?.date ?? r.date,
            sheet: {
              date: r.date,
              amount: r.amount,
              description: r.description,
              category: cells.length === 0 ? null : maskText(cells.join(" › ")),
            },
          },
        ];
      }),
    }));
  });
  if (parts.length === 0) return NO_COMPARISON;
  let known = 0;
  const rows: ComparedRow[] = [];
  const missing: { transactionId: string; accountId: string }[] = [];
  for (const part of parts) {
    if (part.rows.length === 0) continue;
    const compared = await ports.compare(
      part.accountId,
      part.rows.map((r) => ({
        row: r.row,
        date: r.readOn,
        sheetFingerprint: r.sheetFingerprint,
        oldSheetFingerprint: r.oldSheetFingerprint,
      })),
    );
    known += compared.known;
    const of = new Map(part.rows.map((r) => [r.row, r]));
    for (const g of compared.rows) {
      const r = of.get(g.row)!;
      rows.push({ ...g, accountId: part.accountId, fingerprint: r.sheetFingerprint, sheet: r.sheet });
    }
    for (const m of compared.missing)
      missing.push({ transactionId: m.transactionId, accountId: part.accountId });
  }
  if (known === 0) return NO_COMPARISON;
  rows.sort((a, b) => a.row - b.row);
  const count = (kind: SheetRowGroup["kind"]) => rows.filter((r) => r.kind === kind).length;
  return {
    reimport: true,
    rows,
    missing,
    counts: {
      all: rows.length + missing.length,
      changed: count("changed"),
      new: count("new"),
      missing: missing.length,
      unchanged: count("unchanged"),
    },
  };
}
