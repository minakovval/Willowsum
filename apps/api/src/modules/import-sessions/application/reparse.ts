import {
  shapedAnswers,
  type EngineAnswers,
  type EngineReading,
  type EngineRejected,
  type ReadOptions,
} from "../../file-parsers/index.ts";
import { ReadAgainRequired } from "./read-again.ts";
import { checkedChoice, previewAccountCurrency, type RereadRows } from "./account-currency-service.ts";
import {
  chosenCurrencyOf,
  holdsOf,
  readAnew,
  readBothAnew,
  type EngineAnswer,
  pinEngine,
} from "./engine-read.ts";
import type { RememberedTable } from "./account-memory.ts";
import {
  answersPlain,
  amountColumns,
  AnswersRefused,
  ANSWERS_MAX_BYTES,
  auditedAnswers,
  engineAnswersPurpose,
  reopenedByAccount,
  reopenedByBlocks,
  reopenedByColumns,
  type AccountTold,
  withAnswer,
  without,
  type AnswerField,
  type AnswersChange,
} from "./engine-answers.ts";
import { rowFacts } from "./typed-fields.ts";
import { carryReread, lostChanges, removedByKind, sameMismatch, serverNotes } from "./reread-decisions.ts";
import { underFill } from "./fill-amount.ts";
import { eventsInAccountCurrency, reviewUnderChoice, severalOf } from "./account-currency.ts";
import {
  cellText,
  readingColumns,
  unreadRows,
  type ReadingColumn,
  type UnreadRows,
  PARSE_PROFILE_SET_VERSION,
  type StatementChecks,
  type StatementEvent,
  type StatementParse,
} from "../../file-parsers/index.ts";
import {
  accountFor,
  reissuedFor,
  PARSE_FILES_PER_HOUR,
  matchRows,
  type RowMatch,
  move,
  type BatchState,
  type IdentityRow,
} from "../domain/index.ts";
import { maskText } from "./mask-text.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import {
  accountCurrencies,
  currencyFor,
  lentCurrency,
  movementOf,
  type AccountCurrencies,
  type RowIssue,
  type RowIssueDetail,
} from "./apply.ts";
import { matchAccounts, type AccountMatch } from "./reparse-accounts.ts";
import {
  BatchNotFoundError,
  BatchStateErrorFor,
  type BatchesDeps,
  type BatchHandOff,
  type Handed,
} from "./batches.ts";
import { withAccountBalances } from "./account-balances.ts";
import { maskedChecks, recordChecks, splitDisproved } from "./decisions.ts";
import {
  checkedDetected,
  finishBatch,
  READ_BY_KIND,
  storedAnswers,
  parsePurpose,
  ParseRateLimited,
  ParseRefused,
  readsAsStatement,
  ROWS_TOO_LARGE,
  sealedRowsOf,
  statementOptionsFor,
  withMatch,
  withAccountEvidence,
  withPreviousAccounts,
  withRecipe,
  type FileParse,
  type ParseAccount,
  type ParseBatchesTx,
  type ParsePorts,
  type ParseRecipe,
  type SealedParse,
  chosenBy,
} from "./parse.ts";
import { budgeted } from "./parse-budget.ts";
import { reviewRows, REVIEW_ROW_STATES, type ReviewRowState } from "./review-rows.ts";
import {
  checkDecision,
  DecisionRefused,
  readiness,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
} from "./review.ts";

/**
 * Re-parse of a parsed file with another template or a recipe from the editor (IMP-07@PoC FR 8–12, AC3–AC6). The file
 * is never uploaded again: the stored original is read in the isolated parse worker. The same row in both readings is
 * told by its date, amount, currency and description (Рішення власника 2026-11-29; domain `matchRows`, ties by order of
 * occurrence). The preview writes nothing; the re-parse needs `confirmed`, and `formatChangeReviewed` when the recipe's
 * format is not the file's (FR 9), and carries the person's decisions over to the rows present in both readings (FR 10).
 * An applied batch is never read again. Categories and edits by hand live on ledger transactions, which a re-parse never
 * touches. Nothing of a row goes to a log, an error or the audit (FR 12: ids, versions, counts only).
 */

/** FR 8: at most this many row changes in a preview (the counts are whole). */
export const REPARSE_CHANGES_LISTED = 200;

/** The recipe of a re-parse: a saved template of the space, or a recipe from the editor (FR 11), never saved. */
export type ReparseRecipe =
  | { readonly kind: "template"; readonly recipe: ParseRecipe }
  | {
      readonly kind: "editor";
      readonly recipe: Omit<ParseRecipe, "id" | "version" | "fingerprint" | "binding">;
    };

/** ENG-08@engine FR 6: a reading of the new engine with other answers of the person. */
interface AnswersChoice {
  readonly kind: "answers";
  readonly answers: EngineAnswers;
  /** ENG-05@engine FR 10: the decisions to read under, where they are not yet the stored ones (a preview). */
  readonly decisions?: readonly Decided[];
}

/** What a file is read again with: a recipe, or the answers. */
type Reread = ReparseRecipe | AnswersChoice;

/** One side of a row change (FR 8): what the person compares. Texts keep an IBAN or a card's last 4 characters only. */
export interface ReparseRowSide {
  readonly row: number;
  readonly date: string | null;
  /** The row's main amount as exact decimal text (as the rows of the parse); null — none read. */
  readonly amount: string | null;
  readonly currency: string | null;
  readonly description: string | null;
  readonly counterparty: string | null;
  readonly state: ReviewRowState;
  /** IMP-15: the name (masked) of the row's account in a file with several; null — no list of accounts, or in none. */
  readonly account: string | null;
  /** Why the row cannot be written («помилка»), as «Перевірка» says it; null — it can. */
  readonly issue: RowIssue | null;
  readonly issueDetail: RowIssueDetail | null;
}

/** The decisions of one kind the new reading loses, to be made again. */
export interface LostDecisions {
  /** A look at the rows is never «lost»: every reading asks for its own. */
  readonly kind: Exclude<DecisionInput["kind"], "rows-reviewed">;
  readonly count: number;
  /** For `file-account`: the accounts, as the old reading named them; empty — the file's one account. */
  readonly accounts: readonly { readonly name: string; readonly currency: string | null }[];
}

export interface ReparseChange {
  readonly change: "changed" | "added" | "removed";
  readonly before: ReparseRowSide | null;
  readonly after: ReparseRowSide | null;
}

export interface ReparseDiff {
  readonly rowsBefore: number;
  readonly rowsAfter: number;
  readonly changed: number;
  readonly added: number;
  readonly removed: number;
  /** FR 10: the person's decisions on this file (and the batch's own) that the new reading keeps. */
  readonly decisionsCarried: number;
  /**
   * FR 8 «рішення під загрозою»: the decisions that would be lost — their row is not in the new reading, or the new
   * reading has nothing left to decide there (Рішення ведучого 2026-11-29).
   */
  readonly decisionsAtRisk: number;
  readonly decisionsLost: readonly LostDecisions[];
  /** Rows of both readings that were «помилка» and are read now. */
  readonly errorsFixed: number;
  /** Rows of the new reading still in «помилка». */
  readonly errorsAfter: number;
  readonly changes: readonly ReparseChange[];
  /** More changes than `REPARSE_CHANGES_LISTED`. */
  readonly more: boolean;
}

export interface ReparsePreview extends ReparseDiff {
  /** FR 9: the recipe was made for another format than the file's («Я переглянув зміну формату» is needed). */
  readonly formatChanged: boolean;
  readonly recipeFormat: "match" | "changed" | "unknown";
}

/** FR 9, AC5: what a re-parse still needs. */
export class ReparseNotConfirmed extends Error {
  readonly missing: "confirmed" | "formatChangeReviewed";
  constructor(missing: "confirmed" | "formatChangeReviewed") {
    super(`Re-parse not confirmed: ${missing}`);
    this.name = "ReparseNotConfirmed";
    this.missing = missing;
  }
}

/** FR 10, AC6: «Партію вже застосовано». */
export class BatchAppliedError extends Error {
  constructor() {
    super("Batch already applied");
    this.name = "BatchAppliedError";
  }
}

const DECIDING: ReadonlySet<BatchState> = new Set(["parsed", "needs-review"]);

