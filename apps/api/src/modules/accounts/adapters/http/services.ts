import { Money } from "@willowsum/domain-kernel";
import { servicesWithTodayOnce } from "../../../../platform/space-today.ts";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { ProtectedContext } from "../../../../platform/http/route.ts";
import type { AuditLog } from "../../../audit/index.ts";
import { REPORTING_CURRENCY, type FxReporting } from "../../../fx-rates/index.ts";
import { defaultZoneTodays, type SpaceTodays } from "../../../household/index.ts";
import type { Liabilities } from "../../../liabilities/index.ts";
import type {
  AccountAudit,
  AccountsDeps,
  NumberSeal,
  LoanInterest,
  MergeTransactions,
  PendingPostings,
  WalletUsage,
  CardRepayments,
} from "../../application/index.ts";

const BRAND = Symbol("willowsum-accounts-services");

/**
 * What the API process wires for the accounts routes (src/api.ts → `ctx.services`): the journal (ledger), the
 * liabilities, the space's key for the number (household `SpaceKeys`), the official rates (fx-rates `FxReporting`),
 * the audit log and the clock. Every port takes
 * the caller's space from `ctx.principal`.
 */
export interface AccountsServices {
  readonly [BRAND]: true;
  readonly deps: AccountsDeps;
}

export function createAccountsServices(options: {
  readonly ledger: AccountsDeps["ledger"];
  readonly liabilities: Pick<
    Liabilities,
    "register" | "forAccount" | "changeKind" | "changeTerms" | "recordStatement" | "latestStatements"
  >;
  readonly keys: NumberSeal;
  /** fx-rates' `createFxReporting` on the same clock: «Гроші разом» and the list in the profile currency. */
  readonly fx: Pick<FxReporting, "total">;
  readonly audit: Pick<AuditLog, "record">;
  readonly clock: { now(): number };
  readonly newId: () => string;
  /** IMP-02 FR 15: the modules that keep subaccount ids (transactions' `createTransactionWalletUsage`). */
  readonly walletUsage: readonly WalletUsage[];
  /**
   * FIN-14 FR 3: transactions' `createTransactionCardRepayments`. Absent — no source: only the journal's transfers are
   * payments, so a minimum is never shown covered by what nothing vouches for.
   */
  readonly cardRepayments?: readonly CardRepayments[];
  /** FIN-01 EC4: the modules whose queued hand-offs may still move an account's money (transactions'). */
  readonly pendingPostings: readonly PendingPostings[];
  /** FIN-12 FR 12: the modules that keep transactions on subaccounts (transactions' `createTransactionMergeTransactions`). */
  readonly mergeTransactions?: readonly MergeTransactions[];
  /** FIN-01 FR 26: the interest calculated on loans' payments that the journal lacks (cashflow's `createLoanInterest`). */
  readonly loanInterest?: LoanInterest;
  /**
   * `today(space)` (module household, ARC-03@PoC FR 7, П-27): «сьогодні» in the space's own time zone. src/main.ts
   * always wires `createSpaceTodays`; without it (module tests) — household's `defaultZoneTodays`, never a zone of
   * this module's own.
   */
  readonly spaceToday?: SpaceTodays;
}): AccountsServices {
  const spaceToday = options.spaceToday ?? defaultZoneTodays(() => options.clock.now());
  return {
    [BRAND]: true,
    deps: {
      ledger: options.ledger,
      liabilities: options.liabilities,
      seal: options.keys,
      fx: options.fx,
      // The profile currency: EUR for every space in this release (ACC-06@PoC; household offers no other).
      reportingCurrency: REPORTING_CURRENCY,
      audit: accountAudit(options.audit),
      newId: options.newId,
      now: () => options.clock.now(),
      today: (householdId) => spaceToday.today(householdId),
      walletUsage: options.walletUsage,
      cardRepayments: options.cardRepayments ?? [],
      pendingPostings: options.pendingPostings,
      ...(options.mergeTransactions ? { mergeTransactions: options.mergeTransactions } : {}),
      ...(options.loanInterest ? { loanInterest: options.loanInterest } : {}),
    },
  };
}

/** The services of an accounts route; without them (never in the API process) the route answers 500. */
export function accountsServices(ctx: ProtectedContext): AccountsServices {
  const services = ctx.services as Partial<AccountsServices> | undefined;
  if (!services || services[BRAND] !== true) throw new ApiProblem("INTERNAL");
  return services as AccountsServices;
}

/**
 * The same services with `today(space)` read already (ARC-03@PoC FR 7, П-27): one read for the whole request, before
 * any transaction of this module (household's time zone is never read inside another module's locked transaction).
 */
export function accountsServicesOnce(ctx: ProtectedContext): Promise<AccountsServices> {
  return servicesWithTodayOnce(ctx, accountsServices(ctx), ctx.principal.householdId);
}

