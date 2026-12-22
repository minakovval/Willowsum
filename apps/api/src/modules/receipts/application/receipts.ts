import type { ExchangeRate } from "@willowsum/domain-kernel";
import {
  checkReceipt,
  DATE_WINDOW_DAYS,
  datesOfWindow,
  matches,
  type ReceiptInput,
} from "../domain/index.ts";
import type {
  CandidateTransaction,
  Caller,
  ReceiptPage,
  ReceiptsDeps,
  ReceiptsTx,
  StoredReceipt,
} from "./ports.ts";

/** «повторне зіставлення … протягом 14 днів» — counted from the receipt's creation. */
export const AUTO_MATCH_DAYS = 14;

export interface ReceiptView {
  readonly receipt: StoredReceipt;
  /** «choose» — «Оберіть транзакцію»; both it and «unmatched» are «Незіставлені чеки». */
  readonly status: "matched" | "choose" | "unmatched";
  readonly transaction: CandidateTransaction | null;
  readonly candidates: readonly CandidateTransaction[];
}

export type Result<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "invalid"; readonly field: string; readonly issue: string }
  | { readonly kind: "not-found" }
  | { readonly kind: "already-matched" }
  | { readonly kind: "transaction-taken" };

const ok = <T>(value: T): Result<T> => ({ kind: "ok", value });

interface Bindings {
  /** For each bound id still standing, the transaction it stands for. */
  readonly standing: ReadonlyMap<string, CandidateTransaction>;
  /** The transactions that already have a receipt. */
  readonly taken: ReadonlySet<string>;
  readonly gone: readonly string[];
}

async function bindingsOf(deps: ReceiptsDeps, tx: ReceiptsTx, householdId: string): Promise<Bindings> {
  const bound = await tx.boundTransactionIds(householdId);
  const standing = await deps.transactions.standingFor(householdId, bound);
  return {
    standing,
    taken: new Set([...standing.values()].map((t) => t.id)),
    gone: bound.filter((id) => !standing.has(id)),
  };
}

const boundTo = (receipt: StoredReceipt, bindings: Bindings): CandidateTransaction | null =>
  receipt.transactionId === null ? null : (bindings.standing.get(receipt.transactionId) ?? null);

/** The candidates of each receipt: free expenses that match it and that the user has not refused. */
async function candidatesOf(
  deps: ReceiptsDeps,
  householdId: string,
  receipts: readonly StoredReceipt[],
  taken: ReadonlySet<string>,
): Promise<Map<string, CandidateTransaction[]>> {
  const found = new Map<string, CandidateTransaction[]>(receipts.map((r) => [r.id, []]));
  if (receipts.length === 0) return found;
  const near = await deps.transactions.expensesNear(
    householdId,
    [...new Set(receipts.map((r) => r.purchasedOn))],
    DATE_WINDOW_DAYS,
  );
  const pairs = receipts.flatMap((receipt) => {
    const window = datesOfWindow(receipt.purchasedOn);
    return near
      .filter(
        (t) =>
          t.expense &&
          t.date >= window.from &&
          t.date <= window.to &&
          !taken.has(t.id) &&
          !receipt.rejectedTransactionIds.includes(t.id),
      )
      .map((transaction) => ({ receipt, transaction }));
  });
  const key = (from: string, to: string, date: string) => `${from} ${to} ${date}`;
  const requests = new Map(
    pairs
      .filter((p) => p.receipt.total.currency !== p.transaction.amount.currency)
      .map((p) => {
        const request = {
          from: p.receipt.total.currency,
          to: p.transaction.amount.currency,
          date: p.transaction.date,
        };
        return [key(request.from, request.to, request.date), request] as const;
      }),
  );
  const answers = requests.size === 0 ? [] : await deps.rates.rates([...requests.values()]);
  const rates = new Map<string, ExchangeRate | null>(
    [...requests].map(([k, request], i) => {
      const rate = answers[i] ?? null;
      // No rate of the transaction's date — no match (an older rate is not «за курсом дати транзакції»).
      return [k, rate !== null && deps.rates.covers(rate.date, request.date) ? rate : null];
    }),
  );
  for (const { receipt, transaction } of pairs) {
    const rate =
      rates.get(key(receipt.total.currency, transaction.amount.currency, transaction.date)) ?? null;
    if (matches(receipt, transaction, rate)) found.get(receipt.id)!.push(transaction);
  }
  return found;
}

