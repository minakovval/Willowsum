import type { Money } from "@willowsum/domain-kernel";
import { servicesWithTodayOnce } from "../../../../platform/space-today.ts";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { ProtectedContext } from "../../../../platform/http/route.ts";
import { logEvent } from "../../../../platform/telemetry/signals.ts";
import type { CreditAccounts } from "../../../accounts/index.ts";
import type { AuditLog } from "../../../audit/index.ts";
import type { FxReporting } from "../../../fx-rates/index.ts";
import { defaultZoneTodays, type SpaceTodays } from "../../../household/index.ts";
import type { Ledger } from "../../../ledger/index.ts";
import type { Liabilities } from "../../../liabilities/index.ts";
import {
  applyHandOff,
  PLAN_ENTITY,
  type Debt,
  type DebtSource,
  type PlanDeps,
  type PlanHandOff,
  type PlansAudit,
} from "../../application/index.ts";

const BRAND = Symbol("willowsum-debt-payoff-services");

/** How far back «Погашено N %» looks for the largest debt at a month's end (lead decision): 120 months. */
const START_LOOKBACK_MONTHS = 120;

export interface DebtPayoffServices {
  readonly [BRAND]: true;
  readonly deps: PlanDeps & {
    readonly debts: DebtSource;
    /** «Сьогодні» of the space — `today(space)`, module household (ARC-03@PoC FR 7, П-27). */
    readonly today: (householdId: string) => Promise<string>;
    /** The totals of «Борги» in the reporting currency (BUD-19@PoC FR 9). */
    readonly fx: Pick<FxReporting, "total">;
  };
  readonly audit: PlansAudit;
}

/**
 * FIN-01@PoC FR 26: the interest calculated on each loan's payments that its journal lacks, at each of `dates` (none
 * after today), by the journal account of the loan's wallet (positive — owed). Module cashflow answers it (src/main.ts);
 * without it the debt is the journal's.
 */
export interface DebtLoanInterest {
  carriedAt(householdId: string, dates: readonly string[]): Promise<readonly ReadonlyMap<string, Money>[]>;
}

/** The last day of the month before `date`'s (YYYY-MM-DD). */
function endOfPreviousMonth(date: string): string {
  const [y, m] = date.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
}

/** The month ends after `from` up to and including `to` (both YYYY-MM-DD), the latest `max` of them. */
function monthEnds(from: string, to: string, max: number): string[] {
  const ends: string[] = [];
  for (let end = to; end > from && ends.length < max; end = endOfPreviousMonth(end)) ends.push(end);
  return ends;
}

/**
 * The debts of the space (FR 11): its active credit cards and loans (accounts), each with its liability's rate and
 * payment (liabilities) and what is owed — the journal's natural balance of its wallet (a liability's: credits less
 * debits) in the liability's currency; a loan's with the interest calculated on its payments that the journal lacks
 * (FIN-01@PoC FR 26, `loanInterest`), as «Рахунки» shows it — today, at last month's end and at the month ends «Погашено
 * N %» looks back on, from one calculation.
 */
export function debtSource(
  accounts: CreditAccounts,
  liabilities: Pick<Liabilities, "forAccount">,
  ledger: Pick<Ledger, "balanceAt">,
  loanInterest?: DebtLoanInterest,
): DebtSource {
  return {
    async debts(householdId, today) {
      const lastMonth = endOfPreviousMonth(today);
      const listed = [];
      for (const account of await accounts.list(householdId)) {
        const liability = await liabilities.forAccount(householdId, account.accountId);
        const wallet =
          account.subaccounts.find((s) => s.currency === liability?.currency) ?? account.subaccounts[0];
        if (!wallet) continue;
        const ends = monthEnds(wallet.balanceDate, lastMonth, START_LOOKBACK_MONTHS);
        listed.push({ account, liability, wallet, ends });
      }
      // FIN-01 FR 26: one calculation of the loans' interest for every date read below.
      const loanDates = [
        ...new Set(
          listed
            .filter((l) => l.account.kind === "loan")
            .flatMap((l) => [today, lastMonth, l.wallet.balanceDate, ...l.ends])
            .filter((d) => d <= today),
        ),
      ];
      const carried =
        loanInterest && loanDates.length > 0 ? await loanInterest.carriedAt(householdId, loanDates) : [];
      const interestOn = new Map(loanDates.map((d, i) => [d, carried[i]] as const));
      const result: Debt[] = [];
      for (const { account, liability, wallet, ends } of listed) {
        const owed = async (date: string) => {
          const journal = await ledger.balanceAt(householdId, wallet.ledgerAccountId, date);
          const interest =
            account.kind === "loan" ? interestOn.get(date)?.get(wallet.ledgerAccountId) : undefined;
          return interest ? journal.plus(interest) : journal;
        };
        const balance = await owed(today);
        const opening = await owed(wallet.balanceDate);
        const balanceLastMonth = lastMonth < wallet.balanceDate ? opening : await owed(lastMonth);
        let startBalance = opening.compare(balance) >= 0 ? opening : balance;
        for (const end of ends) {
          const debt = end === lastMonth ? balanceLastMonth : await owed(end);
          if (debt.compare(startBalance) > 0) startBalance = debt;
        }
        result.push({
          accountId: account.accountId,
          kind: account.kind,
          name: account.name,
          currency: wallet.currency,
          balance,
          balanceLastMonth,
          startBalance,
          annualRate: liability?.annualRate ?? null,
          rateVariable: liability?.rateVariable ?? false,
          monthlyPayment:
            liability?.monthlyPayment && liability.monthlyPayment.currency === wallet.currency
              ? liability.monthlyPayment
              : null,
        });
      }
      return result;
    },
  };
}

