import type { Money } from "@willowsum/domain-kernel";
import {
  checkTerms,
  checkTermsChange,
  sameTerms,
  termsAsKind,
  type CardStatement,
  type LiabilityKind,
  type LiabilityTermsInput,
  type TermsChangeInput,
  type TermsIssue,
  type TermsPeriod,
} from "../domain/index.ts";
import type { LiabilityAuditChange, LiabilityHandOff } from "./hand-off.ts";

/**
 * Registering a liability for an account (FIN-01@PoC FR 2, FR 16): a loan or a credit card of the `accounts` module,
 * by the account's id. One liability per account; registering it again returns the one there. The audit entry follows
 * the commit (ARC-04 FR 2; application/hand-off.ts): its job is written in this transaction.
 */
export interface Liability {
  readonly id: string;
  /** The `accounts` record this liability belongs to (its debt is that account's ledger balance). */
  readonly accountId: string;
  readonly kind: LiabilityKind;
  readonly currency: string;
  readonly annualRate: string | null;
  readonly monthlyPayment: Money | null;
  readonly creditLimit: Money | null;
  readonly gracePeriodDays: number | null;
  /** «Ставка змінна» (BUD-19 FR 9): a loan whose rate the bank changes; false for a card. */
  readonly rateVariable: boolean;
}

