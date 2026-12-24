import type { ExchangeRate, Money } from "@willowsum/domain-kernel";
import {
  orderPair,
  pairLimitIssues,
  parseSignedAmount,
  reviewOnCreate,
  transferRateRequest,
  creditFitsJournal,
  pairedOneSided,
  transferReceived,
  type FieldIssue,
  type TransferLink,
} from "../domain/index.ts";
import { transactionAuditValues, type TransactionHandOff } from "./hand-off.ts";
import {
  check,
  type Caller,
  type Checked,
  type ObviousFacts,
  type TransactionsDeps,
  type TransactionsTx,
} from "./transactions.ts";
import type { StoredTransaction } from "./stored.ts";

/**
 * Transfers between own accounts (FIN-03@PoC FR 6, FR 7, FR 9, FR 27; wave 2 row 16b): «Позначити як переказ» and
 * «Підтвердити» of a proposal mark two transactions as one transfer; removing the mark makes them income and expense
 * again. Both rows change in one transactions transaction, locked in the order of their ids (so two marks never wait on
 * each other), each with its hand-off (ARC-04): the journal then has the transfer event instead of their own two, and
 * in one currency the fee as the outflow's own event (hand-off.ts).
 */

export interface TransferDeps extends TransactionsDeps {
  /**
   * Official rates (module fx-rates, `rates`): for each request the rate of its date or the nearest earlier one, null
   * when there is none. A transfer in two currencies keeps the rate of its date (FR 8, the journal's `fx-transfer`).
   */
  readonly rates: (
    requests: readonly { readonly from: string; readonly to: string; readonly date: string }[],
  ) => Promise<readonly (ExchangeRate | null)[]>;
  /**
   * IMP-03@PoC FR 12: which of `ids` are a side of a confirmed «повернення» pair (module transfer-matching's
   * `RefundPairLookup`, wired in src/main.ts): such a transaction is no transfer leg (the same `in_transfer` refusal).
   * Absent — none.
   */
  readonly inRefundPair?: (householdId: string, ids: readonly string[]) => Promise<ReadonlySet<string>>;
}

/** A transactions transaction of the caller's space (the route's `ctx.inHousehold`). */
export type InTransactions = <T>(work: (tx: TransactionsTx) => Promise<T>) => Promise<T>;

export type TransferResult =
  | {
      readonly kind: "ok";
      readonly transaction: StoredTransaction;
      /** Run them in order once the transaction has committed; the worker runs them too. Empty: nothing changed. */
      readonly handOffs: readonly TransactionHandOff[];
    }
  | { readonly kind: "invalid"; readonly issues: readonly FieldIssue[] }
  | { readonly kind: "closed" }
  | { readonly kind: "not-found" }
  /** A side changed between reading the rate and the change: nothing written, try again. */
  | { readonly kind: "conflict" };

/** Both rows locked in the order of their ids; null where there is none. */
export async function lockBoth(
  tx: TransactionsTx,
  householdId: string,
  a: string,
  b: string,
): Promise<[StoredTransaction | null, StoredTransaction | null]> {
  if (a < b) {
    const first = await tx.lock(householdId, a);
    return [first, await tx.lock(householdId, b)];
  }
  const second = await tx.lock(householdId, b);
  return [await tx.lock(householdId, a), second];
}

/**
 * Whether an account of `rows` is closed now — read under the accounts' money locks (row 198), taken here for all of
 * them at once after the rows' own locks, so a closing never commits between this read and the change's commit.
 */
export async function anyClosed(
  deps: Pick<TransactionsDeps, "accounts">,
  tx: TransactionsTx,
  householdId: string,
  rows: readonly Pick<StoredTransaction, "accountId">[],
) {
  const ids = rows.map((r) => r.accountId);
  await tx.lockAccounts(householdId, ids);
  for (const id of new Set(ids)) {
    const account = await deps.accounts.postingAccount(householdId, id);
    if (account?.status === "closed") return true;
  }
  return false;
}