/** #624, security review of #803: at most this many re-parses (previews or confirmed) of one space at a time. */
export const REPARSES_AT_ONCE = 2;

/** #803: another re-parse of the space is still running (429, retried in a few seconds). */
export class ReparseBusy extends Error {
  constructor() {
    super("A re-parse of the space is running");
    this.name = "ReparseBusy";
  }
}

/**
 * #624, security review of #803: each re-parse (a preview too) runs the parse worker on the stored original and answers
 * whether it holds a bound template's sealed value, so it is bounded like «Розібрати»: the space's parses of the hour
 * (`parsesInLastHour`) and its re-parses of the hour together stay within `PARSE_FILES_PER_HOUR`, and at most
 * `REPARSES_AT_ONCE` of the space run at once (each holds the original and its sealed rows while it waits for a worker).
 * Kept in the process, as the per-address limit is.
 */
export interface ReparseGate {
  /**
   * Admits one re-parse of the space, `counted` its parses of the hour, `files` the files it may read (each takes room of
   * the hour); the returned function lets it go.
   */
  enter(householdId: string, counted: number, files?: number): () => void;
}

export function createReparseGate(
  perHour: number = PARSE_FILES_PER_HOUR,
  atOnce: number = REPARSES_AT_ONCE,
  now: () => number = Date.now,
): ReparseGate {
  const HOUR = 3_600_000;
  const running = new Map<string, number>();
  const admitted = new Map<string, number[]>();
  return {
    enter(householdId, counted, files = 1) {
      const t = now();
      const recent = (admitted.get(householdId) ?? []).filter((at) => t - at < HOUR);
      if (recent.length === 0) admitted.delete(householdId);
      else admitted.set(householdId, recent);
      if (counted + recent.length + files > perHour) throw new ParseRateLimited();
      const busy = running.get(householdId) ?? 0;
      if (busy >= atOnce) throw new ReparseBusy();
      running.set(householdId, busy + 1);
      admitted.set(householdId, [...recent, ...Array<number>(files).fill(t)]);
      let left = false;
      return () => {
        if (left) return;
        left = true;
        const n = (running.get(householdId) ?? 1) - 1;
        if (n <= 0) running.delete(householdId);
        else running.set(householdId, n);
      };
    },
  };
}

const identityOf = (e: StatementEvent): IdentityRow => ({
  row: e.row,
  date: e.date,
  amount: e.legs[0]?.amount ?? null,
  currency: e.currency,
  description: e.description,
});

const masked = (t: string | null): string | null => maskText(t);

/**
 * A stored decision as the person sent it, moved to the new reading: a row's to the row `row`, an account's to the
 * account that is the same one (`matchAccounts`). Null — it has no place there.
 */
function inputOf(d: Decided, row: number | undefined, accounts: AccountMatch): DecisionInput | null {
  const stored = d.decision;
  if (stored.kind === "reading") {
    if (row === undefined) return null;
    return {
      kind: "reading",
      fileId: stored.fileId,
      row,
      value: stored.value,
      applyToFile: stored.applyToFile,
    };
  }
  if (stored.kind === "row" || stored.kind === "row-fields")
    return row === undefined ? null : { ...stored, row };
  if (stored.kind === "file-accounts-confirm") return accounts.all ? stored : null;
  if (stored.kind === "account-currency") {
    if (stored.account === OWN_ACCOUNT) return accounts.own ? stored : null;
    const to = accounts.keys.get(stored.account);
    return to === undefined ? null : { ...stored, account: to };
  }
  if (stored.kind !== "file-account") return stored;
  if (stored.account === OWN_ACCOUNT) return accounts.own ? stored : null;
  const account = accounts.keys.get(stored.account);
  if (account === undefined) return null;
  if (stored.into === undefined) return { ...stored, account };
  const into = accounts.keys.get(stored.into);
  return into === undefined ? null : { ...stored, account, into };
}

/** The lost decisions by kind, in the order of their first one; `file-account` with the accounts' names. */
function lostByKind(lost: readonly Decided[], before: FileReview): readonly LostDecisions[] {
  const found = new Map(before.checks.accounts?.accounts.map((a) => [a.key, a]));
  const kinds = new Map<LostDecisions["kind"], Decided[]>();
  for (const d of lost) {
    const { kind } = d.decision;
    if (kind !== "rows-reviewed") kinds.set(kind, [...(kinds.get(kind) ?? []), d]);
  }
  return [...kinds].map(([kind, of]) => ({
    kind,
    count: of.length,
    accounts: of.flatMap((d) => {
      const a = d.decision.kind === "file-account" ? found.get(d.decision.account) : undefined;
      return a ? [{ name: a.name, currency: a.currency }] : [];
    }),
  }));
}

/**
 * FR 10: the decisions of the file and the batch's own, carried to the new reading — a row's to its row there (by
 * identity), an account's to the same account (by its name and currency), each kept only if the new reading's checks
 * still take it (`checkDecision`, as when it was made). Pure.
 */
export function carryDecisions(
  decisions: readonly Decided[],
  before: FileReview,
  pairs: ReadonlyMap<number, number>,
  files: ReadonlyMap<string, FileReview>,
  /** The rows of the new reading, for the choice of a column (`fill-amount`) and a row left out. */
  events: readonly StatementEvent[] = [],
  /** Both readings number the records alike: a row left out or kept is told by its number, not its facts. */
  sameNumbers = false,
): { readonly carried: readonly Decided[]; readonly lost: readonly LostDecisions[] } {
  const fileId = before.batchFileId;
  const after = files.get(fileId);
  const matched = matchAccounts(before.checks, (after ?? before).checks);
  // The file is no longer bound to the account its own decision gave it (`readFor`): that decision is made again.
  const unbound = before.accountId !== null && after?.accountId === null;
  const accounts = unbound ? { ...matched, own: false } : matched;
  const carried: Decided[] = [];
  const lost: Decided[] = [];
  // Keyed as after the re-read: an account «у кількох валютах» keeps its «Створити рахунок» with no currency of its own.
  const several = severalOf(
    decisions.flatMap((d) =>
      d.decision.kind === "account-currency" ? (inputOf(d, undefined, accounts) ?? []) : [],
    ),
  );
  // The choice of a column first: the directions it leaves unconfirmed are rows other decisions name.
  const ordered = [...decisions].sort(
    (a, b) => Number(b.decision.kind === "fill-amount") - Number(a.decision.kind === "fill-amount"),
  );
  let checked: ReadonlyMap<string, FileReview> | undefined;
  // IMP-01 FR 11: any row may be left out, also one the checks do not list.
  const rowsOfEvents = new Set(events.map((e) => e.row));
  for (const d of ordered) {
    if (d.fileId !== null && d.fileId !== fileId) continue;
    const stored = d.decision;
    // IMP-05@main-flows FR 7: taking typed fields back leaves nothing to carry, and nothing to lose.
    if (stored.kind === "row-fields" && stored.fields === null) continue;
    if (stored.kind === "fill-amount" && stored.column === null) continue;
    // ENG-07@engine FR 14: the rows looked at were the ones of the reading before.
    if (stored.kind === "rows-reviewed") continue;
    // IMP-17@engine FR 1, FR 2: the choice about the balance answers the mismatch it was made on, not another one.
    if (stored.kind === "balance" && after && !sameMismatch(before, after)) {
      lost.push(d);
      continue;
    }
    // ENG-08@engine FR 7: an answer may change a row's date, sign or currency; what the person left out stays out.
    const numbered = sameNumbers && stored.kind === "row" && stored.action !== "import-anyway";
    const at = (one: number) => (!numbered ? pairs.get(one) : rowsOfEvents.has(one) ? one : undefined);
    const row =
      stored.kind === "row" || stored.kind === "reading" || stored.kind === "row-fields"
        ? at(stored.row)
        : undefined;
    const input = inputOf(d, row, accounts);
    // The file's account came from this very decision: it is taken again as the one the file is bound to.
    const bound =
      stored.kind === "file-account" &&
      stored.action === "existing" &&
      stored.accountId === after?.accountId?.toLowerCase();
    try {
      if (input === null) throw new DecisionRefused("NOT_IN_CHECKS", 0);
      // A paired row is in the new reading.
      const eventRows =
        input.kind === "row-fields"
          ? new Map([[fileId, new Set([input.row])]])
          : input.kind === "fill-amount"
            ? new Map([[fileId, new Map(events.map((e) => [e.row, rowFacts(e)]))]])
            : input.kind === "row"
              ? new Map([[fileId, rowsOfEvents]])
              : undefined;
      const decision = checkDecision(
        input,
        // Once for the rest: the choices of a column are carried by then.
        input.kind === "fill-amount"
          ? files
          : (checked ??= new Map([...files].map(([id, r]) => [id, underFill(r, carried)]))),
        0,
        undefined,
        new Set(bound ? [fileId] : []),
        several,
        eventRows,
      );
      carried.push({
        ...d,
        slot: slotOf(input),
        decision: { ...decision, ...serverNotes(stored) } as Decided["decision"],
      });
    } catch (error) {
      if (!(error instanceof DecisionRefused)) throw error;
      lost.push(d);
    }
  }
  return { carried, lost: lostByKind(lost, before) };
}