/** One transaction of the liabilities schema, bound to the caller's space. */
export interface LiabilitiesTx {
  /** Inserts the liability unless the account has one; true when inserted. */
  insert(householdId: string, liability: Liability): Promise<boolean>;
  byAccount(householdId: string, accountId: string): Promise<Liability | null>;
  /** `byAccount` of many accounts in one statement; an account without a liability is left out. */
  byAccounts(householdId: string, accountIds: readonly string[]): Promise<readonly Liability[]>;
  /** The account's liability, locked until the transaction ends. */
  lockByAccount(householdId: string, accountId: string): Promise<Liability | null>;
  /** Replaces the kind and terms of the liability with this id. */
  update(householdId: string, liability: Liability): Promise<void>;
  /**
   * The dated history of the terms (FIN-12@PoC AC10; migrations/0004_terms_history.sql): the periods recorded, by date
   * and then in the order written; empty for a liability whose terms never changed.
   */
  termsHistory(householdId: string, liabilityId: string): Promise<readonly TermsPeriod<Liability>[]>;
  /** `termsHistory` of many liabilities in one statement, by liability id; one without a history is left out. */
  termsHistories(
    householdId: string,
    liabilityIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly TermsPeriod<Liability>[]>>;
  /**
   * Adds the period of `terms` from `validFrom` (null — since the registration; written once per liability, a second
   * one is ignored).
   */
  recordTerms(householdId: string, period: TermsPeriod<Liability>): Promise<void>;
  /** The hand-off job of the change (ARC-04 FR 2), in this transaction; the same change twice is one job. */
  enqueueHandOff(householdId: string, handOff: LiabilityHandOff): Promise<void>;
  /** The statement of a card with this statement date, or null. */
  statementOn(householdId: string, accountId: string, statementDate: string): Promise<CardStatement | null>;
  /** Writes the statement; one with the same date is replaced. */
  saveStatement(householdId: string, accountId: string, statement: CardStatement): Promise<void>;
  /** The statement with the latest date of each of these cards that has one, by account id. */
  latestStatements(
    householdId: string,
    accountIds: readonly string[],
  ): Promise<ReadonlyMap<string, CardStatement>>;
}

export type RegisterResult =
  | { readonly kind: "registered"; readonly liability: Liability }
  | { readonly kind: "invalid"; readonly issues: readonly TermsIssue[] };

/** A use case's result and the hand-off its transaction enqueued (null when it wrote nothing). */
export interface Handed<R> {
  readonly result: R;
  readonly handOff: LiabilityHandOff | null;
}

interface Deps {
  readonly newId: () => string;
}

/** The terms as the audit entry shows them (П-10): amounts and rates are not personal data, nothing is masked. */
function auditTerms(l: Liability) {
  return {
    kind: l.kind,
    annualRate: l.annualRate,
    monthlyPayment: l.monthlyPayment?.toDecimalString() ?? null,
    creditLimit: l.creditLimit?.toDecimalString() ?? null,
    gracePeriodDays: l.gracePeriodDays === null ? null : String(l.gracePeriodDays),
    rateVariable: String(l.rateVariable),
  };
}

function createdChanges(l: Liability): LiabilityAuditChange[] {
  const terms = auditTerms(l);
  return [
    { field: "accountId", before: null, after: l.accountId },
    { field: "kind", before: null, after: terms.kind },
    { field: "currency", before: null, after: l.currency },
    { field: "annualRate", before: null, after: terms.annualRate },
    { field: "monthlyPayment", before: null, after: terms.monthlyPayment },
    { field: "creditLimit", before: null, after: terms.creditLimit },
    { field: "gracePeriodDays", before: null, after: terms.gracePeriodDays },
    { field: "rateVariable", before: null, after: terms.rateVariable },
  ];
}

/** «Кредит» ↔ «Кредитна картка» (FIN-12@PoC FR 5, FR 6): the kind and every term changed, before and after. */
function changedChanges(before: Liability, after: Liability): LiabilityAuditChange[] {
  const [was, now] = [auditTerms(before), auditTerms(after)];
  return (Object.keys(was) as (keyof typeof was)[])
    .filter((field) => was[field] !== now[field])
    .map((field) => ({ field, before: was[field], after: now[field] }));
}

export async function registerLiability(
  deps: Deps,
  tx: LiabilitiesTx,
  householdId: string,
  input: { readonly actorAccountId: string; readonly accountId: string; readonly terms: LiabilityTermsInput },
): Promise<Handed<RegisterResult>> {
  // Checked on its day by the accounts' create (ACC-06@accounts AC6): the hand-off registers what was accepted.
  const checked = checkTerms(input.terms, null);
  if ("issues" in checked) return { result: { kind: "invalid", issues: checked.issues }, handOff: null };
  const liability: Liability = { id: deps.newId(), accountId: input.accountId, ...checked.terms };
  if (!(await tx.insert(householdId, liability))) {
    const existing = await tx.byAccount(householdId, input.accountId);
    if (!existing) throw new Error("liability vanished after a conflicting insert");
    // Its own registration enqueued its hand-off; nothing more to write.
    return { result: { kind: "registered", liability: existing }, handOff: null };
  }
  const handOff: LiabilityHandOff = {
    liabilityId: liability.id,
    actorAccountId: input.actorAccountId,
    action: "create",
    changeId: liability.id,
    changes: createdChanges(liability),
  };
  await tx.enqueueHandOff(householdId, handOff);
  return { result: { kind: "registered", liability }, handOff };
}

export type ChangeKindResult =
  { readonly kind: "changed" | "unchanged"; readonly liability: Liability } | { readonly kind: "not-found" };

/**
 * «Кредит» ↔ «Кредитна картка» of the account (FIN-12@PoC FR 5): the liability's kind with the terms the new kind may
 * have (`termsAsKind`); whether the account has transactions is the caller's check (`accounts`). The same kind again
 * changes nothing and writes nothing, so a retry after a failure later in the caller's change finishes it. Its audit
 * entry's job is written in this transaction, with the row locked; the entry follows the commit.
 */
export async function changeLiabilityKind(
  deps: Deps,
  tx: LiabilitiesTx,
  householdId: string,
  input: {
    readonly actorAccountId: string;
    readonly accountId: string;
    readonly kind: LiabilityKind;
    /** The caller's `today(space)` (YYYY-MM-DD), read before this transaction: the date the new terms apply from. */
    readonly today: string;
  },
): Promise<Handed<ChangeKindResult>> {
  const before = await tx.lockByAccount(householdId, input.accountId);
  if (!before) return { result: { kind: "not-found" }, handOff: null };
  if (before.kind === input.kind) return { result: { kind: "unchanged", liability: before }, handOff: null };
  const after = termsAsKind(before, input.kind);
  await newPeriod(tx, householdId, before, after, input.today);
  await tx.update(householdId, after);
  const handOff: LiabilityHandOff = {
    liabilityId: after.id,
    actorAccountId: input.actorAccountId,
    action: "update",
    changeId: deps.newId(),
    changes: changedChanges(before, after),
  };
  await tx.enqueueHandOff(householdId, handOff);
  return { result: { kind: "changed", liability: after }, handOff };
}

/**
 * The history of a change (FIN-12@PoC AC10): on the first change, the terms before it as the period since the
 * registration; then the terms after it from `date`, never before a period already recorded (a clock behind the last
 * change dates the new terms on that change's day, so the history stays in order). Returns the date used.
 */
async function newPeriod(
  tx: LiabilitiesTx,
  householdId: string,
  before: Liability,
  after: Liability,
  date: string,
): Promise<string> {
  const history = await tx.termsHistory(householdId, before.id);
  if (history.length === 0) await tx.recordTerms(householdId, { validFrom: null, terms: before });
  const latest = history.reduce<string | null>(
    (d, p) => (p.validFrom !== null && (d === null || p.validFrom > d) ? p.validFrom : d),
    null,
  );
  const validFrom = latest !== null && latest > date ? latest : date;
  // Old code + new schema (#289 item 3): the previous code's change of the row (a kind change) writes no period, so the
  // terms in effect now can differ from the history's last one; add them first, so `termsOn(today)` stays the row's.
  const last = history.at(-1);
  if (last && !sameTerms(before, last.terms)) await tx.recordTerms(householdId, { validFrom, terms: before });
  await tx.recordTerms(householdId, { validFrom, terms: after });
  return validFrom;
}

/** The periods of a liability's terms, the last one in effect now (one period while they never changed). */
export async function liabilityTermsHistory(
  tx: Pick<LiabilitiesTx, "byAccount" | "termsHistory">,
  householdId: string,
  accountId: string,
): Promise<readonly TermsPeriod<Liability>[] | null> {
  const current = await tx.byAccount(householdId, accountId);
  if (!current) return null;
  const history = await tx.termsHistory(householdId, current.id);
  return history.length === 0 ? [{ validFrom: null, terms: current }] : history;
}

/** `liabilityTermsHistory` of many accounts in two reads; an account without a liability has no entry. */
export async function liabilityTermsHistories(
  tx: Pick<LiabilitiesTx, "byAccounts" | "termsHistories">,
  householdId: string,
  accountIds: readonly string[],
): Promise<ReadonlyMap<string, readonly TermsPeriod<Liability>[]>> {
  const current = await tx.byAccounts(householdId, accountIds);
  if (current.length === 0) return new Map();
  const histories = await tx.termsHistories(
    householdId,
    current.map((l) => l.id),
  );
  return new Map(
    current.map((l) => [l.accountId, histories.get(l.id) ?? [{ validFrom: null, terms: l }]] as const),
  );
}

export type ChangeTermsResult =
  | {
      readonly kind: "changed";
      readonly liability: Liability;
      /** The date the new terms apply from. */
      readonly validFrom: string;
    }
  | { readonly kind: "unchanged"; readonly liability: Liability }
  | { readonly kind: "not-found" }
  | { readonly kind: "invalid"; readonly issues: readonly TermsIssue[] };

/**
 * «Реквізити» of a loan or a credit card (FIN-12@PoC FR 4, AC10; owner decision 2026-11-13): a loan's rate and monthly
 * payment, a card's credit limit, which apply from the date of the change (`validFrom`, the caller's today). With the
 * row locked: the change is checked against the terms in effect (`checkTermsChange`) — nothing is written for a refusal
 * or the same terms; then the history (`newPeriod`), the row (the terms now) and the audit entry's job (every changed
 * term before and after, and the date), in this transaction; the entry follows the commit. A loan that gets both its
 * rate and payment loses «Додайте ставку і платіж» (`termsMissing`, the store's `terms_pending`).
 */
export async function changeLiabilityTerms(
  deps: Deps,
  tx: LiabilitiesTx,
  householdId: string,
  input: {
    readonly actorAccountId: string;
    readonly accountId: string;
    readonly change: TermsChangeInput;
    readonly validFrom: string;
  },
): Promise<Handed<ChangeTermsResult>> {
  const before = await tx.lockByAccount(householdId, input.accountId);
  if (!before) return { result: { kind: "not-found" }, handOff: null };
  const checked = checkTermsChange(before, input.change, input.validFrom);
  if ("issues" in checked) return { result: { kind: "invalid", issues: checked.issues }, handOff: null };
  const after = checked.terms;
  if (sameTerms(before, after)) return { result: { kind: "unchanged", liability: before }, handOff: null };
  const validFrom = await newPeriod(tx, householdId, before, after, input.validFrom);
  await tx.update(householdId, after);
  const handOff: LiabilityHandOff = {
    liabilityId: after.id,
    actorAccountId: input.actorAccountId,
    action: "update",
    changeId: deps.newId(),
    changes: [...changedChanges(before, after), { field: "validFrom", before: null, after: validFrom }],
  };
  await tx.enqueueHandOff(householdId, handOff);
  return { result: { kind: "changed", liability: after, validFrom }, handOff };
}

export type RecordStatementResult =
  | { readonly kind: "recorded" | "unchanged"; readonly statement: CardStatement }
  | { readonly kind: "not-found" };

const auditStatement = (s: CardStatement | null) => ({
  "statement.statementDate": s?.statementDate ?? null,
  "statement.dueDate": s?.dueDate ?? null,
  "statement.balance": s?.balance.toDecimalString() ?? null,
  "statement.minimumPayment": s?.minimumPayment.toDecimalString() ?? null,
});

/**
 * The statement of a credit card as typed (FIN-14@accounts FR 3), checked by the caller (`checkStatement`). The card's
 * liability row is locked, so two writes at once are one after the other and each audit entry shows what it replaced;
 * the same figures again write nothing. Audited as a change of the liability, after the commit.
 */
export async function recordCardStatement(
  deps: Deps,
  tx: LiabilitiesTx,
  householdId: string,
  input: { readonly actorAccountId: string; readonly accountId: string; readonly statement: CardStatement },
): Promise<Handed<RecordStatementResult>> {
  const card = await tx.lockByAccount(householdId, input.accountId);
  if (!card || card.kind !== "credit-card") return { result: { kind: "not-found" }, handOff: null };
  const before = await tx.statementOn(householdId, input.accountId, input.statement.statementDate);
  const [was, now] = [auditStatement(before), auditStatement(input.statement)];
  const changes = (Object.keys(now) as (keyof typeof now)[])
    .filter((field) => was[field] !== now[field])
    .map((field) => ({ field, before: was[field], after: now[field] }));
  if (changes.length === 0)
    return { result: { kind: "unchanged", statement: input.statement }, handOff: null };
  await tx.saveStatement(householdId, input.accountId, input.statement);
  // A replaced statement keeps its date: name it, so the entry says which statement changed.
  const date = input.statement.statementDate;
  if (before) changes.unshift({ field: "statement.statementDate", before: date, after: date });
  const handOff: LiabilityHandOff = {
    liabilityId: card.id,
    actorAccountId: input.actorAccountId,
    action: "update",
    changeId: deps.newId(),
    changes,
  };
  await tx.enqueueHandOff(householdId, handOff);
  return { result: { kind: "recorded", statement: input.statement }, handOff };
}