async function changeBoth(
  tx: TransactionsTx,
  caller: { readonly householdId: string; readonly accountId: string | null },
  action: "transfer" | "untransfer",
  transferId: string,
  pairs: readonly (readonly [StoredTransaction, StoredTransaction["transfer"]])[],
): Promise<{ rows: StoredTransaction[]; handOffs: TransactionHandOff[] }> {
  const rows: StoredTransaction[] = [];
  const handOffs: TransactionHandOff[] = [];
  for (const [current, transfer] of pairs) {
    // IMP-03 FR 14, AC11: a side of a pair is no one-sided transfer any more (a dismissed one stays dismissed).
    const oneSided = transfer === null ? current.oneSided : pairedOneSided(current.oneSided);
    const row = await tx.update(caller.householdId, {
      ...current,
      transfer,
      oneSided,
      version: current.version + 1,
    });
    const handOff: TransactionHandOff = {
      transactionId: row.id,
      actorAccountId: caller.accountId,
      action,
      version: row.version,
      transferId,
      audit: transactionAuditValues(action, current, row),
    };
    await tx.enqueueHandOff(caller.householdId, handOff);
    rows.push(row);
    handOffs.push(handOff);
  }
  return { rows, handOffs };
}

/**
 * IMP-03@PoC FR 21: whether `categoryId` may take a pair's fee — a category of the space (module categories'
 * directory; another space's answers null), not merged away and not a service one («Переказ», «Коригування»).
 */
export type FeeCategoryCheck = ((householdId: string, categoryId: string) => Promise<boolean>) & {
  /**
   * The check and `run` (the write) as one unit: `run` goes only for a category the check allows, and the category
   * cannot be deleted or merged until `run` has settled. Absent — the check alone (a test double).
   */
  readonly hold?: FeeCategoryHold;
};

export type FeeCategoryHold = <T>(
  householdId: string,
  categoryId: string,
  run: () => Promise<T>,
) => Promise<{ readonly kind: "held"; readonly value: T } | { readonly kind: "missing" }>;

/** `run` under the fee category's hold: a category gone since the first check — the same 400 `not_found`. */
const NO_CHECK: FeeCategoryCheck = async () => true;

async function withFeeCategory(
  check: FeeCategoryCheck,
  householdId: string,
  categoryId: string | null,
  field: "feeCategoryId" | "categoryId",
  run: () => Promise<TransferResult>,
): Promise<TransferResult> {
  if (categoryId === null || !check.hold) return run();
  const held = await check.hold(householdId, categoryId, run);
  return held.kind === "held" ? held.value : { kind: "invalid", issues: [{ field, issue: "not_found" }] };
}

/** `orderPair`, then (only for a pair it allows) the limits of a pair made by hand (IMP-03@import FR 24). */
function checkedPair(
  transaction: StoredTransaction,
  counterpart: StoredTransaction,
): { readonly outflow: StoredTransaction; readonly inflow: StoredTransaction } | FieldIssue[] {
  const pair = orderPair(transaction, counterpart);
  if (Array.isArray(pair)) return pair;
  const issues = pairLimitIssues(transaction, counterpart);
  return issues.length > 0 ? issues : pair;
}

/** Who joins when no person does (IMP-03@PoC FR 28). */
export interface SystemJoin {
  /** The import batch whose search joined the pair; null — «Шукати пари знову». */
  readonly batchId: string | null;
  /** The rule checked again on `facts`: the two rows as they are, read while both are locked. */
  readonly allows: (facts: readonly ObviousFacts[]) => Promise<boolean>;
}

/**
 * «Позначити як переказ» (FR 27) and «Підтвердити» (FR 6) on `id` with `counterpartId`: both of the space, posted,
 * shown, not split, in no transfer, on two active accounts (or two wallets of one in two currencies — an exchange,
 * IMP-03 FR 2), one a debit and the other a credit (domain orderPair); neither marked «Це переказ» and at most 30 days
 * apart (IMP-03@import FR 24, domain pairLimitIssues: «Поєднати в пару» is this action). In
 * two currencies the official rate of the transfer's date is read first, outside the transactions transaction.
 */