interface Reading {
  readonly events: readonly StatementEvent[];
  readonly analysis: SealedParse["analysis"];
  readonly review: FileReview;
  readonly decisions: readonly Decided[];
}

/** The rows of a reading with their states under its decisions (the review's own rule, `reviewRows`). */
function sidesOf(r: Reading, currencies?: AccountCurrencies): Map<number, ReparseRowSide> {
  const review = reviewUnderChoice(r.review, r.decisions);
  const plan = readiness([review], r.decisions).files[0]!;
  const events = eventsInAccountCurrency(r.events, r.review, r.decisions, r.analysis);
  const rows = new Map(
    reviewRows(events, r.analysis, review, r.decisions, plan, currencies).map((x) => [x.row, x]),
  );
  const names = new Map(r.review.checks.accounts?.accounts.map((a) => [a.key, a.name]));
  return new Map(
    events.map((e) => [
      e.row,
      {
        row: e.row,
        date: e.date,
        amount: e.legs[0]?.amount ?? null,
        currency: e.currency,
        description: masked(e.description),
        counterparty: masked(e.counterparty),
        account: e.account === undefined ? null : masked(names.get(e.account) ?? null),
        state: rows.get(e.row)?.state ?? "ok",
        issue: rows.get(e.row)?.issue ?? null,
        issueDetail: rows.get(e.row)?.issueDetail ?? null,
      },
    ]),
  );
}

/** How many rows one line of the file is numbered as: the wide format gives each account column a number of its own. */
const perLine = ({ checks }: FileReview): number =>
  checks.accounts?.source === "wide" ? checks.accounts.accounts.length : 1;

/**
 * The rows of the file that one reading «removes» and the other «adds» under the same number — the person sees one row
 * that changed. Only a row that gives one operation in each reading. For the preview alone: decisions follow `matchRows`.
 */
function rereadRows(
  before: Reading["events"],
  after: Reading["events"],
  match: RowMatch,
): ReadonlySet<number> {
  const times = (events: Reading["events"]) =>
    events.reduce((n, e) => n.set(e.row, (n.get(e.row) ?? 0) + 1), new Map<number, number>());
  const [was, is] = [times(before), times(after)];
  const removed = new Set(match.removed);
  return new Set(match.added.filter((row) => removed.has(row) && was.get(row) === 1 && is.get(row) === 1));
}

const same = (a: ReparseRowSide, b: ReparseRowSide): boolean =>
  a.date === b.date &&
  a.amount === b.amount &&
  a.currency === b.currency &&
  a.description === b.description &&
  a.counterparty === b.counterparty &&
  a.state === b.state &&
  // A row that stays «помилка» for another reason says so (the issue is shown for that state only).
  (a.state !== "error" || (a.issue === b.issue && a.issueDetail === b.issueDetail));

/**
 * The rows as the apply would take them (sign, chosen reading, fee, the account's currency; a row of a skipped account,
 * of no listed account or «Невдала» is left out), and the account each goes to: null — left out, undefined — not chosen.
 */
function appliedSides(r: Reading, currencies: AccountCurrencies) {
  const sides = sidesOf(r, currencies);
  const goesTo = new Map<number, string | null | undefined>();
  const review = reviewUnderChoice(r.review, r.decisions);
  const plan = readiness([r.review], r.decisions).files[0]!;
  const listed = r.review.checks.accounts?.accounts;
  const flipped = new Set(plan.flipped);
  const readings = new Map(plan.readings.map((x) => [x.row, x.value]));
  for (const e of eventsInAccountCurrency(r.events, r.review, r.decisions, r.analysis)) {
    const side = sides.get(e.row)!;
    const to = plan.accounts
      ? e.account === undefined
        ? null
        : plan.accounts.find((a) => a.key === e.account)?.accountId
      : (plan.ownAccountId ?? r.review.accountId ?? undefined);
    goesTo.set(e.row, to);
    const leg = e.legs.length === 1 ? e.legs[0]! : null;
    let amount = side.amount;
    if (leg)
      try {
        const moved = movementOf(e, leg.amount, flipped.has(e.row), readings.get(e.row));
        if (!moved.equals(leg.amount)) amount = moved.toFixed();
      } catch {
        // A text that is no number stays as read: the row is «помилка».
      }
    // The account the row goes to lends its currency, as in the apply; none chosen yet — the file's account does.
    const lent = to
      ? currencyFor(currencies, review.batchFileId, to, review.accountCurrency)
      : (listed?.find((a) => a.key === e.account)?.currency ?? review.accountCurrency);
    sides.set(e.row, {
      ...side,
      amount,
      currency: leg?.currency ?? e.currency ?? lentCurrency(e, lent),
      state: to === null || e.bankStatus === "failed" ? "excluded" : side.state,
    });
  }
  return { sides, goesTo };
}

/**
 * FR 8, AC3: the old reading against the new — the rows before and after, changed (present in both, a field or the
 * state differs), added, removed, the decisions at risk, and up to 200 row changes in the order of the file. Pure.
 */
export function reparseDiff(
  before: Reading,
  after: Omit<Reading, "decisions">,
  files: ReadonlyMap<string, FileReview>,
  sameNumbers = false,
): ReparseDiff & { readonly carried: readonly Decided[] } {
  const match = matchRows(before.events.map(identityOf), after.events.map(identityOf));
  const pairs = new Map(match.pairs.map((p) => [p.before, p.after]));
  const { decisions, review } = before;
  const { carried, lost } = carryDecisions(decisions, review, pairs, files, after.events, sameNumbers);
  const { sides: old, goesTo: went } = appliedSides(
    before,
    accountCurrencies([...files.values(), before.review], before.decisions),
  );
  // The carried decisions are this file's and the batch's. A row may go to an account another file of the batch makes
  // (FR 21), so that file's decisions and currency choice are read too, as the apply reads them.
  const kept = [
    ...before.decisions.filter((d) => d.fileId !== null && d.fileId !== before.review.batchFileId),
    ...carried,
  ];
  const { sides: now, goesTo: goes } = appliedSides(
    { ...after, decisions: kept },
    accountCurrencies([...files.values()], kept),
  );
  const changes: ReparseChange[] = [];
  // Both readings have accounts: a row now in another one (or in none) goes elsewhere, and the person sees it.
  const listed = before.review.checks.accounts !== undefined && after.review.checks.accounts !== undefined;
  for (const p of match.pairs) {
    const [b, a] = [old.get(p.before)!, now.get(p.after)!];
    // With accounts in one reading only, the names say nothing: the row is listed when it now goes to another account.
    const to = goes.get(p.after);
    const moved = listed ? b.account !== a.account : typeof to === "string" && to !== went.get(p.before);
    if (!same(b, a) || moved) changes.push({ change: "changed", before: b, after: a });
  }
  // The numbers of two readings name the same lines only when both number them alike.
  const reread =
    perLine(before.review) === perLine(after.review)
      ? rereadRows(before.events, after.events, match)
      : new Set<number>();
  for (const row of reread) changes.push({ change: "changed", before: old.get(row)!, after: now.get(row)! });
  const changed = changes.length;
  const added = match.added.filter((row) => !reread.has(row));
  const removed = match.removed.filter((row) => !reread.has(row));
  const errorsFixed = [...match.pairs, ...[...reread].map((row) => ({ before: row, after: row }))].filter(
    (p) => old.get(p.before)!.state === "error" && !["error", "excluded"].includes(now.get(p.after)!.state),
  ).length;
  for (const row of added) changes.push({ change: "added", before: null, after: now.get(row)! });
  for (const row of removed) changes.push({ change: "removed", before: old.get(row)!, after: null });
  const at = (c: ReparseChange) => (c.after ?? c.before)!.row;
  changes.sort((x, y) => at(x) - at(y) || (x.after ? 0 : 1) - (y.after ? 0 : 1));
  return {
    rowsBefore: before.events.length,
    rowsAfter: after.events.length,
    changed,
    added: added.length,
    removed: removed.length,
    decisionsCarried: carried.length,
    decisionsAtRisk: lost.reduce((n, l) => n + l.count, 0),
    decisionsLost: lost,
    errorsFixed,
    errorsAfter: [...now.values()].filter((s) => s.state === "error").length,
    changes: changes.slice(0, REPARSE_CHANGES_LISTED),
    more: changes.length > REPARSE_CHANGES_LISTED,
    carried,
  };
}

