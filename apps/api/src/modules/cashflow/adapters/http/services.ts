import { AmountOutOfRangeError, type Money } from "@willowsum/domain-kernel";
import { servicesWithTodayOnce } from "../../../../platform/space-today.ts";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { ProtectedContext } from "../../../../platform/http/route.ts";
import { liveAdjustment, type CreditAccounts, type LoanInterest } from "../../../accounts/index.ts";
import type { BudgetAccounts } from "../../../budget/index.ts";
import type { TransactionCategories } from "../../../categorization/index.ts";
import type { CategoryDirectory } from "../../../categories/index.ts";
import type { FxReporting } from "../../../fx-rates/index.ts";
import type { GoalFlows, GoalSpends } from "../../../goals/index.ts";
import type { Ledger } from "../../../ledger/index.ts";
import type { Liabilities } from "../../../liabilities/index.ts";
import { defaultZoneTodays, SPACE_REPORTING_CURRENCY, type SpaceTodays } from "../../../household/index.ts";
import type { BudgetTransactions, CashflowMovements } from "../../../transactions/index.ts";
import type { TransferProposalSides } from "../../../transfer-matching/index.ts";
import {
  carriedLoanInterest,
  carriedLoanInterestAt,
  loanPairSides,
  loanSpending,
  type CashflowDeps,
  type CashflowFlowReads,
  type CashflowLoan,
  type CashflowReads,
  type LoanSpending,
} from "../../application/index.ts";

/** Amounts over 15 integer digits are not counted (the budget's rule, #565, #573). */
const tooBig = (m: Money) => m.amount.abs().truncated().toFixed().length > 15;

const BRAND = Symbol("willowsum-cashflow-services");

/** What the API process wires for the cashflow route (src/api.ts → `ctx.services`). */
export interface CashflowServices {
  readonly [BRAND]: true;
  readonly deps: CashflowDeps;
}

export interface CashflowPorts {
  readonly categories: Pick<CategoryDirectory, "categories">;
  /** FR 12 «рахунки бюджету»: the accounts the budget counts (module budget, «Рахунки бюджету»). */
  readonly budgetAccounts: BudgetAccounts;
  readonly transactions: BudgetTransactions;
  readonly categorization: TransactionCategories;
  readonly transfers: TransferProposalSides;
  readonly fx: Pick<FxReporting, "total">;
  /** Part b (FR 5–7, FR 10). */
  readonly movements: CashflowMovements;
  readonly goals: GoalFlows & GoalSpends;
  readonly credit: Pick<CreditAccounts, "list" | "listWithClosed">;
  readonly liabilities: Pick<Liabilities, "termsHistory">;
  readonly ledger: Pick<Ledger, "balancesAt" | "liveEntries">;
}

/**
 * FR 8, FR 12, FR 13 over the public interfaces of `categories`, `budget`, `transactions` (the shown transactions of
 * the accounts without transfers between own accounts, with their split parts), `categorization`, `transfer-matching`
 * (proposed pairs) and `fx-rates` (the rate of each date, the nearest one «приблизно», none — left out).
 *
 * FR 12 «рахунки бюджету»: the accounts the budget counts — the owner's switches of «Рахунки бюджету», else the
 * default kinds — read from module budget, so the net flow is the one of «Підсумок періоду» (#682, item 3).
 */
export function cashflowReads(ports: CashflowPorts): CashflowReads {
  return {
    categories: async (householdId) => [...(await ports.categories.categories(householdId))],
    accountIds: (householdId) => ports.budgetAccounts.includedAccountIds(householdId),
    transactions: (householdId, accountIds, from, to) =>
      ports.transactions.inPeriod(householdId, accountIds, from, to),
    categoriesOf: (householdId, ids) => ports.categorization.categoriesOf(householdId, ids),
    pendingTransferSides: (householdId, into) => ports.transfers.pendingSides(householdId, into),
    // The cap before any sum or conversion: the rates' reader adds the amounts up itself (#567, #573). An amount over
    // 15 integer digits, before or after conversion, is left out and counted with the unavailable ones — never a 500.
    async convert(amounts, currency) {
      const values: (Money | null)[] = amounts.map(() => null);
      let nearestRateCount = 0;
      const read = async (indexes: readonly number[]) => {
        const total = await ports.fx.total(
          indexes.map((i) => amounts[i]!),
          currency,
        );
        total.items.forEach((item, k) => {
          if (item.kind !== "rate-unavailable" && !tooBig(item.value)) values[indexes[k]!] = item.value;
        });
        nearestRateCount += total.nearestRateCount;
      };
      const kept = amounts.map((_, i) => i).filter((i) => !tooBig(amounts[i]!.amount));
      try {
        await read(kept);
      } catch (error) {
        if (!(error instanceof AmountOutOfRangeError)) throw error;
        // Many capped amounts at a big rate can still leave the money type in the reader's own sum: one by one.
        for (const i of kept)
          await read([i]).catch((e: unknown) => {
            if (!(e instanceof AmountOutOfRangeError)) throw e;
          });
      }
      return { values, nearestRateCount, unavailableCount: values.filter((v) => v === null).length };
    },
  };
}

/**
 * FR 5–7, FR 10 over the public interfaces of `transactions` (marked transfers, a loan account's operations), `goals`
 * (own accounts, «Внести» marks, spends), `accounts` (active loans and their wallets), `liabilities` (each loan's dated terms, one
 * read per loan) and `ledger` (what a loan's wallet owes on many dates, one read per loan).
 *
 * FR 6: FIN-01@PoC FR 2 has no brokerage accounts, so the space has none and investments are zero in this release; the
 * rule is in place for the release that adds them (lead decision 2026-11-20).
 */
