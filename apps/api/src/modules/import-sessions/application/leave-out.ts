import { Decimal, isCurrencyCode } from "@willowsum/domain-kernel";
import { BatchNotFoundError, BatchStateErrorFor } from "./batches.ts";
import { eventsInAccountCurrency, reviewUnderChoice } from "./account-currency.ts";
import { accountCurrencies, currencyFor, lentCurrency, movementOf } from "./apply.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import type { ReviewBatchesTx } from "./decisions.ts";
import { parsePurpose, type FileParse, type ParseTx, type SealedParse } from "./parse.ts";
import { rowIssues, typedViews, type TypedView } from "./review-rows.ts";
import { dispositionsOf, readiness, slotOf, type DecisionInput, type EventRows } from "./review.ts";
import { rowFacts, type RowFacts } from "./typed-fields.ts";

/**
 * IMP-01@PoC FR 11: «виключити всі рядки з помилкою» in one action. Read only, over the whole batch: which rows cannot
 * be written (`rowIssues`, the apply's rule, also a row that still waits for a sign or a reading), which were left out although they cannot be written (to bring them back),
 * and what leaving them out takes from each account. The exclusion itself is the existing row decision.
 */

type Tx = ReviewBatchesTx & ParseTx;
type Open = (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>;

/** The rows an account loses: their number, the sums of the amounts read, and how many amounts are unknown. */
export interface LeftOutAccount {
  readonly fileId: string;
  readonly accountId: string | null;
  /** The name the file or the person gives the account; null — the client names it by `accountId` or the file. */
  readonly name: string | null;
  readonly rows: number;
  /** Per currency: money in (zero or more) and money out (zero or less). */
  readonly sums: readonly { readonly currency: string; readonly income: string; readonly expense: string }[];
  /** Rows with no readable amount: their sum is unknown. */
  readonly unknownAmountRows: number;
  /** Rows with an amount whose currency is not known. */
  readonly unknownCurrencyRows: number;
}

export interface LeaveOutSummary {
  readonly rowCount: number;
  readonly files: readonly {
    readonly fileId: string;
    /** The rows in the state «помилка». */
    readonly rows: readonly number[];
    /** The rows left out by their own decision that cannot be written. */
    readonly leftOut: readonly number[];
    /** IMP-05@main-flows FR 7: the rows with fields typed by hand, each with what was read; absent — none. */
    readonly typed?: readonly { readonly row: number; readonly fields: readonly TypedView[] }[];
  }[];
  readonly accounts: readonly LeftOutAccount[];
}

interface Tally {
  fileId: string;
  accountId: string | null;
  name: string | null;
  rows: number;
  sums: Map<string, { income: Decimal; expense: Decimal }>;
  unknownAmountRows: number;
  unknownCurrencyRows: number;
}

const opened = async (open: Open, parse: FileParse): Promise<SealedParse> =>
  JSON.parse(
    new TextDecoder().decode(await open(parsePurpose(parse.batchFileId, parse.parseId), parse.rowsSealed!)),
  ) as SealedParse;

export async function leaveOutSummaryOf(tx: Tx, open: Open, batchId: string): Promise<LeaveOutSummary> {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  if (batch.state !== "parsed" && batch.state !== "needs-review") throw new BatchStateErrorFor(batch.state);
  const reviews = await tx.reviews(batchId);
  const parses = await tx.parses(batchId, "all");
  const decisions = await tx.decisions(batchId);
  const plans = readiness(reviews, decisions).files;
  const bySlot = new Map(decisions.map((d) => [d.slot, d.decision]));
  const files: LeaveOutSummary["files"][number][] = [];
  const accounts = new Map<string, Tally>();
  const currencies = accountCurrencies(reviews, decisions);
  for (const stored of reviews) {
    const id = stored.batchFileId;
    const parse = parses.find((p) => p.batchFileId === id);
    const plan = plans.find((p) => p.fileId === id);
    if (!plan || parse?.state !== "parsed" || !parse.rowsSealed) continue;
    const sealed = await opened(open, parse);
    // IMP-08@main-flows FR 7: the rows in their accounts' currencies, as the review and the apply read them.
    const events = eventsInAccountCurrency(sealed.events.events, stored, decisions, sealed.analysis);
    const review = reviewUnderChoice(stored, decisions);
    const inError = new Set(rowIssues(events, review, plan, currencies, decisions).map((i) => i.row));
    const own = dispositionsOf(review, decisions).own;
    const lent = (accountId: string | null) =>
      reviewUnderChoice(
        { ...stored, accountCurrency: currencyFor(currencies, id, accountId ?? "", stored.accountCurrency) },
        decisions,
      ).accountCurrency;
    const leftOut = rowIssues(events, review, { ...plan, excluded: [] }, currencies, decisions)
      .map((i) => i.row)
      .filter((row) => own(row) === "exclude");
    const readings = new Map(plan.readings.map((r) => [r.row, r.value]));
    const flipped = new Set(plan.flipped);
    const typed = typedViews(events, plan, review.accountCurrency);
    files.push({ fileId: id, rows: [...inError], leftOut, ...(typed.length > 0 ? { typed } : {}) });
    for (const e of events) {
      if (!inError.has(e.row)) continue;
      const key = e.account ?? OWN_ACCOUNT;
      let tally = accounts.get(`${id}:${key}`);
      if (!tally) {
        const decided = bySlot.get(
          slotOf({ kind: "file-account", fileId: id, account: key } as DecisionInput),
        );
        tally = {
          fileId: id,
          accountId: plan.accounts
            ? (plan.accounts.find((a) => a.key === e.account)?.accountId ?? null)
            : (plan.ownAccountId ?? review.accountId),
          name:
            decided?.kind === "file-account" && decided.action === "create"
              ? (decided.name ?? null)
              : (review.checks.accounts?.accounts.find((a) => a.key === e.account)?.name ?? null),
          rows: 0,
          sums: new Map(),
          unknownAmountRows: 0,
          unknownCurrencyRows: 0,
        };
        accounts.set(`${id}:${key}`, tally);
      }
      tally.rows += 1;
      const leg = e.legs.length === 1 ? e.legs[0]! : null;
      let amount: Decimal | null = null;
      try {
        amount = leg ? movementOf(e, leg.amount, flipped.has(e.row), readings.get(e.row)) : null;
      } catch {
        // An amount that does not read is unknown, never zero.
      }
      const currency = leg?.currency ?? e.currency ?? lentCurrency(e, lent(tally.accountId));
      if (amount === null) tally.unknownAmountRows += 1;
      else if (currency === null || !isCurrencyCode(currency)) tally.unknownCurrencyRows += 1;
      else {
        const sum = tally.sums.get(currency) ?? { income: new Decimal("0"), expense: new Decimal("0") };
        if (amount.isNegative()) sum.expense = sum.expense.plus(amount);
        else sum.income = sum.income.plus(amount);
        tally.sums.set(currency, sum);
      }
    }
  }
  return {
    rowCount: files.reduce((n, f) => n + f.rows.length, 0),
    files,
    accounts: [...accounts.values()].map((t) => ({
      ...t,
      sums: [...t.sums]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, s]) => ({ currency, income: s.income.toFixed(), expense: s.expense.toFixed() })),
    })),
  };
}

