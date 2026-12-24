import { rowFacts } from "./typed-fields.ts";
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
  maskNumbers,
  matchRows,
  type RowMatch,
  move,
  type BatchState,
  type IdentityRow,
} from "../domain/index.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import { judgeFiles } from "./account-join.ts";
import { lentCurrency, movementOf, type RowIssue, type RowIssueDetail } from "./apply.ts";
import { matchAccounts, type AccountMatch } from "./reparse-accounts.ts";
import {
  BatchNotFoundError,
  BatchStateErrorFor,
  type BatchesDeps,
  type BatchHandOff,
  type Handed,
} from "./batches.ts";
import { withAccountBalances } from "./account-balances.ts";
import { dropIntoFile, maskedChecks, recordChecks, type ReviewBatchesTx } from "./decisions.ts";
import {
  checkedDetected,
  finishBatch,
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
} from "./parse.ts";
import { currenciesMade, reviewRows, REVIEW_ROW_STATES, type ReviewRowState } from "./review-rows.ts";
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
  readonly kind: DecisionInput["kind"];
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
  /** Admits one re-parse of the space, `counted` its parses of the hour; the returned function lets it go. */
  enter(householdId: string, counted: number): () => void;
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
    enter(householdId, counted) {
      const t = now();
      const recent = (admitted.get(householdId) ?? []).filter((at) => t - at < HOUR);
      if (recent.length === 0) admitted.delete(householdId);
      else admitted.set(householdId, recent);
      if (counted + recent.length + 1 > perHour) throw new ParseRateLimited();
      const busy = running.get(householdId) ?? 0;
      if (busy >= atOnce) throw new ReparseBusy();
      running.set(householdId, busy + 1);
      admitted.set(householdId, [...recent, t]);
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

const masked = (t: string | null): string | null => (t === null ? null : (maskNumbers(t) ?? t));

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
  const kinds = new Map<DecisionInput["kind"], Decided[]>();
  for (const d of lost) kinds.set(d.decision.kind, [...(kinds.get(d.decision.kind) ?? []), d]);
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
  /** The rows of the new reading, for the choice of a column (`fill-amount`). */
  events: readonly StatementEvent[] = [],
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
  for (const d of ordered) {
    if (d.fileId !== null && d.fileId !== fileId) continue;
    const stored = d.decision;
    // IMP-05@main-flows FR 7: taking typed fields back leaves nothing to carry, and nothing to lose.
    if (stored.kind === "row-fields" && stored.fields === null) continue;
    if (stored.kind === "fill-amount" && stored.column === null) continue;
    const row =
      stored.kind === "row" || stored.kind === "reading" || stored.kind === "row-fields"
        ? pairs.get(stored.row)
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
            : undefined;
      const decision = checkDecision(
        input,
        new Map([...files].map(([id, r]) => [id, underFill(r, carried)])),
        0,
        undefined,
        new Set(bound ? [fileId] : []),
        several,
        eventRows,
      );
      carried.push({ ...d, slot: slotOf(input), decision });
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
function sidesOf(r: Reading, madeIn?: ReadonlyMap<string, string>): Map<number, ReparseRowSide> {
  const review = reviewUnderChoice(r.review, r.decisions);
  const plan = readiness([review], r.decisions).files[0]!;
  const events = eventsInAccountCurrency(r.events, r.review, r.decisions, r.analysis);
  const rows = new Map(
    reviewRows(events, r.analysis, review, r.decisions, plan, madeIn).map((x) => [x.row, x]),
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
function appliedSides(r: Reading, madeIn: ReadonlyMap<string, string>) {
  const sides = sidesOf(r, madeIn);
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
    const lent = to ? madeIn.get(to) : listed?.find((a) => a.key === e.account)?.currency;
    sides.set(e.row, {
      ...side,
      amount,
      currency: leg?.currency ?? e.currency ?? lentCurrency(e, lent ?? review.accountCurrency),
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
): ReparseDiff & { readonly carried: readonly Decided[] } {
  const match = matchRows(before.events.map(identityOf), after.events.map(identityOf));
  const pairs = new Map(match.pairs.map((p) => [p.before, p.after]));
  const { carried, lost } = carryDecisions(before.decisions, before.review, pairs, files, after.events);
  const { sides: old, goesTo: went } = appliedSides(
    before,
    currenciesMade([...files.values(), before.review], before.decisions),
  );
  // The carried decisions are this file's and the batch's. A row may go to an account another file of the batch makes
  // (FR 21), so that file's decisions and currency choice are read too, as the apply reads them.
  const kept = [
    ...before.decisions.filter((d) => d.fileId !== null && d.fileId !== before.review.batchFileId),
    ...carried,
  ];
  const { sides: now, goesTo: goes } = appliedSides(
    { ...after, decisions: kept },
    currenciesMade([...files.values()], kept),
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

/** The work of one re-parse, admitted by the gate before the sealed rows are opened or the original is read. */
async function gated<T>(ctx: ReparseContext, work: () => Promise<T>): Promise<T> {
  const counted = await ctx.run((tx) => tx.parsesInLastHour());
  const leave = ctx.gate.enter(ctx.householdId, counted);
  try {
    return await work();
  } finally {
    leave();
  }
}

interface Current {
  readonly parse: FileParse;
  readonly storedFileId: string;
  readonly format: string | null;
  readonly sealed: SealedParse;
}

/** The file's parse as it is: 404 for a file not of the batch, «Партію вже застосовано», 409 for another state. */
async function current(
  tx: ParseBatchesTx,
  open: ReparseContext["open"],
  batchId: string,
  batchFileId: string,
): Promise<Current & { readonly state: BatchState }> {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  const file = (await tx.files(batchId)).find((f) => f.id === batchFileId);
  const parse = (await tx.parses(batchId, batchFileId)).find((p) => p.batchFileId === batchFileId);
  if (!file?.fileId) throw new BatchNotFoundError();
  if (batch.state === "applied" || batch.state === "rolled-back") throw new BatchAppliedError();
  if (!DECIDING.has(batch.state) || parse?.state !== "parsed" || !parse.rowsSealed)
    throw new BatchStateErrorFor(batch.state);
  const plain = await open(parsePurpose(parse.batchFileId, parse.parseId), parse.rowsSealed);
  return {
    state: batch.state,
    parse,
    storedFileId: file.fileId,
    format: file.format,
    sealed: JSON.parse(new TextDecoder().decode(plain)) as SealedParse,
  };
}

interface NewReading {
  readonly parsed: StatementParse;
  readonly account: ParseAccount | null;
  readonly recipeFormat: ReparsePreview["recipeFormat"];
}

/** The stored original read with the recipe for the file's account (the file keeps its account). */
async function readAgain(ctx: ReparseContext, cur: Current, choice: ReparseRecipe): Promise<NewReading> {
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
    recipeFormat: expected === null || fp === null ? "unknown" : fp === expected ? "match" : "changed",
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

/** The new reading with its checks and account: none for a file bound by its own decision that the reading does not keep. */
async function readFor(
  ctx: ReparseContext,
  cur: Current,
  choice: ReparseRecipe,
  review: FileReview,
  reviews: readonly FileReview[],
  decisions: readonly Decided[],
  batchId: string,
) {
  const { accountId, batchFileId } = cur.parse;
  const next = await readAgain(ctx, cur, choice);
  const checks = await checksOf(ctx, next.parsed, batchId);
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
  return gated(ctx, () => previewGated(ctx, batchId, batchFileId, choice));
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
  const text = maskNumbers(clean) ?? clean;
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
  return gated(ctx, async () => {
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
 * IMP-08@main-flows FR 21: files one row held as proven, and the new reading does not prove any more, are not kept
 * together silently — each file put into the other is asked again. Files the person joined from an offer stay.
 */
async function splitDisproved(
  tx: Pick<ReviewBatchesTx, "decisions" | "dropDecisions" | "upsertDecision">,
  batchId: string,
  reviews: readonly FileReview[],
  after: FileReview,
  decisions: readonly Decided[],
): Promise<void> {
  const target = (d: Decided) => (d.decision.kind === "file-account" ? d.decision.intoFile : undefined);
  const own = decisions.find((d) => d.fileId === after.batchFileId && target(d) !== undefined);
  const headId = (own && target(own)) ?? after.batchFileId;
  const joined = decisions.filter((d) => target(d) === headId).map((d) => d.fileId!);
  if (joined.length === 0) return;
  const status = (all: readonly FileReview[]) =>
    judgeFiles(all.filter((r) => r.batchFileId === headId || joined.includes(r.batchFileId))).status;
  if (status(reviews) !== "proven" || status([...filesWith(reviews, after).values()]) === "proven") return;
  await dropIntoFile(tx, batchId, joined);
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
  return gated(ctx, () => applyGated(ctx, actorId, batchId, batchFileId, choice, confirmation));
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
  const checks = next.checks;
  const parseId = ctx.deps.newId();
  const sealedParse: SealedParse = {
    v: 1,
    reading: next.parsed.reading,
    analysis: next.parsed.analysis,
    events: next.parsed.events,
  };
  const plain = sealedRowsOf(sealedParse);
  if (plain === null) throw new ParseRefused(ROWS_TOO_LARGE);
  const rowsSealed = await ctx.ports.seal(ctx.householdId, parsePurpose(batchFileId, parseId), plain);
  const template = choice.kind === "template" ? choice.recipe : null;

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
      recipeId: template?.id ?? null,
      usedRecipeId: template?.id ?? null,
      usedRecipeVersion: template?.version ?? null,
      profileSetVersion: PARSE_PROFILE_SET_VERSION,
      recipeFormat: template ? next.recipeFormat : null,
      similar: null,
      state: "parsed",
      refusalCode: null,
      engineVersion: ctx.deps.engineVersion,
      rowsSealed,
      rowCount: next.parsed.events.events.length,
      requestedBy: actorId,
      requestedAt: at,
      parsedAt: at,
    });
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
      changes: [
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
    await tx.enqueueHandOff(entry);
    return {
      result: { ...withoutCarried(diff), state: moved!.state },
      handOffs: [...recorded.handOffs, ...finished, entry],
    };
  });
  // FR 12: the template's use, in import-recipes' own transaction; once for this parse id.
  if (template) await ctx.ports.recordUse(ctx.householdId, template.id, parseId, ctx.deps.now());
  return {
    result: {
      ...written.result,
      formatChanged: next.recipeFormat === "changed",
      recipeFormat: next.recipeFormat,
    },
    handOffs: written.handOffs,
  };
}