/** The plans' entries in the space's own log (BUD-19 «Права доступу», П-10): amounts and rates are not personal data. */
export function plansAudit(audit: Pick<AuditLog, "record">): PlansAudit {
  return {
    async record(householdId, handOff, key) {
      await audit.record(householdId, {
        actor: { kind: "user", id: handOff.actorAccountId },
        channel: "web",
        entity: { type: PLAN_ENTITY, id: handOff.entityId },
        action: handOff.action,
        changes: handOff.changes.map((c) => ({ ...c, sensitive: false })),
        key,
      });
    },
  };
}

export function createDebtPayoffServices(options: {
  readonly accounts: CreditAccounts;
  readonly liabilities: Pick<Liabilities, "forAccount">;
  readonly ledger: Pick<Ledger, "balanceAt">;
  readonly fx: Pick<FxReporting, "total">;
  readonly audit: Pick<AuditLog, "record">;
  readonly clock: { now(): number };
  readonly newId: () => string;
  /** FIN-01@PoC FR 26: a loan's calculated interest (module cashflow); none — the journal's debt alone. */
  readonly loanInterest?: DebtLoanInterest;
  /**
   * `today(space)` (module household, ARC-03@PoC FR 7, П-27): «сьогодні» in the space's own time zone. src/main.ts
   * always wires `createSpaceTodays`; without it (module tests) — household's `defaultZoneTodays`, never a zone of
   * this module's own.
   */
  readonly spaceToday?: SpaceTodays;
}): DebtPayoffServices {
  const spaceToday = options.spaceToday ?? defaultZoneTodays(() => options.clock.now());
  return {
    [BRAND]: true,
    deps: {
      newId: options.newId,
      fx: options.fx,
      today: (householdId) => spaceToday.today(householdId),
      debts: debtSource(options.accounts, options.liabilities, options.ledger, options.loanInterest),
    },
    audit: plansAudit(options.audit),
  };
}

/** The services of a debt-payoff route; without them (never in the API process) the route answers 500. */
export function debtPayoffServices(ctx: ProtectedContext): DebtPayoffServices {
  const services = ctx.services as Partial<DebtPayoffServices> | undefined;
  if (!services || services[BRAND] !== true) throw new ApiProblem("INTERNAL");
  return services as DebtPayoffServices;
}

/**
 * The same services with `today(space)` read already (ARC-03@PoC FR 7, П-27): one read for the whole request, before
 * any transaction of this module (household's time zone is never read inside another module's locked transaction).
 */
export function debtPayoffServicesOnce(ctx: ProtectedContext): Promise<DebtPayoffServices> {
  return servicesWithTodayOnce(ctx, debtPayoffServices(ctx), ctx.principal.householdId);
}

/**
 * ARC-04 FR 2: the audit entry of a committed change, right away. A failure is no failure of the request: the plan is
 * saved and its job is in the queue, so the worker writes the entry (WARN `debt_payoff.hand_off_deferred`, class only).
 */
export async function handOffNow(
  audit: PlansAudit,
  householdId: string,
  handOffs: readonly PlanHandOff[],
): Promise<void> {
  try {
    for (const handOff of handOffs) await applyHandOff(audit, householdId, handOff);
  } catch (error) {
    logEvent("debt_payoff.hand_off_deferred", "warn", {
      "ws.module": "debt-payoff",
      "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
    });
  }
}