/**
 * The rows of the parses of the files a decision needs them for, for `decide`: a «виключити» / «повернути» of a row the
 * checks do not list (a row with no readable amount), of an «імпортувати все одно» of a row a column may fill, and every
 * typed row (`row-fields`), whose date and currency as read its check takes. Empty — nothing to open.
 */
export async function eventRowsOf(
  tx: Tx,
  open: Open,
  batchId: string,
  inputs: readonly DecisionInput[],
): Promise<EventRows> {
  const out = new Map<string, ReadonlyMap<number, RowFacts>>();
  const wanted = inputs.filter(
    (d) =>
      d.kind === "row-fields" || d.kind === "fill-amount" || (d.kind === "row" && d.action !== "flip-sign"),
  ) as Extract<DecisionInput, { kind: "row" | "row-fields" | "fill-amount" }>[];
  if (wanted.length === 0 || !(await tx.findBatch(batchId))) return out;
  for (const review of await tx.reviews(batchId)) {
    const id = review.batchFileId;
    const listed = new Set(review.checks.signs.rows.map((r) => r.row));
    if (!wanted.some((d) => d.fileId === id && (d.kind !== "row" || !listed.has(d.row)))) continue;
    const parse = (await tx.parses(batchId, id)).find((p) => p.batchFileId === id);
    if (parse?.state !== "parsed" || !parse.rowsSealed) continue;
    const { events } = (await opened(open, parse)).events;
    out.set(id, new Map(events.map((e) => [e.row, rowFacts(e)])));
  }
  return out;
}