export async function markTransfer(
  deps: TransferDeps,
  inTransactions: InTransactions,
  caller: Caller,
  id: string,
  counterpartId: string,
  /** IMP-03 FR 21: the fee category chosen with «Змінити категорію» before «Підтвердити»; absent — «Комісії банку». */
  fee: { readonly categoryId: string; readonly check: FeeCategoryCheck } | null = null,
  /**
   * IMP-03@PoC FR 28 «Очевидна пара»: the system joins the pair — the audit actor is the system, the pair is marked, and
   * under the rows' locks it is refused when «Не пара» or «Роз'єднати» refused it or `allows` no longer holds.
   */
  system: SystemJoin | null = null,
  /**
   * IMP-03@PoC FR 33: no person chose this pair (a card payment, the transfers of a table): refused under the rows' locks
   * when a bulk action of «Односторонні» changed a side.
   */
  unattended = false,
): Promise<TransferResult> {
  const householdId = caller.householdId;
  if (fee && !(await fee.check(householdId, fee.categoryId)))
    return { kind: "invalid", issues: [{ field: "feeCategoryId", issue: "not_found" }] };
  const read = await inTransactions(async (tx) => [
    await tx.find(householdId, id),
    await tx.find(householdId, counterpartId),
  ]);
  const [first, second] = read;
  if (!first) return { kind: "not-found" };
  // Another space's transaction and an unknown one answer the same (П-5).
  if (!second) return { kind: "invalid", issues: [{ field: "counterpartId", issue: "not_found" }] };
  const ordered = checkedPair(first, second);
  if (Array.isArray(ordered)) return { kind: "invalid", issues: ordered };
  const request = transferRateRequest(ordered.outflow, ordered.inflow);
  const rate = request === null ? null : ((await deps.rates([request]))[0] ?? null);
  if (request !== null && rate === null)
    return { kind: "invalid", issues: [{ field: "counterpartId", issue: "rate_unavailable" }] };
  const write = (): Promise<TransferResult> =>
    inTransactions(async (tx) => {
      const [current, counterpart] = await lockBoth(tx, householdId, id, counterpartId);
      if (!current) return { kind: "not-found" };
      if (!counterpart) return { kind: "invalid", issues: [{ field: "counterpartId", issue: "not_found" }] };
      // IMP-03@import FR 24: free and within 30 days again under the rows' locks — a «Це переказ», a pair or a date
      // committed by another request since the read above is seen here, so two requests never both pass.
      const pair = checkedPair(current, counterpart);
      if (Array.isArray(pair)) return { kind: "invalid", issues: pair };
      const refundSides = deps.inRefundPair
        ? await deps.inRefundPair(householdId, [id, counterpartId])
        : null;
      if (refundSides && refundSides.size > 0)
        return {
          kind: "invalid",
          issues: [id, counterpartId]
            .filter((side) => refundSides.has(side))
            .map((side) => ({
              field: side === id ? "transactionId" : "counterpartId",
              issue: "in_transfer" as const,
            })),
        };
      if ((system || unattended) && (await tx.isJoinBlocked(householdId, [id, counterpartId])))
        return { kind: "conflict" };
      if (
        system &&
        ((await tx.isPairRefused(householdId, pair.outflow.id, pair.inflow.id)) ||
          !(await system.allows(await tx.obviousFacts(householdId, [id, counterpartId]))))
      )
        return { kind: "conflict" };
      const now = transferRateRequest(pair.outflow, pair.inflow);
      if (JSON.stringify(now) !== JSON.stringify(request)) return { kind: "conflict" };
      // The journal keeps the credit converted into the debit's currency at the kept rate (fx-transfer, ARC-11): a
      // credit whose converted value is beyond a stored amount could never be posted, and the rows' own events would be
      // reversed without it (#461). A field issue on the side that carries it, before the account's state (fields
      // first, then closed: decision 2026-11-16-fin03-transfer-create); nothing written.
      if (now !== null && !creditFitsJournal(pair.inflow.amount, rate!, now.date))
        return {
          kind: "invalid",
          issues: [{ field: pair.inflow.id === id ? "transactionId" : "counterpartId", issue: "invalid" }],
        };
      if (await anyClosed(deps, tx, householdId, [pair.outflow, pair.inflow])) return { kind: "closed" };
      const link: TransferLink = {
        id: deps.newId(),
        outflowId: pair.outflow.id,
        inflowId: pair.inflow.id,
        rate,
        feeCategoryId: fee?.categoryId ?? null,
      };
      await tx.insertTransfer(householdId, link);
      if (system) await tx.markJoinedBySystem(householdId, link.id, system.batchId);
      // The inflow first: its own event goes before the outflow's turns into the fee and the transfer (hand-off.ts).
      const actor = system ? { householdId, accountId: null } : caller;
      const { rows, handOffs } = await changeBoth(tx, actor, "transfer", link.id, [
        [pair.inflow, link],
        [pair.outflow, link],
      ]);
      return { kind: "ok", transaction: rows.find((r) => r.id === id)!, handOffs };
    });
  // The fee category is held while the pair is written: a delete of it waits and then finds it used.
  return withFeeCategory(
    fee?.check ?? NO_CHECK,
    householdId,
    fee?.categoryId ?? null,
    "feeCategoryId",
    write,
  );
}

