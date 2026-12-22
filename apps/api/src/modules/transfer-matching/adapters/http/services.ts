import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { ProtectedContext } from "../../../../platform/http/route.ts";
import type {
  CounterpartDeps,
  HoldDeps,
  ManualSideDeps,
  ObviousPairs,
  OneSidedDeps,
  RefundDeps,
} from "../../application/index.ts";

/** The proposals' ports with FR 24's counterparts of one transaction and the halves of «Поєднати вручну» (PoC v2). */
type PairingDeps = CounterpartDeps & ManualSideDeps;

const BRAND = Symbol("willowsum-transfer-matching-services");

/**
 * What the API process wires for the transfer-matching routes (src/api.ts → `ctx.services`): the transactions module's
 * candidate pairs (and FR 24's counterparts of one transaction) and the official rates of fx-rates. The caller's space comes from `ctx.principal`.
 */
export interface TransferMatchingServices {
  readonly [BRAND]: true;
  readonly deps: PairingDeps;
  /**
   * IMP-03@PoC FR 14, FR 18, FR 23 (row 242): «Односторонні», «Підтверджені» and «Шукати пари знову»; null when not
   * wired — those routes answer 500.
   */
  readonly oneSided: OneSidedDeps | null;
  /**
   * IMP-03@PoC FR 5, FR 10 (refund part): the «повернення» pairs — the transactions module's refund reads and the
   * categorization module's refund category; null when not wired — the proposals list has no refund pairs and the
   * confirm and unpair routes answer 500.
   */
  readonly refunds: RefundDeps | null;
  /**
   * IMP-03@PoC FR 5, FR 11 (hold part): the «холд → списання» pairs — the transactions module's hold reads and its hide /
   * show of the hold; null when not wired — the proposals list has no hold pairs and the routes answer 500.
   */
  readonly holds: HoldDeps | null;
  /** IMP-03@PoC FR 25–30: «Очевидна пара»; null when not wired — nothing is joined, the confidence is as scored. */
  readonly obvious: ObviousPairs | null;
}

/**
 * `deps`: the proposals' (`ProposalDeps`), the candidates with IMP-03 FR 24's `counterpartsOf` and `manualSides`, and the one-sided
 * transfers' ports (`oneSided`).
 */
export function createTransferMatchingServices(
  deps: PairingDeps & {
    readonly oneSided?: OneSidedDeps;
    readonly refunds?: RefundDeps;
    readonly holds?: HoldDeps;
    readonly obvious?: ObviousPairs;
  },
): TransferMatchingServices {
  const { oneSided, refunds, holds, obvious, ...rest } = deps;
  return {
    [BRAND]: true,
    deps: rest,
    oneSided: oneSided ?? null,
    refunds: refunds ?? null,
    holds: holds ?? null,
    obvious: obvious ?? null,
  };
}

/** The services of a transfer-matching route; without them (never in the API process) the route answers 500. */
export function transferMatchingServices(ctx: ProtectedContext): TransferMatchingServices {
  const services = ctx.services as Partial<TransferMatchingServices> | undefined;
  if (!services || services[BRAND] !== true) throw new ApiProblem("INTERNAL");
  return services as TransferMatchingServices;
}