export function cashflowFlowReads(ports: CashflowPorts): CashflowFlowReads {
  return {
    investmentAccountIds: async () => new Set<string>(),
    transfers: (householdId, from, to) => ports.movements.transfers(householdId, from, to),
    goalAccounts: (householdId) => ports.goals.ownAccounts(householdId),
    goalMarks: (householdId, from, to) => ports.goals.marks(householdId, from, to),
    async goalSpends(householdId, transactionIds) {
      const spent = await ports.goals.spent(householdId, transactionIds);
      return new Map([...spent].map(([id, s]) => [id, s.amount]));
    },
    async loans(householdId, options) {
      const loans: CashflowLoan[] = [];
      for (const a of await (options?.closed
        ? ports.credit.listWithClosed(householdId)
        : ports.credit.list(householdId))) {
        if (a.kind !== "loan") continue;
        const history = (await ports.liabilities.termsHistory(householdId, a.accountId)) ?? [];
        const currency = history.at(-1)?.terms.currency;
        const wallet = a.subaccounts.find((s) => s.currency === currency) ?? a.subaccounts[0];
        if (wallet)
          loans.push({
            accountId: a.accountId,
            currency: wallet.currency,
            ledgerAccountId: wallet.ledgerAccountId,
            openedOn: wallet.balanceDate,
            adjustedOn: (await liveAdjustment({ ledger: ports.ledger }, householdId, wallet))?.date ?? null,
            rates: history.map((p) => ({ validFrom: p.validFrom, annualRate: p.terms.annualRate })),
          });
      }
      return loans;
    },
    loanOperations: (householdId, accountIds, from, to) =>
      ports.movements.operations(householdId, accountIds, from, to),
    debtsAt: (householdId, ledgerAccountId, dates) =>
      ports.ledger.balancesAt(householdId, ledgerAccountId, dates),
  };
}

export function createCashflowServices(
  options: CashflowPorts & {
    readonly clock: { now(): number };
    /**
     * `today(space)` (module household, ARC-03@PoC FR 7, П-27): «сьогодні» in the space's own time zone. src/main.ts
     * always wires `createSpaceTodays`; without it (module tests) — household's `defaultZoneTodays`, never a zone of
     * this module's own.
     */
    readonly spaceToday?: SpaceTodays;
  },
): CashflowServices {
  const spaceToday = options.spaceToday ?? defaultZoneTodays(() => options.clock.now());
  return {
    [BRAND]: true,
    deps: {
      reads: { ...cashflowReads(options), ...cashflowFlowReads(options) },
      currency: SPACE_REPORTING_CURRENCY,
      today: (householdId) => spaceToday.today(householdId),
    },
  };
}

/**
 * FIN-01@PoC FR 26: the loans' calculated interest for the other modules, over the same reads as the report — wired in
 * src/main.ts. `carried` is accounts' `LoanInterest` port (the debt in «Рахунки», closing, «Оновити залишок»);
 * `carriedAt` — debt-payoff's (the debts of «Борги» at several dates); `spending` — budget's (the actuals of «Відсотки за
 * кредитами»). Each module declares its own port; this object fits all three.
 */
export interface CashflowLoanInterest extends LoanInterest {
  carriedAt(householdId: string, dates: readonly string[]): Promise<readonly ReadonlyMap<string, Money>[]>;
  spending(
    householdId: string,
    from: string,
    to: string,
    options?: { readonly budgetBankRows?: boolean },
  ): Promise<readonly LoanSpending[]>;
}

export function createLoanInterest(ports: CashflowPorts): CashflowLoanInterest {
  const reads = { ...cashflowReads(ports), ...cashflowFlowReads(ports) };
  return {
    carried: (householdId, today) => carriedLoanInterest(reads, householdId, today),
    carriedAt: (householdId, dates) => carriedLoanInterestAt(reads, householdId, dates),
    spending: (householdId, from, to, options) => loanSpending(reads, householdId, from, to, options),
  };
}

/**
 * BUD-08@poc FR 7 for the budget's figures and «Подушка безпеки» (owner decision 2026-12-28), wired in src/main.ts: the
 * transactions of the space that are a side of a proposed pair into a «Кредит» account, closed ones too. Each module
 * declares its own port; this object fits both.
 */
export interface PendingLoanPayments {
  of(householdId: string): Promise<ReadonlySet<string>>;
}

export function createPendingLoanPayments(
  ports: Pick<CashflowPorts, "transfers" | "credit">,
): PendingLoanPayments {
  return {
    of: (householdId) =>
      loanPairSides(
        async () =>
          (await ports.credit.listWithClosed(householdId))
            .filter((a) => a.kind === "loan")
            .map((a) => a.accountId),
        (into) => ports.transfers.pendingSides(householdId, into),
      ),
  };
}

/** The services of the cashflow route; without them (never in the API process) the route answers 500. */
export function cashflowServices(ctx: ProtectedContext): CashflowServices {
  const services = ctx.services as Partial<CashflowServices> | undefined;
  if (!services || services[BRAND] !== true) throw new ApiProblem("INTERNAL");
  return services as CashflowServices;
}

/**
 * The same services with `today(space)` read already (ARC-03@PoC FR 7, П-27): one read for the whole request, before
 * any transaction of this module (household's time zone is never read inside another module's locked transaction).
 */
export function cashflowServicesOnce(ctx: ProtectedContext): Promise<CashflowServices> {
  return servicesWithTodayOnce(ctx, cashflowServices(ctx), ctx.principal.householdId);
}