async function viewsOf(
  deps: ReceiptsDeps,
  householdId: string,
  receipts: readonly StoredReceipt[],
  bindings: Bindings,
): Promise<ReceiptView[]> {
  const open = receipts.filter((r) => boundTo(r, bindings) === null);
  const candidates = await candidatesOf(deps, householdId, open, bindings.taken);
  return receipts.map((receipt) => {
    const transaction = boundTo(receipt, bindings);
    if (transaction !== null) return { receipt, status: "matched", transaction, candidates: [] };
    const found = candidates.get(receipt.id) ?? [];
    return {
      receipt,
      status: found.length > 0 ? "choose" : "unmatched",
      transaction: null,
      candidates: found,
    };
  });
}

async function viewOf(deps: ReceiptsDeps, tx: ReceiptsTx, householdId: string, id: string) {
  const receipt = await tx.find(householdId, id);
  if (receipt === null) return null;
  const [view] = await viewsOf(deps, householdId, [receipt], await bindingsOf(deps, tx, householdId));
  return view!;
}

/** Whether the receipt is still bound automatically: 14 days from its entry, the last instant included. */
const autoSince = (now: Date) => new Date(now.getTime() - AUTO_MATCH_DAYS * 86_400_000).toISOString();

/**
 * Binds each open receipt of the last 14 days that `mayBind` allows to its only candidate (FR 3). Two or more — never. A
 * candidate that is also the candidate of another open receipt still waiting is left to the user: the system would have
 * to choose which receipt it pays. The caller holds the space's lock.
 */
export async function autoMatch(
  deps: ReceiptsDeps,
  tx: ReceiptsTx,
  householdId: string,
  actor: string | null,
  mayBind: (receipt: StoredReceipt) => boolean | Promise<boolean>,
): Promise<number> {
  const bindings = await bindingsOf(deps, tx, householdId);
  const open = (await tx.createdSince(householdId, autoSince(deps.now()))).filter(
    (r) => boundTo(r, bindings) === null,
  );
  const candidates = await candidatesOf(deps, householdId, open, bindings.taken);
  let bound = 0;
  for (const receipt of open) {
    const [only, ...more] = candidates.get(receipt.id)!;
    if (only === undefined || more.length > 0) continue;
    const contested = open.some(
      (other) => other !== receipt && candidates.get(other.id)!.some((t) => t.id === only.id),
    );
    if (contested || !(await mayBind(receipt))) continue;
    await tx.bind(householdId, receipt.id, only.id, true);
    await deps.audit.changed(
      householdId,
      actor,
      receipt.id,
      "update",
      { transactionId: receipt.transactionId, matched: null },
      { transactionId: only.id, matched: "automatically" },
    );
    bound += 1;
  }
  return bound;
}

