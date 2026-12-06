import type { Money } from "@willowsum/domain-kernel";
import type { ProposalDeps } from "./proposals.ts";

/**
 * IMP-03@PoC v2 FR 8, FR 24, AC24 — the two halves of «Поєднати вручну»: «Звідки · списання» lists the free debits,
 * «Куди · надходження» the free credits of the space, read as they are now; nothing is stored. Free: in no transfer, not
 * marked «Це переказ» (a flag of the system stays, FR 14), in no confirmed refund or hold pair (`paired`), posted,
 * shown, not split, not merged, not zero — a transaction already paired never appears in a half. «Поєднати в пару» is
 * the transactions module's `POST /v1/transactions/{id}/transfer`, which checks the same again under the rows' locks
 * with the 30 days between the sides (AC19, AC23).
 */

/** The most rows one half shows; `more` tells there are others (the half's filters narrow them). */
export const MANUAL_SIDES_MAX = 200;

export interface ManualSide {
  readonly transactionId: string;
  readonly accountId: string;
  readonly amount: Money;
  readonly date: string;
  readonly counterparty: string | null;
  readonly description: string | null;
}

/** A half's filters (FR 24): the period, the accounts, the amount without sign, the text. */
export interface ManualSidesFilter {
  readonly direction: "outflow" | "inflow";
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly accountIds?: readonly string[] | undefined;
  readonly amountFrom?: string | undefined;
  readonly amountTo?: string | undefined;
  /** FR 24's preset «Сума»: only the rows in this currency are held to the amount range. */
  readonly amountCurrency?: string | undefined;
  readonly search?: string | undefined;
}

export interface ManualSideDeps extends ProposalDeps {
  readonly candidates: ProposalDeps["candidates"] & {
    /** The transactions module's `TransferCandidates.manualSides`. */
    manualSides(
      householdId: string,
      query: ManualSidesFilter & { readonly exclude: readonly string[]; readonly limit: number },
    ): Promise<readonly ManualSide[]>;
  };
}

export async function listManualSides(
  deps: ManualSideDeps,
  householdId: string,
  filter: ManualSidesFilter,
): Promise<{ readonly items: readonly ManualSide[]; readonly more: boolean }> {
  const paired = deps.paired ? await deps.paired(householdId) : new Set<string>();
  const rows = await deps.candidates.manualSides(householdId, {
    ...filter,
    exclude: [...paired],
    limit: MANUAL_SIDES_MAX + 1,
  });
  return { items: rows.slice(0, MANUAL_SIDES_MAX), more: rows.length > MANUAL_SIDES_MAX };
}