/** The diff as answered: the carried decisions stay inside. */
const withoutCarried = (d: ReparseDiff & { readonly carried: readonly Decided[] }): ReparseDiff => ({
  rowsBefore: d.rowsBefore,
  rowsAfter: d.rowsAfter,
  changed: d.changed,
  added: d.added,
  removed: d.removed,
  decisionsCarried: d.decisionsCarried,
  decisionsAtRisk: d.decisionsAtRisk,
  decisionsLost: d.decisionsLost,
  errorsFixed: d.errorsFixed,
  errorsAfter: d.errorsAfter,
  changes: d.changes,
  more: d.more,
});

// ——— The batch's side ———

export interface ReparseContext {
  readonly deps: BatchesDeps & { readonly engineVersion: string };
  /** A transaction of the caller's space. */
  readonly run: <T>(work: (tx: ParseBatchesTx) => Promise<T>) => Promise<T>;
  readonly open: (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>;
  readonly ports: ParsePorts;
  readonly householdId: string;
  /** #624, #803: the space's re-parses bounded (`createReparseGate`). */
  readonly gate: ReparseGate;
}

/**
 * The work of one re-parse, admitted by the gate before the sealed rows are opened or the original is read. Its reads
 * share one budget of worker time (`budgeted`), over all the `files` it may read.
 */
async function gated<T>(
  ctx: ReparseContext,
  work: (ctx: ReparseContext) => Promise<T>,
  files = 1,
): Promise<T> {
  const counted = await ctx.run((tx) => tx.parsesInLastHour());
  const leave = ctx.gate.enter(ctx.householdId, counted, files);
  try {
    return await work({ ...ctx, ports: budgeted(ctx.ports) });
  } finally {
    leave();
  }
}

interface Current {
  readonly parse: FileParse;
  readonly uploadedAt: Date;
  readonly storedFileId: string;
  readonly format: string | null;
  readonly sealed: SealedParse;
}

/** The file's stored parse, nothing of it opened: 404 for a file not of the batch, «Партію вже застосовано», 409 for another state. */
async function storedParse(tx: ParseBatchesTx, batchId: string, batchFileId: string) {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  const file = (await tx.files(batchId)).find((f) => f.id === batchFileId);
  const parse = (await tx.parses(batchId, batchFileId)).find((p) => p.batchFileId === batchFileId);
  if (!file?.fileId) throw new BatchNotFoundError();
  if (batch.state === "applied" || batch.state === "rolled-back") throw new BatchAppliedError();
  if (!DECIDING.has(batch.state) || parse?.state !== "parsed" || !parse.rowsSealed)
    throw new BatchStateErrorFor(batch.state);
  return { batch, file, storedFileId: file.fileId, parse, rowsSealed: parse.rowsSealed };
}

/** The file's parse as it is, opened; refused as `storedParse` refuses. */
async function current(
  tx: ParseBatchesTx,
  open: ReparseContext["open"],
  batchId: string,
  batchFileId: string,
  /** The reading asked for is the new engine's: the file must have one, and otherwise must not. */
  engine = false,
): Promise<Current & { readonly state: BatchState }> {
  const { batch, file, storedFileId, parse, rowsSealed } = await storedParse(tx, batchId, batchFileId);
  const plain = await open(parsePurpose(parse.batchFileId, parse.parseId), rowsSealed);
  const sealed = JSON.parse(new TextDecoder().decode(plain)) as SealedParse;
  // ENG-08@engine FR 16: reading it again here would be the old engine's, with other sums shown as the file's own.
  if (Boolean(sealed.engine) !== engine) throw new BatchStateErrorFor(batch.state);
  return {
    state: batch.state,
    parse,
    storedFileId,
    format: file.format,
    uploadedAt: file.createdAt,
    sealed,
  };
}

interface NewReading {
  readonly parsed: StatementParse;
  readonly account: ParseAccount | null;
  readonly recipeFormat: ReparsePreview["recipeFormat"];
  readonly readOptions: ReadOptions;
  /** The new engine's reading the rows are made from. */
  readonly engine?: EngineReading;
  /** ENG-09@engine FR 3: what memory offers for its open fields. */
  readonly remembered?: readonly RememberedTable[];
}

/** The stored original read with the recipe for the file's account (the file keeps its account). */
async function readAgain(ctx: ReparseContext, cur: Current, choice: Reread): Promise<NewReading> {
  if (!readsAsStatement(cur.format)) throw new ParseRefused("FORMAT_NOT_PARSED");
  const bytes = await ctx.ports.original(ctx.householdId, cur.storedFileId);
  if (!bytes) throw new ParseRefused("FILE_MISSING");
  const account = cur.parse.accountId ? await ctx.ports.account(ctx.householdId, cur.parse.accountId) : null;
  const statement = statementOptionsFor(
    ctx.deps,
    ctx.ports,
    account,
    cur.parse.asStatement ?? false,
    (await ctx.ports.legacyCurrencies?.(ctx.householdId)) ?? false,
  );
  if (choice.kind === "answers") return readAnswered(ctx, cur, bytes, account, statement, choice);
  const recipe: ParseRecipe =
    choice.kind === "template"
      ? choice.recipe
      : { ...choice.recipe, id: "editor", version: 0, fingerprint: null, binding: null };
  const parsed = await withRecipe(ctx.ports, ctx.householdId, bytes, statement, recipe);
  if (parsed.events.events.length === 0) throw new ParseRefused("NO_TRANSACTIONS");
  const fp = parsed.reading.format?.fingerprint ?? null;
  const expected = choice.kind === "template" ? choice.recipe.fingerprint : null;
  return {
    parsed,
    account,
    readOptions: { ...recipe.options, ...chosenBy(parsed.reading) },
    recipeFormat: expected === null || fp === null ? "unknown" : fp === expected ? "match" : "changed",
  };
}

/** The new engine's reading with these answers, beside the old one with the recipe the file was read with. */
async function readAnswered(
  ctx: ReparseContext,
  cur: Current,
  bytes: Uint8Array,
  account: ParseAccount | null,
  statement: Parameters<typeof withRecipe>[3],
  { answers, decisions }: AnswersChoice,
): Promise<NewReading> {
  const { ports, householdId } = ctx;
  const used = cur.parse.usedRecipeId ? await ports.recipe(householdId, cur.parse.usedRecipeId) : null;
  const previous = {
    previousStatement: (id: string, batchId: string) => ctx.run((tx) => tx.previousStatement(id, batchId)),
    decisions: async (batchId: string) => decisions ?? ctx.run((tx) => tx.decisions(batchId)),
  };
  const file = {
    householdId,
    batchId: cur.parse.batchId,
    fileId: cur.parse.batchFileId,
    bytes,
    uploadedAt: cur.uploadedAt,
    accountId: account ? cur.parse.accountId : null,
    account,
    picked: cur.sealed.picked,
    debt: account !== null && READ_BY_KIND.has(account.kind),
    // ENG-09@engine FR 5: the version of memory the batch already holds stays.
    remembered: cur.sealed.remembered,
    // The route answers in the person's time: one more reading for hints at most.
    hintReads: 1,
  };
  // FR 5: with no recipe one turn of the worker reads both; a recipe may hold an account binding, opened for its own.
  let read: { readonly old: StatementParse; readonly answer: EngineAnswer | null } | null = used
    ? null
    : await readBothAnew(previous, ports, file, statement, answers);
  if (!read) {
    const old = used
      ? await withRecipe(ports, householdId, bytes, statement, used)
      : await ports.parse(householdId, bytes, {}, statement, null);
    read = { old, answer: await readAnew(previous, ports, { ...file, old }, async () => answers) };
  }
  const { answer } = read;
  // The port went off since it was asked.
  if (!answer) throw new BatchStateErrorFor("processing");
  if ("refusal" in answer) throw new ParseRefused(answer.refusal);
  const { parsed, engine } = answer.made;
  // IMP-15@engine: no operations is what «Не імпортувати» of every account means.
  if (parsed.events.events.length === 0 && !parsed.checks.engine?.skipped)
    throw new ParseRefused("NO_TRANSACTIONS");
  return {
    parsed,
    engine,
    ...(answer.remembered ? { remembered: answer.remembered } : {}),
    account,
    readOptions: { ...used?.options, ...chosenBy(parsed.reading) },
    recipeFormat: "unknown",
  };
}

/** The new reading's checks as recorded (masked, the detected account matched among the space's accounts). */
async function checksOf(ctx: ReparseContext, parsed: StatementParse, batchId: string) {
  const institutions = ctx.ports.institutions?.() ?? [];
  const candidates = ctx.ports.candidates ? await ctx.ports.candidates(ctx.householdId) : null;
  const detected = checkedDetected(parsed.checks, institutions);
  const match = candidates ? accountFor(detected, candidates) : null;
  const reissued = candidates ? reissuedFor(detected, candidates) : [];
  const checks = await withPreviousAccounts(
    ctx.ports,
    ctx.householdId,
    withAccountBalances(withMatch(parsed.checks, institutions, match, reissued), parsed.events.events),
    parsed.events.events,
    candidates,
  );
  return withAccountEvidence(ctx.ports, ctx.householdId, checks, parsed.events.events, candidates, (ids) =>
    ctx.run((tx) => tx.statementEnds(ids, batchId)),
  );
}

/** The file's account came from its own decision on «Рахунки» (IMP-08 FR 7: a card or a loan it was read again for). */
const boundByDecision = (accountId: string | null, fileId: string, decisions: readonly Decided[]): boolean =>
  accountId !== null &&
  decisions.some(
    ({ decision: d }) =>
      d.kind === "file-account" &&
      d.fileId === fileId &&
      d.account === OWN_ACCOUNT &&
      d.action === "existing" &&
      d.accountId?.toLowerCase() === accountId.toLowerCase(),
  );

/** The file's own choice of an account still holds in the new reading, by the very rule it is carried with. */
function keepsOwn(
  reviews: readonly FileReview[],
  review: FileReview,
  checks: StatementChecks,
  decisions: readonly Decided[],
): boolean {
  if (!matchAccounts(review.checks, checks).own) return false;
  const slot = `file-account:${review.batchFileId}:${OWN_ACCOUNT}`;
  const own = decisions.filter((d) => d.slot === slot);
  const after: FileReview = { ...review, checks: maskedChecks(checks) };
  return carryDecisions(own, review, new Map(), filesWith(reviews, after)).lost.length === 0;
}

/**
 * The new reading with its checks and account: none for a file bound by its own decision that the reading does not keep.
 * ENG-08@engine FR 4: «Створити рахунок» was said of a file of one account. Read as several, the file loses that decision,
 * so it is read without what it says, and `untold` is the decisions it was read under.
 */
async function readFor(
  ctx: ReparseContext,
  cur: Current,
  choice: Reread,
  review: FileReview,
  reviews: readonly FileReview[],
  decisions: readonly Decided[],
  batchId: string,
) {
  const { accountId, batchFileId } = cur.parse;
  const next: NewReading & { readonly untold?: readonly Decided[] } = await readAgain(ctx, cur, choice);
  const checks = await checksOf(ctx, next.parsed, batchId);
  if (
    choice.kind === "answers" &&
    !choice.decisions &&
    accountId === null &&
    checks.accounts !== undefined &&
    holdsOf(batchFileId, null, false, decisions) !== null
  ) {
    const untold = decisions.filter((d) => d.slot !== `file-account:${batchFileId}:${OWN_ACCOUNT}`);
    const free = await readAgain(ctx, cur, { ...choice, decisions: untold });
    return { ...free, checks: await checksOf(ctx, free.parsed, batchId), accountId, untold };
  }
  if (!boundByDecision(accountId, batchFileId, decisions) || keepsOwn(reviews, review, checks, decisions))
    return { ...next, checks, accountId };
  const free = await readAgain(ctx, { ...cur, parse: { ...cur.parse, accountId: null } }, choice);
  return { ...free, checks: await checksOf(ctx, free.parsed, batchId), accountId: null };
}

/** The account and its currency stay as recorded: a file of no account keeps the currency only of a choice still kept. */
const keepsCurrency = (
  reviews: readonly FileReview[],
  review: FileReview,
  accountId: string | null,
  checks: StatementChecks,
  decisions: readonly Decided[],
): boolean =>
  accountId === review.accountId && (accountId !== null || keepsOwn(reviews, review, checks, decisions));

const filesWith = (reviews: readonly FileReview[], review: FileReview) =>
  new Map(
    [...reviews.filter((r) => r.batchFileId !== review.batchFileId), review].map((r) => [r.batchFileId, r]),
  );

/** FR 8, AC3: what the re-parse would change. Nothing is written or locked; the template's use is not counted. */
export async function previewReparse(
  ctx: ReparseContext,
  batchId: string,
  batchFileId: string,
  choice: ReparseRecipe,
): Promise<ReparsePreview> {
  return gated(ctx, (own) => previewGated(own, batchId, batchFileId, choice));
}

async function previewGated(
  ctx: ReparseContext,
  batchId: string,
  batchFileId: string,
  choice: ReparseRecipe,
): Promise<ReparsePreview> {
  const before = await ctx.run(async (tx) => {
    const cur = await current(tx, ctx.open, batchId, batchFileId);
    return { cur, reviews: await tx.reviews(batchId), decisions: await tx.decisions(batchId) };
  });
  const review = before.reviews.find((r) => r.batchFileId === batchFileId);
  if (!review) throw new BatchStateErrorFor("processing");
  const next = await readFor(ctx, before.cur, choice, review, before.reviews, before.decisions, batchId);
  const afterReview: FileReview = {
    ...review,
    accountId: next.accountId,
    accountCurrency: keepsCurrency(before.reviews, review, next.accountId, next.checks, before.decisions)
      ? review.accountCurrency
      : null,
    checks: maskedChecks(next.checks),
  };
  const diff = reparseDiff(
    {
      events: before.cur.sealed.events.events,
      analysis: before.cur.sealed.analysis,
      review,
      decisions: before.decisions,
    },
    { events: next.parsed.events.events, analysis: next.parsed.analysis, review: afterReview },
    filesWith(before.reviews, afterReview),
  );
  return {
    ...withoutCarried(diff),
    formatChanged: next.recipeFormat === "changed",
    recipeFormat: next.recipeFormat,
  };
}

/**
 * ENG-05@engine FR 10, AC 10: the preview of another account currency. A file the new engine read, and is told another
 * currency by the choice, is read again with it, under the re-parse gate; the rest show their stored rows. Nothing is
 * stored, and no transaction is open while the worker reads.
 */
export async function previewCurrencyChoice(
  given: ReparseContext,
  walletsOf: Parameters<typeof previewAccountCurrency>[2],
  batchId: string,
  input: Parameters<typeof previewAccountCurrency>[4],
): Promise<
  CurrencyPreview & {
    readonly reopened?: readonly AnswerField[];
    readonly decisionsLost?: readonly LostDecisions[];
  }
> {
  const shown = (tx: ParseBatchesTx, rereads?: ReadonlyMap<string, RereadRows>) =>
    previewAccountCurrency(tx, given.open, walletsOf, batchId, input, rereads);
  const ctx = { ...given, ports: await pinEngine(given.ports, given.householdId) };
  if (!ctx.ports.readEngine || !(await ctx.ports.newEngine(ctx.householdId))) return ctx.run(shown);
  // Every refusal of the choice and of the batch's state comes first, and which files would be read again is told from
  // what is stored in the clear: no reading is opened until the gate admits as many reads as there may be.
  const before = await ctx.run(async (tx) => {
    const {
      reviews,
      decisions,
      files: joined,
      chosen,
      next,
    } = await checkedChoice(tx, walletsOf, batchId, input);
    const files = [];
    for (const review of joined) {
      if (!review.checks.engine) continue;
      const { parse } = await storedParse(tx, batchId, review.batchFileId);
      files.push({ parse, review });
    }
    return { reviews, decisions, next, slot: slotOf(chosen), files };
  });
  const changed: ((typeof before.files)[number] & {
    readonly was: AccountTold;
    readonly now: AccountTold;
  })[] = [];
  for (const file of before.files) {
    const { accountId, batchFileId } = file.parse;
    const account = accountId ? await ctx.ports.account(ctx.householdId, accountId) : null;
    // The account stays, so only the currency chosen for it may be another.
    const told = (decisions: readonly Decided[]): AccountTold => ({
      currency: chosenCurrencyOf(batchFileId, account, decisions),
      holds: null,
    });
    const [was, now] = [told(before.decisions), told(before.next)];
    if (was.currency !== now.currency) changed.push({ ...file, was, now });
  }
  // Nothing is read again: nothing is charged to the hour.
  if (changed.length === 0) return ctx.run(shown);
  const readAll = async (ctx: ReparseContext) => {
    const rereads = new Map<string, RereadRows>();
    const reopened: AnswerField[] = [];
    const lost = new Map<string, Decided>();
    for (const { parse, review, was, now } of changed) {
      // One file's reading is opened at a time.
      const { cur, stored } = await ctx.run(async (tx) => ({
        cur: await current(tx, ctx.open, batchId, parse.batchFileId, true),
        stored: await storedAnswers(tx, ctx.ports, ctx.householdId, parse.batchFileId),
      }));
      if (cur.parse.parseId !== parse.parseId) throw new BatchStateErrorFor(cur.state);
      const read = (answers: EngineAnswers) =>
        readAgain(ctx, cur, { kind: "answers", answers, decisions: before.next });
      const asked = reopenedByAccount(stored, was, now);
      let next = await read(asked.answers);
      // The re-read may take another amount column: what was answered about the old one is asked again.
      const columns = reopenedByColumns(
        asked.answers,
        amountColumns(cur.sealed.engine!.tables),
        next.engine!.tables,
      );
      if (columns.dropped.length > 0) next = await read(columns.answers);
      reopened.push(...asked.dropped, ...columns.dropped);
      const after = { ...review, checks: maskedChecks(await checksOf(ctx, next.parsed, batchId)) };
      const events = next.parsed.events.events;
      const carry = carryReread(review, after, before.reviews, before.next, events, new Set([before.slot]));
      for (const d of carry.lost) lost.set(d.slot, d);
      rereads.set(parse.batchFileId, {
        events: next.parsed.events.events,
        analysis: next.parsed.analysis,
      });
    }
    const result = await ctx.run(async (tx) => {
      for (const { parse } of changed) {
        const now = await storedParse(tx, batchId, parse.batchFileId);
        if (now.parse.parseId !== parse.parseId) throw new BatchStateErrorFor(now.batch.state);
      }
      return shown(tx, rereads);
    });
    const decisionsLost = lostByKind([...lost.values()], changed[0]!.review);
    return { ...result, reopened, decisionsLost };
  };
  return gated(ctx, readAll, changed.length);
}

type CurrencyPreview = Awaited<ReturnType<typeof previewAccountCurrency>>;

/** IMP-09@PoC FR 6: rows of the live preview — as many as the raw table's window (default 200, at most 500). */
export const REPARSE_ROWS_LIMITS = { rows: 200, maxRows: 500, textChars: 200 } as const;

export interface ReparseRowsWindow {
  /** The first file row (1-based, as in the file) of the window. */
  readonly from: number;
  readonly rows: number;
}

/** A row of the live preview: its side of the reading and, IMP-09@main-flows AC1, the account its row belongs to. */
export type ReparseRowShown = Omit<ReparseRowSide, "issue" | "issueDetail">;

export interface ReparseRows {
  /** Rows the recipe reads in the whole file, and how many of them are in each state. */
  readonly rowCount: number;
  readonly states: Readonly<Record<ReviewRowState, number>>;
  readonly from: number;
  readonly rows: readonly ReparseRowShown[];
  /** More rows follow the window. */
  readonly more: boolean;
  /** IMP-06@main-flows FR 1: how each column is read — the engine's roles under the recipe's. */
  readonly columns: readonly ReadingColumn[];
  /** IMP-08@main-flows FR 3: the rows that are not read, with a few examples and their reasons. */
  readonly unread: UnreadRows;
}

/** A text of a row for the screen: blanked controls, the IBAN or card number masked, and only then cut. */
function shownText(raw: string | null): string | null {
  if (raw === null) return null;
  const clean = cellText(raw, Number.MAX_SAFE_INTEGER);
  const text = maskText(clean);
  const max = REPARSE_ROWS_LIMITS.textChars;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * IMP-09@PoC FR 6: how a window of the file is read with a recipe from the editor — the state, date, amount, currency and
 * description of each row. The stored original is read in the isolated parse worker under the re-parse's own gate; nothing
 * is written. The states are the reading's own, without the person's decisions (those are the preview's concern, FR 7).
 */
export async function previewReparseRows(
  ctx: ReparseContext,
  batchId: string,
  batchFileId: string,
  choice: ReparseRecipe,
  window: ReparseRowsWindow,
): Promise<ReparseRows> {
  if (!Number.isInteger(window.from) || window.from < 1) throw new Error("from is a positive integer");
  if (!Number.isInteger(window.rows) || window.rows < 1 || window.rows > REPARSE_ROWS_LIMITS.maxRows)
    throw new Error("rows out of range");
  return gated(ctx, async (ctx) => {
    const before = await ctx.run(async (tx) => ({
      cur: await current(tx, ctx.open, batchId, batchFileId),
      reviews: await tx.reviews(batchId),
    }));
    const review = before.reviews.find((r) => r.batchFileId === batchFileId);
    if (!review) throw new BatchStateErrorFor("processing");
    const next = await readAgain(ctx, before.cur, choice);
    const checked: FileReview = {
      ...review,
      checks: maskedChecks(await checksOf(ctx, next.parsed, batchId)),
    };
    const sides = sidesOf({
      events: next.parsed.events.events,
      analysis: next.parsed.analysis,
      review: checked,
      decisions: [],
    });
    const states = Object.fromEntries(REVIEW_ROW_STATES.map((s) => [s, 0])) as Record<ReviewRowState, number>;
    for (const side of sides.values()) states[side.state] += 1;
    const inWindow = [...next.parsed.events.events]
      .filter((e) => e.row >= window.from)
      .sort((a, b) => a.row - b.row);
    // IMP-09@main-flows AC1: the account of a row, by the file's accounts as this reading found them (a name or «…1234»).
    const names = new Map((checked.checks.accounts?.accounts ?? []).map((a) => [a.key, a.name]));
    return {
      rowCount: sides.size,
      states,
      from: window.from,
      rows: inWindow.slice(0, window.rows).map((e) => ({
        row: e.row,
        date: e.date,
        amount: e.legs[0]?.amount ?? null,
        currency: e.currency,
        description: shownText(e.description),
        counterparty: shownText(e.counterparty),
        account: e.account === undefined ? null : shownText(names.get(e.account) ?? null),
        state: sides.get(e.row)?.state ?? "ok",
      })),
      more: inWindow.length > window.rows,
      columns: readingColumns(
        next.parsed.analysis,
        (h) => (h === null ? null : shownText(h)),
        next.parsed.userCells,
      ),
      unread: unreadOf(next.parsed),
    };
  });
}

/** IMP-08@main-flows FR 3: the unread rows' count is the card's `inTable` less `parsed`, never derived a second time. */
function unreadOf(parsed: StatementParse): ReturnType<typeof unreadRows> {
  const out = unreadRows(parsed.analysis, parsed.events.events);
  const rows = parsed.checks.card?.rows;
  return rows === undefined ? out : { ...out, count: rows.inTable - rows.parsed };
}

export interface ReparseConfirmation {
  readonly confirmed: boolean;
  readonly formatChangeReviewed: boolean;
}

/**
 * FR 8–12, AC4–AC6: the re-parse written — the new reading sealed in the file's place, its checks recorded, the
 * decisions carried, the batch back to «розібрано» or «потребує перегляду»; one audit entry with ids, versions and
 * counts. A file parsed again meanwhile (another parse id) is a state conflict: preview again. The template's use is
 * counted once (FR 12).
 */
export async function applyReparse(
  ctx: ReparseContext,
  actorId: string,
  batchId: string,
  batchFileId: string,
  choice: ReparseRecipe,
  confirmation: ReparseConfirmation,
): Promise<Handed<ReparsePreview & { readonly state: BatchState }>> {
  if (!confirmation.confirmed) throw new ReparseNotConfirmed("confirmed");
  return gated(ctx, (own) => applyGated(own, actorId, batchId, batchFileId, choice, confirmation));
}

async function applyGated(
  ctx: ReparseContext,
  actorId: string,
  batchId: string,
  batchFileId: string,
  choice: ReparseRecipe,
  confirmation: ReparseConfirmation,
): Promise<Handed<ReparsePreview & { readonly state: BatchState }>> {
  const { cur, all, made } = await ctx.run(async (tx) => ({
    cur: await current(tx, ctx.open, batchId, batchFileId),
    all: await tx.reviews(batchId),
    made: await tx.decisions(batchId),
  }));
  const read = all.find((r) => r.batchFileId === batchFileId);
  if (!read) throw new BatchStateErrorFor("processing");
  const next = await readFor(ctx, cur, choice, read, all, made, batchId);
  if (next.recipeFormat === "changed" && !confirmation.formatChangeReviewed)
    throw new ReparseNotConfirmed("formatChangeReviewed");
  const template = choice.kind === "template" ? choice.recipe : null;
  const written = await writeReading(ctx, actorId, batchId, batchFileId, cur, next, template);
  // FR 12: the template's use, in import-recipes' own transaction; once for this parse id.
  if (template) await ctx.ports.recordUse(ctx.householdId, template.id, written.parseId, ctx.deps.now());
  return {
    result: {
      ...written.result,
      formatChanged: next.recipeFormat === "changed",
      recipeFormat: next.recipeFormat,
    },
    handOffs: written.handOffs,
  };
}

/** The answers of a re-reading, written with it, and the audit's entry about them instead of the recipe's. */
interface AnsweredWrite {
  readonly stored: EngineAnswers;
  readonly answers: EngineAnswers;
  readonly reopened: readonly AnswerField[];
}

/** The new reading in the file's place, in one transaction under the batch's lock. */
async function writeReading(
  ctx: ReparseContext,
  actorId: string,
  batchId: string,
  batchFileId: string,
  cur: Current,
  next: Awaited<ReturnType<typeof readFor>>,
  template: ParseRecipe | null,
  answered?: AnsweredWrite,
) {
  const checks = next.checks;
  const parseId = ctx.deps.newId();
  const sealedParse: SealedParse = {
    v: 1,
    reading: next.parsed.reading,
    analysis: next.parsed.analysis,
    events: next.parsed.events,
    readOptions: next.readOptions,
    ...(next.engine ? { engine: next.engine } : {}),
    ...(next.remembered ? { remembered: next.remembered } : {}),
    ...(cur.sealed.picked && next.accountId !== null ? { picked: true as const } : {}),
  };
  const plain = sealedRowsOf(sealedParse);
  if (plain === null) throw new ParseRefused(ROWS_TOO_LARGE);
  const rowsSealed = await ctx.ports.seal(ctx.householdId, parsePurpose(batchFileId, parseId), plain);
  const answersSealed =
    answered &&
    (await ctx.ports.seal(
      ctx.householdId,
      engineAnswersPurpose(batchFileId),
      answersPlain(answered.answers),
    ));

  const written = await ctx.run(async (tx) => {
    const batch = await tx.lockBatch(batchId);
    if (!batch) throw new BatchNotFoundError();
    if (batch.state === "applied" || batch.state === "rolled-back") throw new BatchAppliedError();
    if (!DECIDING.has(batch.state)) throw new BatchStateErrorFor(batch.state);
    const locked = await tx.lockParse(batchFileId);
    // The rows the diff is made against are the ones previewed: a parse since then is another reading.
    if (!locked || locked.parseId !== cur.parse.parseId) throw new BatchStateErrorFor(batch.state);
    const reviews = await tx.reviews(batchId);
    const review = reviews.find((r) => r.batchFileId === batchFileId);
    if (!review) throw new BatchStateErrorFor(batch.state);
    const decisions = await tx.decisions(batchId);
    const at = ctx.deps.now();
    await tx.upsertParse({
      ...locked,
      accountId: next.accountId,
      parseId,
      // Another reading with new answers is of the same recipe: what the file was read with stays told.
      ...(!answered && {
        recipeId: template?.id ?? null,
        usedRecipeId: template?.id ?? null,
        usedRecipeVersion: template?.version ?? null,
        recipeFormat: template ? next.recipeFormat : null,
        similar: null,
      }),
      profileSetVersion: PARSE_PROFILE_SET_VERSION,
      state: "parsed",
      refusalCode: null,
      engineVersion: next.engine?.engineVersion ?? ctx.deps.engineVersion,
      rowsSealed,
      rowCount: next.parsed.events.events.length,
      requestedBy: actorId,
      requestedAt: at,
      parsedAt: at,
    });
    if (answersSealed) await tx.saveEngineAnswers(batchId, batchFileId, answersSealed, at);
    await tx.updateBatch(batchId, move(batch.state, "processing"), at);
    const account = next.account;
    // A choice that is not kept: `recordChecks` must not keep it, nor take the file's currency from it.
    if (!keepsCurrency(reviews, review, next.accountId, checks, decisions))
      await tx.dropDecisions(batchId, batchFileId);
    const recorded = await recordChecks(ctx.deps, tx, {
      actorId,
      batchId,
      batchFileId,
      account: {
        id: next.accountId,
        currency: account && account.currencies.length === 1 ? account.currencies[0]! : null,
      },
      checks,
    });
    const diff = reparseDiff(
      { events: cur.sealed.events.events, analysis: cur.sealed.analysis, review, decisions },
      { events: next.parsed.events.events, analysis: next.parsed.analysis, review: recorded.result },
      filesWith(reviews, recorded.result),
      // Records are cut by the encoding and the delimiter alone: without a change of them the numbers hold. The
      // delimiter is the one each reading used: any answer may settle it where the file leaves it open.
      answered !== undefined &&
        answered.stored.encoding === answered.answers.encoding &&
        cur.sealed.engine?.delimiter === next.engine?.delimiter &&
        // A draft of the earlier numbering of a workbook names other rows by the same numbers.
        cur.sealed.engine?.numbering === next.engine?.numbering,
    );
    // What the preview said is what stays: `recordChecks` keeps the own-account choice on a rule of its own (IMP-08).
    await tx.dropDecisions(batchId, batchFileId);
    for (const d of diff.carried) await tx.upsertDecision(batchId, d);
    await splitDisproved(tx, batchId, reviews, recorded.result, decisions);
    const finished = await finishBatch(ctx.deps, tx, batchId, actorId);
    const moved = await tx.findBatch(batchId);
    const changeId = ctx.deps.newId();
    // FR 12: ids, versions and counts — never the recipe's text or a row's content.
    const entry: BatchHandOff = {
      changeId,
      entityId: batchId,
      actorAccountId: actorId,
      action: "update",
      changes: answered
        ? [...auditedAnswers(answered.stored, answered.answers, answered.reopened)]
        : [
            // The recipe as «<id>@<version>» (none before: null; a recipe from the editor: «editor»).
            {
              field: "files.reparse",
              before: cur.parse.usedRecipeId
                ? `${cur.parse.usedRecipeId}@${cur.parse.usedRecipeVersion ?? "?"}`
                : null,
              after: template ? `${template.id}@${template.version}` : "editor",
            },
            { field: "files.reparse.rows", before: String(diff.rowsBefore), after: String(diff.rowsAfter) },
            {
              field: "files.reparse.changes",
              before: null,
              after: `changed=${diff.changed},added=${diff.added},removed=${diff.removed}`,
            },
            {
              field: "files.reparse.decisions",
              before: null,
              after: `carried=${diff.decisionsCarried},dropped=${diff.decisionsAtRisk}`,
            },
          ],
    };
    // ENG-05@engine FR 10: what the new reading takes from the person is told, whichever engine wrote the reading before.
    const ofFile = (d: Decided) => d.fileId === null || d.fileId === batchFileId;
    const lost =
      review.checks.engine || recorded.result.checks.engine
        ? removedByKind(decisions.filter(ofFile), diff.carried.filter(ofFile))
        : [];
    const told = { ...entry, changes: [...entry.changes, ...lostChanges(lost)] };
    await tx.enqueueHandOff(told);
    return {
      result: { ...withoutCarried(diff), state: moved!.state },
      handOffs: [...recorded.handOffs, ...finished, told],
    };
  });
  return { ...written, parseId };
}

/** A change of the person's answers, made against one parse of the file. */
export interface AnswersRequest extends AnswersChange {
  readonly parseId: string;
}

export interface AnswersResult extends ReparsePreview {
  readonly state: BatchState;
  readonly parseId: string;
  readonly reopened: readonly AnswerField[];
}

/** After so many readings an answer still refused is given up. */
const ANSWER_READS = 4;

/**
 * ENG-08@engine FR 5–7, FR 13: the person's answers kept with the file, and the file read again with them at once — the
 * re-parse's own carrying of decisions, checks and batch state, under its gate. An answer the reading cannot use is taken
 * out and the file read without it: what is kept is what the reading used. A refusal writes nothing.
 */
export async function applyAnswers(
  ctx: ReparseContext,
  actorId: string,
  batchId: string,
  batchFileId: string,
  request: AnswersRequest,
): Promise<Handed<AnswersResult>> {
  const misshaped: EngineRejected[] = [];
  const set = shapedAnswers(request.set ?? {}, misshaped);
  if (misshaped.length > 0)
    throw new AnswersRefused(misshaped.map((r) => ({ path: `set.${r.field}`, issue: r.code })));
  // ENG-06@engine FR 9: that a sum was calculated, and at which day's rate, only the app says.
  if (Object.values(set.tables ?? {}).some((t) => t.debited?.some((row) => row.rateDate !== undefined)))
    throw new AnswersRefused([{ path: "set.tables", issue: "ANSWER_INVALID" }]);
  const change: AnswersChange = { set, ...(request.clear && { clear: request.clear }) };
  return gated(ctx, (own) => answerGated(own, actorId, batchId, batchFileId, request.parseId, change));
}

async function answerGated(
  given: ReparseContext,
  actorId: string,
  batchId: string,
  batchFileId: string,
  parseId: string,
  change: AnswersChange,
): Promise<Handed<AnswersResult>> {
  // ENG-08@engine FR 16: the flag asked once for the whole answer.
  const ctx = { ...given, ports: await pinEngine(given.ports, given.householdId) };
  const before = await ctx.run(async (tx) => {
    const cur = await current(tx, ctx.open, batchId, batchFileId, true);
    if (!ctx.ports.readEngine) throw new BatchStateErrorFor(cur.state);
    // ENG-08@engine FR 16: the reading is the new engine's, and the space has left it.
    if (!(await ctx.ports.newEngine?.(ctx.householdId))) throw new ReadAgainRequired(cur.state);
    if (cur.parse.parseId !== parseId) throw new BatchStateErrorFor(cur.state);
    return {
      cur,
      reviews: await tx.reviews(batchId),
      decisions: await tx.decisions(batchId),
      stored: await storedAnswers(tx, ctx.ports, ctx.householdId, batchFileId),
    };
  });
  const { cur, reviews, decisions, stored } = before;
  const review = reviews.find((r) => r.batchFileId === batchFileId);
  if (!review) throw new BatchStateErrorFor("processing");
  // FR 6: an account that owns a block is one of the space's own.
  for (const owner of new Set(Object.values(change.set?.accounts?.owners ?? {})))
    if (owner !== "skip" && !(await ctx.ports.account(ctx.householdId, owner)))
      throw new AnswersRefused([{ path: "set.accounts.owners", issue: "UNKNOWN_ACCOUNT" }]);

  const asked = withAnswer(stored, change);
  let answers = asked.answers;
  const reopened = [...asked.reopened];
  if (auditedAnswers(stored, answers, reopened).length === 0) {
    const same = {
      events: cur.sealed.events.events,
      analysis: cur.sealed.analysis,
      review,
      decisions,
    };
    return {
      result: {
        ...withoutCarried(reparseDiff(same, same, filesWith(reviews, review))),
        formatChanged: false,
        recipeFormat: "unknown",
        state: cur.state,
        parseId,
        reopened,
      },
      handOffs: [],
    };
  }
  const tooLarge = () => new AnswersRefused([{ path: "set", issue: "TOO_LARGE" }]);
  const lost: EngineRejected[] = [];
  shapedAnswers(answers, lost);
  if (lost.length > 0 || answersPlain(answers).length > ANSWERS_MAX_BYTES) throw tooLarge();

  // FR 7: a table whose columns the request itself names keeps what it says about them.
  const columns = amountColumns(cur.sealed.engine!.tables).filter(
    ({ table }) => !change.set?.tables?.[table]?.roles,
  );
  const otherBlocks =
    stored.accounts?.split !== answers.accounts?.split ||
    stored.encoding !== answers.encoding ||
    stored.delimiter !== answers.delimiter;
  let next: Awaited<ReturnType<typeof readFor>>;
  let untold: readonly Decided[] | undefined;
  for (let reads = 1; ; reads++) {
    const choice = { kind: "answers" as const, answers, ...(untold && { decisions: untold }) };
    next = await readFor(ctx, cur, choice, review, reviews, decisions, batchId);
    if (next.untold) {
      // What was answered on the word of the choice that is gone is asked again, as when the person takes it back.
      untold = next.untold;
      const told = { currency: null, holds: "money" as const };
      const left = reopenedByAccount(answers, told, { ...told, holds: null });
      if (left.dropped.length > 0) {
        answers = left.answers;
        reopened.push(...left.dropped);
        continue;
      }
    }
    const rejected = next.engine!.rejected;
    // An encoding or a delimiter the file does not read in is a refusal, never dropped: the tables went with it.
    if (rejected.some((r) => (r.field === "encoding" || r.field === "delimiter") && change.set?.[r.field]))
      throw new ParseRefused("CORRUPTED");
    // ENG-07@engine FR 12: a balance sent now that cannot be used is refused with its reason, and nothing is written.
    const refused = change.set?.balance && rejected.find((r) => r.field === "balance");
    if (refused) throw new AnswersRefused([{ path: "set.balance", issue: refused.code }]);
    const unused = without(answers, rejected);
    const byColumns =
      unused.dropped.length > 0 ? unused : reopenedByColumns(answers, columns, next.engine!.tables);
    // With another split, encoding or delimiter the kept owners are gone already: those given are of the new blocks.
    const left =
      byColumns.dropped.length > 0 || otherBlocks
        ? byColumns
        : reopenedByBlocks(answers, cur.sealed.engine!, next.engine!);
    if (left.dropped.length === 0) break;
    if (reads === ANSWER_READS) throw new ParseRefused("CORRUPTED");
    answers = left.answers;
    reopened.push(...left.dropped);
  }
  const written = await writeReading(ctx, actorId, batchId, batchFileId, cur, next, null, {
    stored,
    answers,
    reopened,
  });
  return {
    result: {
      ...written.result,
      formatChanged: false,
      recipeFormat: "unknown",
      parseId: written.parseId,
      reopened,
    },
    handOffs: written.handOffs,
  };
}