/** FR 9: the mark removed — both transactions are income and expense again; without a mark nothing changes. */
export async function unmarkTransfer(
  deps: TransactionsDeps,
  inTransactions: InTransactions,
  caller: Caller,
  id: string,
): Promise<TransferResult> {
  const householdId = caller.householdId;
  return inTransactions(async (tx) => {
    const seen = await tx.find(householdId, id);
    if (!seen) return { kind: "not-found" };
    if (seen.transfer === null) return { kind: "ok", transaction: seen, handOffs: [] };
    const link = seen.transfer;
    const otherId = link.outflowId === id ? link.inflowId : link.outflowId;
    const [current, counterpart] = await lockBoth(tx, householdId, id, otherId);
    if (!current) return { kind: "not-found" };
    // Removed or changed by another request meanwhile: as it is now.
    if (current.transfer?.id !== link.id || counterpart?.transfer?.id !== link.id)
      return { kind: "conflict" };
    if (await anyClosed(deps, tx, householdId, [current, counterpart])) return { kind: "closed" };
    const [outflow, inflow] = current.id === link.outflowId ? [current, counterpart] : [counterpart, current];
    // A side that was «flagged» before the pair does not get the flag back (pairedOneSided drops it), by hand or not.
    // The outflow first: the transfer event is reversed before the inflow's own event comes back (hand-off.ts).
    const { rows, handOffs } = await changeBoth(tx, caller, "untransfer", link.id, [
      [outflow, null],
      [inflow, null],
    ]);
    await tx.removeTransfer(householdId, link.id);
    // IMP-03@PoC FR 26: a pair a person took apart is never joined again by the system.
    await tx.insertTransferUnpair(householdId, outflow.id, inflow.id);
    return { kind: "ok", transaction: rows.find((r) => r.id === id)!, handOffs };
  });
}

/** «Переказ між рахунками» of the form «Нова транзакція» (FIN-03@PoC FR 1, FR 28; issue #437). */
export interface NewTransferInput {
  /** The account the money leaves («Рахунок*»). */
  readonly fromAccountId: string;
  /** The account it reaches: another account of the space. */
  readonly toAccountId: string;
  /** «Сума*»: positive, in the currency of `fromAccountId` (its subaccount's on a multi-currency account). */
  readonly amount: { readonly amount: string; readonly currency: string };
  /**
   * What reaches `toAccountId`, positive, in its currency: optional — in one currency the amount itself, in two the
   * amount at the official rate of the date (domain transferReceived).
   */
  readonly received?: { readonly amount: string; readonly currency: string } | undefined;
  readonly date: string;
  readonly counterparty?: string | null | undefined;
  readonly description?: string | null | undefined;
}

export type NewTransferResult =
  | {
      readonly kind: "ok";
      readonly outflow: StoredTransaction;
      readonly inflow: StoredTransaction;
      /** Run them in order once the transaction has committed; the worker runs them too. */
      readonly handOffs: readonly TransactionHandOff[];
    }
  | { readonly kind: "invalid"; readonly issues: readonly FieldIssue[] }
  | { readonly kind: "closed" }
  /** Either account unknown or of another space (П-5, FIN-03 AC11): «не знайдено», the same for both. */
  | { readonly kind: "not-found" };

