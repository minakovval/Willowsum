// Public interface of the cashflow module (ARC-01 FR 2). Other modules import only this file.
import { defineModule } from "../../platform/modules/define.ts";
import { cashflowRoutes } from "./adapters/index.ts";

export const cashflowModule = defineModule({
  name: "cashflow",
  publishes: [],
  consumes: [],
  routes: cashflowRoutes,
});

export {
  createCashflowServices,
  createLoanInterest,
  createPendingLoanPayments,
  type CashflowLoanInterest,
  type PendingLoanPayments,
  type CashflowPorts,
  type CashflowServices,
} from "./adapters/index.ts";
