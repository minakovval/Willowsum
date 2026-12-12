import type { AccountCreationGate, CategoryCreationGate } from "./modules/import-sessions/index.ts";
import { ApiProblem } from "./platform/http/problem.ts";

/**
 * IMP-08@main-flows FR 8 (owner, 2026-12-12; lead, 2026-12-12): «Створити рахунок» within an import needs the member's
 * import permission and the space's `accounts.manual` — its release flag (off: 403 FORBIDDEN) and its plan feature
 * (not in the plan: 402 PLAN_LIMIT_REACHED), the two checks the platform runs for the accounts routes. Outside the
 * modules because it wires the flags and the entitlements to import-sessions.
 */
const FUNCTION = "accounts.manual";

interface GateDeps {
  readonly flags: { isEnabled(householdId: string, flag: string): Promise<boolean> };
  readonly entitlements: { isEnabled(householdId: string, feature: string): Promise<boolean> };
}

const gateOf = (fn: string, deps: GateDeps): AccountCreationGate => ({
  async require(householdId) {
    if (!(await deps.flags.isEnabled(householdId, fn))) throw new ApiProblem("FORBIDDEN");
    if (!(await deps.entitlements.isEnabled(householdId, fn))) throw new ApiProblem("PLAN_LIMIT_REACHED");
  },
});

export function createAccountCreationGate(deps: GateDeps): AccountCreationGate {
  return gateOf(FUNCTION, deps);
}

/**
 * IMP-08@main-flows FR 9 (G3 part 3): «Створити категорію» within an import needs the same two checks as the categories
 * routes: the release flag `categories.tree` (off: 403 FORBIDDEN) and its plan feature (not in the plan: 402).
 */
export function createCategoryCreationGate(deps: GateDeps): CategoryCreationGate {
  return gateOf("categories.tree", deps);
}