/** The issues of one side's check under the names of the transfer's fields. */
function renamed(issues: readonly FieldIssue[], names: Record<string, string>): FieldIssue[] {
  return issues.map((i) => ({ ...i, field: names[i.field] ?? i.field }));
}

/** A positive amount with the currency's minor units: the issue otherwise. */
function positive(input: { amount: string; currency: string }, field: string): Money | FieldIssue {
  const amount = parseSignedAmount(input.amount, input.currency);
  if (typeof amount === "string") return { field, issue: amount };
  if (amount.isNegative()) return { field, issue: "sign" };
  return amount;
}

const isIssue = (v: unknown): v is FieldIssue =>
  typeof v === "object" && v !== null && "issue" in v && "field" in v;

/**
 * «Переказ між рахунками» in one action (FIN-03@PoC FR 1, FR 28; FR 7, FR 8; issue #437): the debit on `fromAccountId`
 * and the credit on `toAccountId`, both «Проведена», created as one transfer — in one transactions transaction both
 * rows, their pair and their two hand-offs, or nothing. The journal then has one `transfer` (one currency) or
 * `fx-transfer` (two currencies, at the official rate of the date, through «Валютна різниця») event for both legs,
 * and in one currency the fee as the debit's own event (hand-off.ts) — never one leg without the other. Both accounts
 * of the caller's space (else «не знайдено») and active (else «closed»). The rates are read first, outside the
 * transaction; the rows are new, so nothing they depend on changes meanwhile.
 */