export async function createReceipt(
  deps: ReceiptsDeps,
  tx: ReceiptsTx,
  caller: Caller,
  input: ReceiptInput,
): Promise<Result<ReceiptView>> {
  const now = deps.now();
  const checked = checkReceipt(input, now.toISOString().slice(0, 10));
  if (checked.kind === "invalid") return checked;
  await tx.lock(caller.householdId);
  const receipt: StoredReceipt = {
    ...checked.receipt,
    id: deps.newId(),
    createdBy: caller.accountId,
    createdAt: now.toISOString(),
    transactionId: null,
    matchedAutomatically: false,
    rejectedTransactionIds: [],
  };
  await tx.insert(caller.householdId, receipt);
  await deps.audit.changed(caller.householdId, caller.accountId, receipt.id, "create", null, {
    amount: receipt.total.amount.toFixed(),
    currency: receipt.total.currency,
    date: receipt.purchasedOn,
    merchant: receipt.merchant,
    restaurant: String(receipt.restaurant),
  });
  await autoMatch(deps, tx, caller.householdId, caller.accountId, (r) => r.id === receipt.id);
  return ok((await viewOf(deps, tx, caller.householdId, receipt.id))!);
}

export async function readReceipt(
  deps: ReceiptsDeps,
  tx: ReceiptsTx,
  householdId: string,
  id: string,
): Promise<Result<ReceiptView>> {
  const view = await viewOf(deps, tx, householdId, id);
  return view === null ? { kind: "not-found" } : ok(view);
}

export async function listReceipts(
  deps: ReceiptsDeps,
  tx: ReceiptsTx,
  householdId: string,
  page: Pick<ReceiptPage, "after" | "limit"> & { readonly unmatchedOnly: boolean },
): Promise<ReceiptView[]> {
  const bindings = await bindingsOf(deps, tx, householdId);
  const receipts = await tx.page(householdId, {
    after: page.after,
    limit: page.limit,
    unmatchedWith: page.unmatchedOnly ? bindings.gone : null,
  });
  return viewsOf(deps, householdId, receipts, bindings);
}

/** The user binds the receipt to a transaction of their choice (FR 3): a candidate or any other free expense. */
export async function chooseTransaction(
  deps: ReceiptsDeps,
  tx: ReceiptsTx,
  caller: Caller,
  id: string,
  transactionId: string,
): Promise<Result<ReceiptView>> {
  await tx.lock(caller.householdId);
  const receipt = await tx.find(caller.householdId, id);
  if (receipt === null) return { kind: "not-found" };
  const chosen = (await deps.transactions.standingFor(caller.householdId, [transactionId])).get(
    transactionId,
  );
  // Another space's, a deleted and a merged-away transaction are all unknown.
  if (chosen === undefined || chosen.id !== transactionId) return { kind: "not-found" };
  const bindings = await bindingsOf(deps, tx, caller.householdId);
  const current = boundTo(receipt, bindings);
  if (current !== null) {
    if (current.id !== transactionId) return { kind: "already-matched" };
  } else {
    if (!chosen.expense) return { kind: "invalid", field: "transactionId", issue: "not_an_expense" };
    if (bindings.taken.has(transactionId)) return { kind: "transaction-taken" };
    await tx.bind(caller.householdId, id, transactionId, false);
    await deps.audit.changed(
      caller.householdId,
      caller.accountId,
      id,
      "update",
      { transactionId: receipt.transactionId, matched: null },
      { transactionId, matched: "by_user" },
    );
  }
  return ok((await viewOf(deps, tx, caller.householdId, id))!);
}

/** «Жодна з них»: the candidates shown now are never bound automatically; the receipt stays unmatched. */
export async function rejectCandidates(
  deps: ReceiptsDeps,
  tx: ReceiptsTx,
  caller: Caller,
  id: string,
): Promise<Result<ReceiptView>> {
  await tx.lock(caller.householdId);
  const view = await viewOf(deps, tx, caller.householdId, id);
  if (view === null) return { kind: "not-found" };
  if (view.status === "matched") return { kind: "already-matched" };
  if (view.candidates.length > 0) {
    const refused = view.candidates.map((t) => t.id);
    await tx.reject(caller.householdId, id, refused);
    await deps.audit.changed(
      caller.householdId,
      caller.accountId,
      id,
      "update",
      { rejected: null },
      { rejected: refused.join(",") },
    );
  }
  return ok((await viewOf(deps, tx, caller.householdId, id))!);
}
