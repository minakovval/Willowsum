import type { AccountCreationGate } from "./modules/import-sessions/index.ts";
import { ApiProblem } from "./platform/http/problem.ts";

/**
 * IMP-08@main-flows FR 8 (owner, 2026-12-12; lead, 2026-12-12): «Створити рахунок» within an import needs the member's
 * import permission and the space's `accounts.manual` — its release flag (off: 403 FORBIDDEN) and its plan feature
 * (not in the plan: 402 PLAN_LIMIT_REACHED), the two checks the platform runs for the accounts routes. Outside the
 * modules because it wires the flags and the entitlements to import-sessions.
 */
const FUNCTION = "accounts.manual";

export function createAccountCreationGate(deps: {
  readonly flags: { isEnabled(householdId: string, flag: string): Promise<boolean> };
  readonly entitlements: { isEnabled(householdId: string, feature: string): Promise<boolean> };
}): AccountCreationGate {
  return {
    async require(householdId) {
      if (!(await deps.flags.isEnabled(householdId, FUNCTION))) throw new ApiProblem("FORBIDDEN");
      if (!(await deps.entitlements.isEnabled(householdId, FUNCTION)))
        throw new ApiProblem("PLAN_LIMIT_REACHED");
    },
  };
}