export async function createTransfer(
  deps: TransferDeps,
  inTransactions: InTransactions,
  caller: Caller,
  input: NewTransferInput,
): Promise<NewTransferResult> {
  const householdId = caller.householdId;
  const issues: FieldIssue[] = [];
  const sent = positive(input.amount, "amount");
  if (isIssue(sent)) issues.push(sent);
  const given = input.received === undefined ? null : positive(input.received, "received");
  if (isIssue(given)) issues.push(given);
  // Ids as PostgreSQL writes them (lower case): a request may spell a uuid in either case (#501 item 1).
  if (input.fromAccountId.toLowerCase() === input.toAccountId.toLowerCase())
    issues.push({ field: "toAccountId", issue: "same_account" });
  // Another space's account and an unknown one answer the same: «не знайдено» (П-5, AC11).
  const [from, to] = await Promise.all([
    deps.accounts.postingAccount(householdId, input.fromAccountId),
    deps.accounts.postingAccount(householdId, input.toAccountId),
  ]);
  if (!from || !to) return { kind: "not-found" };
  // The debit: the form's checks of one transaction (date, texts, account, currency) on the negated amount.
  const outflow =
    isIssue(sent) || issues.length > 0
      ? null
      : await check(
          deps,
          householdId,
          { ...input, accountId: from.accountId, amount: sent.negated().toJSON(), status: "posted" },
          null,
        );
  if (outflow !== null && outflow !== "closed" && "issues" in outflow)
    issues.push(...renamed(outflow.issues, { accountId: "fromAccountId" }));
  if (issues.length > 0 || outflow === null) return { kind: "invalid", issues };
  if (outflow === "closed" || to.status === "closed") return { kind: "closed" };
  const debit = outflow as Checked;
  // The credit's currency: the one sent, else the account's own (a multi-currency account: the debit's if it has it,
  // else its first subaccount's).
  const creditCurrency =
    given !== null && !isIssue(given)
      ? given.currency
      : to.subaccounts.some((s) => s.currency === debit.amount.currency)
        ? debit.amount.currency
        : (to.subaccounts[0]?.currency ?? debit.amount.currency);
  const debitAmount = debit.amount.negated();
  const two = creditCurrency !== debitAmount.currency;
  const [rate, forward] = two
    ? await deps.rates([
        { from: creditCurrency, to: debitAmount.currency, date: debit.date },
        { from: debitAmount.currency, to: creditCurrency, date: debit.date },
      ])
    : [null, null];
  if (two && (rate === null || rate === undefined))
    return { kind: "invalid", issues: [{ field: "date", issue: "rate_unavailable" }] };
  const received = transferReceived(
    debitAmount,
    creditCurrency,
    given as Money | null,
    forward ?? null,
    debit.date,
  );
  if (received === "rate_unavailable")
    return { kind: "invalid", issues: [{ field: "date", issue: "rate_unavailable" }] };
  if (isIssue(received)) return { kind: "invalid", issues: [received] };
  // The journal keeps the credit converted into the debit's currency at the kept rate (fx-transfer, ARC-11): a
  // credit whose converted value is beyond a stored amount could never be posted — a field issue, nothing written.
  if (two && !creditFitsJournal(received, rate!, debit.date))
    return { kind: "invalid", issues: [{ field: given === null ? "amount" : "received", issue: "invalid" }] };
  const inflow = await check(
    deps,
    householdId,
    { ...input, accountId: to.accountId, amount: received.toJSON(), status: "posted" },
    null,
  );
  if (inflow === "closed") return { kind: "closed" };
  if ("issues" in inflow)
    return {
      kind: "invalid",
      issues: renamed(inflow.issues, {
        accountId: "toAccountId",
        amount: "received",
        "amount.currency": "received.currency",
      }),
    };
  return inTransactions(async (tx) => {
    // Row 198 (#455): both accounts' money locks, then their state as it is now — a closing or a wallet's removal may
    // have committed since the checks above; under the locks none can until these rows have.
    await tx.lockAccounts(householdId, [debit.account.accountId, inflow.account.accountId]);
    for (const side of [debit, inflow]) {
      const now = await deps.accounts.postingAccount(householdId, side.account.accountId);
      if (now?.status === "closed") return { kind: "closed" };
      if (!now?.subaccounts.some((s) => s.subaccountId === side.subaccount.subaccountId))
        return { kind: "not-found" };
    }
    const link: TransferLink = {
      id: deps.newId(),
      outflowId: deps.newId(),
      inflowId: deps.newId(),
      rate: two ? rate! : null,
    };
    // The pair first: both rows point at it from their insert (its keys to the rows are checked at the commit).
    await tx.insertTransfer(householdId, link);
    for (const [id, side] of [
      [link.outflowId, debit],
      [link.inflowId, inflow],
    ] as const)
      await tx.insert(householdId, {
        id,
        accountId: side.account.accountId,
        subaccountId: side.subaccount.subaccountId,
        amount: side.amount,
        date: side.date,
        counterparty: side.counterparty,
        description: side.description,
        status: "posted",
        source: "manual",
        hidden: false,
        split: null,
        transfer: link,
        mergedInto: null,
        note: null,
        tagIds: [],
        oneOff: false,
        // BUD-12 FR 8: a transaction entered by hand never goes into «До розбору».
        review: reviewOnCreate({ importedFromStatement: false }),
        version: 1,
      });
    // Read back with their pair, so the audit entry has the side and the other transaction (FR 20).
    const out = (await tx.find(householdId, link.outflowId))!;
    const into = (await tx.find(householdId, link.inflowId))!;
    const handOffs: TransactionHandOff[] = [];
    // The inflow first, as a mark makes them (markTransfer); here it has no own event either way (hand-off.ts).
    for (const row of [into, out]) {
      await tx.publishCreated(householdId, row.id);
      const h: TransactionHandOff = {
        transactionId: row.id,
        actorAccountId: caller.accountId,
        action: "create",
        version: row.version,
        transferId: link.id,
        audit: transactionAuditValues("create", null, row),
      };
      await tx.enqueueHandOff(householdId, h);
      handOffs.push(h);
    }
    return { kind: "ok", outflow: out, inflow: into, handOffs };
  });
}

/**
 * IMP-03@PoC FR 12 «Не пара» on `id` with `counterpartId`: the pair is never proposed again (module transfer-matching's
 * candidates leave it out), even after «Роз'єднати». The pair must be one «Підтвердити» could take (domain orderPair:
 * both posted, shown, not split, in no transfer, a debit and a credit on two accounts or two wallets); nothing else
 * changes — no category, no journal event. Twice: nothing changes. The audit entry is the transaction's the action was
 * on (`notTransferOf`, FR 19). Both rows locked in the order of their ids, as «Підтвердити» locks them, so the two
 * never interleave.
 */
