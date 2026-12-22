import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { ProtectedContext } from "../../../../platform/http/route.ts";
import type { AuditLog } from "../../../audit/index.ts";
import { receiptsAudit } from "../audit.ts";
import type { ReceiptRates, ReceiptsDeps, ReceiptTransactionsPort } from "../../application/index.ts";

const BRAND = Symbol("willowsum-receipts-services");

/** What the API process wires for the receipts routes (src/api.ts → `ctx.services`). */
export interface ReceiptsServices {
  readonly [BRAND]: true;
  readonly deps: ReceiptsDeps;
}

export function createReceiptsServices(options: {
  readonly audit: Pick<AuditLog, "record">;
  readonly transactions: ReceiptTransactionsPort;
  readonly rates: ReceiptRates;
  readonly newId: () => string;
  readonly now: () => Date;
}): ReceiptsServices {
  return {
    [BRAND]: true,
    deps: {
      audit: receiptsAudit(options.audit),
      transactions: options.transactions,
      rates: options.rates,
      newId: options.newId,
      now: options.now,
    },
  };
}

/** The services of a receipts route; without them (never in the API process) the route answers 500. */
export function receiptsServices(ctx: ProtectedContext): ReceiptsServices {
  const services = ctx.services as Partial<ReceiptsServices> | undefined;
  if (!services || services[BRAND] !== true) throw new ApiProblem("INTERNAL");
  return services as ReceiptsServices;
}