/**
 * The account's entries in the space's own log (П-10), each written once per key by the hand-off (ARC-04 FR 3). The
 * values come from the hand-off's job with the sensitive ones masked already (application/hand-off.ts); the log masks
 * them again (`sensitive`). Also the worker's (src/wiring.ts, `createAccountsWorkerQueue`).
 */
export function accountAudit(audit: Pick<AuditLog, "record">): AccountAudit {
  return {
    async accountCreated(householdId, actorAccountId, accountId, values, key) {
      await audit.record(householdId, {
        actor: { kind: "user", id: actorAccountId },
        channel: "web",
        entity: { type: "accounts.account", id: accountId },
        action: "create",
        changes: values.map((v) => ({
          field: v.field,
          before: null,
          after: v.after,
          sensitive: v.sensitive,
        })),
        key,
      });
    },
    async merged(householdId, actorAccountId, accountId, merge, key) {
      // FIN-12 FR 12: one entry on the kept account; the merged one's closing is part of it (its id as the value).
      await audit.record(householdId, {
        actor: { kind: "user", id: actorAccountId },
        channel: "web",
        entity: { type: "accounts.account", id: accountId },
        action: "update",
        changes: [
          { field: "mergedAccountId", before: null, after: merge.mergedAccountId, sensitive: false },
          { field: "openingChoice", before: null, after: merge.choice, sensitive: false },
          ...merge.openings.map((o) => ({
            field: `${o.currency}.openingBalance`,
            before: o.before,
            after: o.after,
            sensitive: false,
          })),
          { field: "transactionsMoved", before: null, after: String(merge.moved), sensitive: false },
          { field: "duplicatesMerged", before: null, after: String(merge.duplicates), sensitive: false },
          { field: "transfersDissolved", before: null, after: String(merge.dissolved), sensitive: false },
        ],
        key,
      });
    },
    async statusChanged(householdId, actorAccountId, accountId, status, key) {
      const settlement = status.settlement;
      await audit.record(householdId, {
        actor: { kind: "user", id: actorAccountId },
        channel: "web",
        entity: { type: "accounts.account", id: accountId },
        action: "update",
        changes: [
          { field: "status", before: status.before.status, after: status.after.status, sensitive: false },
          {
            field: "closedOn",
            before: status.before.closedOn,
            after: status.after.closedOn,
            sensitive: false,
          },
          ...(settlement
            ? [
                { field: "settlement.kind", before: null, after: settlement.kind, sensitive: false },
                ...(settlement.kind === "transfer"
                  ? [
                      {
                        field: "settlement.toAccountId",
                        before: null,
                        after: settlement.toAccountId,
                        sensitive: false,
                      },
                    ]
                  : []),
                ...settlement.amounts.map((a) => ({
                  field: `settlement.${a.currency}`,
                  before: null,
                  // The canonical decimal, as the amount's own entries show it.
                  after: Money.of(a.balance, a.currency).toDecimalString(),
                  sensitive: false,
                })),
              ]
            : []),
        ],
        key,
      });
    },
    async settingsChanged(householdId, actorAccountId, accountId, changes, key) {
      await audit.record(householdId, {
        actor: { kind: "user", id: actorAccountId },
        channel: "web",
        entity: { type: "accounts.account", id: accountId },
        action: "update",
        changes: [...changes],
        key,
      });
    },
    async transferred(householdId, actorAccountId, accountId, transfer, key) {
      await audit.record(householdId, {
        actor: { kind: "user", id: actorAccountId },
        channel: "web",
        entity: { type: "accounts.account", id: accountId },
        action: "update",
        changes: [
          { field: "settlement.kind", before: null, after: "transfer", sensitive: false },
          { field: "settlement.toAccountId", before: null, after: transfer.toAccountId, sensitive: false },
          {
            field: `settlement.${transfer.currency}`,
            before: null,
            after: transfer.amount.toDecimalString(),
            sensitive: false,
          },
          { field: "settlement.entryId", before: null, after: transfer.entryId, sensitive: false },
        ],
        key,
      });
    },
    async adjustmentChanged(householdId, actor, channel, subaccount, before, after, key) {
      const value = (a: typeof before, field: "entryId" | "amount" | "date") =>
        a === null ? null : field === "amount" ? a.amount.toDecimalString() : a[field];
      await audit.record(householdId, {
        actor,
        channel,
        // One adjustment per currency of an account: its history is the subaccount's (FIN-12 FR 14).
        entity: { type: "accounts.balance-adjustment", id: subaccount.id },
        action: before === null ? "create" : after === null ? "delete" : "update",
        changes: [
          { field: "accountId", before: subaccount.accountId, after: subaccount.accountId, sensitive: false },
          { field: "currency", before: subaccount.currency, after: subaccount.currency, sensitive: false },
          ...(["entryId", "amount", "date"] as const).map((field) => ({
            field,
            before: value(before, field),
            after: value(after, field),
            sensitive: false,
          })),
        ],
        key,
      });
    },
  };
}