export async function dismissTransfer(
  deps: TransactionsDeps,
  inTransactions: InTransactions,
  caller: Caller,
  id: string,
  counterpartId: string,
): Promise<TransferResult> {
  const householdId = caller.householdId;
  return inTransactions(async (tx) => {
    const [current, counterpart] = await lockBoth(tx, householdId, id, counterpartId);
    if (!current) return { kind: "not-found" };
    // Another space's transaction and an unknown one answer the same (П-5).
    if (!counterpart) return { kind: "invalid", issues: [{ field: "counterpartId", issue: "not_found" }] };
    const pair = orderPair(current, counterpart);
    if (Array.isArray(pair)) return { kind: "invalid", issues: pair };
    if (await anyClosed(deps, tx, householdId, [current])) return { kind: "closed" };
    if (!(await tx.insertTransferDismissal(householdId, pair.outflow.id, pair.inflow.id)))
      return { kind: "ok", transaction: current, handOffs: [] };
    const row = await tx.update(householdId, { ...current, version: current.version + 1 });
    const handOff: TransactionHandOff = {
      transactionId: row.id,
      actorAccountId: caller.accountId,
      action: "not-transfer",
      version: row.version,
      audit: [{ field: "notTransferOf", before: null, after: counterpartId, sensitive: false }],
    };
    await tx.enqueueHandOff(householdId, handOff);
    return { kind: "ok", transaction: row, handOffs: [handOff] };
  });
}

/**
 * IMP-03@PoC FR 21 «Змінити категорію» of a confirmed pair's fee (one currency) or currency difference (two): the budget
 * counts it in `categoryId` (null — «Комісії банку» again). `id` is either side. The category as `check` allows (400
 * `categoryId: not_found`); not a side of a pair — 400 `transactionId: not_transfer`; its accounts active (409). The audit
 * entry is the outflow's (`transfer.feeCategory`); the journal does not change (its fee and «Валютна різниця» stay).
 * The same category again — nothing changes.
 */
export async function setTransferFeeCategory(
  deps: TransactionsDeps,
  inTransactions: InTransactions,
  caller: Caller,
  id: string,
  categoryId: string | null,
  check: FeeCategoryCheck,
): Promise<TransferResult> {
  const householdId = caller.householdId;
  if (categoryId !== null && !(await check(householdId, categoryId)))
    return { kind: "invalid", issues: [{ field: "categoryId", issue: "not_found" }] };
  const write = (): Promise<TransferResult> =>
    inTransactions(async (tx) => {
      const seen = await tx.find(householdId, id);
      if (!seen) return { kind: "not-found" };
      const link = seen.transfer;
      if (link === null)
        return { kind: "invalid", issues: [{ field: "transactionId", issue: "not_transfer" }] };
      const otherId = link.outflowId === id ? link.inflowId : link.outflowId;
      const [current, counterpart] = await lockBoth(tx, householdId, id, otherId);
      if (current?.transfer?.id !== link.id || counterpart?.transfer?.id !== link.id)
        return { kind: "conflict" };
      if ((current.transfer.feeCategoryId ?? null) === categoryId)
        return { kind: "ok", transaction: current, handOffs: [] };
      if (await anyClosed(deps, tx, householdId, [current, counterpart])) return { kind: "closed" };
      await tx.setTransferFeeCategory(householdId, link.id, categoryId);
      const outflow = current.id === link.outflowId ? current : counterpart;
      const changed = { ...outflow, transfer: { ...link, feeCategoryId: categoryId } };
      const row = await tx.update(householdId, { ...changed, version: outflow.version + 1 });
      const handOff: TransactionHandOff = {
        transactionId: row.id,
        actorAccountId: caller.accountId,
        action: "transfer-fee-category",
        version: row.version,
        transferId: link.id,
        audit: transactionAuditValues("transfer-fee-category", outflow, row),
      };
      await tx.enqueueHandOff(householdId, handOff);
      const shown = row.id === id ? row : { ...current, transfer: changed.transfer };
      return { kind: "ok", transaction: shown, handOffs: [handOff] };
    });
  return withFeeCategory(check, householdId, categoryId, "categoryId", write);
}
