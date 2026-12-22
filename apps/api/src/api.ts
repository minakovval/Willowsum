/**
 * The HTTP API of the `api` role (ARC-07): the platform routes plus every module's routes, checked by
 * feature-flags (kill switch of the module, flag of the function — CICD-06), access-scope (role and scope)
 * and plan-catalog (feature key). Outside src/platform, because it wires modules to the platform API layer.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { checkPermission, PERMISSION_KEYS } from "./modules/access-scope/index.ts";
import type { AccountsServices } from "./modules/accounts/index.ts";
import type { BulkActionsServices } from "./modules/bulk-actions/index.ts";
import type { CategoriesServices } from "./modules/categories/index.ts";
import type { DebtPayoffServices } from "./modules/debt-payoff/index.ts";
import type { ImportRecipesServices } from "./modules/import-recipes/index.ts";
import type { ImportSessionsServices } from "./modules/import-sessions/index.ts";
import type { GoalsServices } from "./modules/goals/index.ts";
import type { SavedViewsServices } from "./modules/saved-views/index.ts";
import type { BudgetServices } from "./modules/budget/index.ts";
import type { CashflowServices } from "./modules/cashflow/index.ts";
import type { CategorizationServices } from "./modules/categorization/index.ts";
import type { MerchantsServices } from "./modules/merchants/index.ts";
import type { RecurringServices } from "./modules/recurring/index.ts";
import { FLAG_KEYS, FLAGS, type FlagRuntime } from "./modules/feature-flags/index.ts";
import type { DataErasureServices } from "./modules/data-erasure/index.ts";
import type { HouseholdServices, HouseholdSpaces } from "./modules/household/index.ts";
import type { TransactionsServices } from "./modules/transactions/index.ts";
import type { TransferMatchingServices } from "./modules/transfer-matching/index.ts";
import type { DuplicateMatchingServices } from "./modules/duplicate-matching/index.ts";
import {
  authenticateSession,
  firstSpaceOwnerOf,
  SESSION_COOKIE,
  type IdentityServices,
} from "./modules/identity/index.ts";
import { modules } from "./modules/index.ts";
import { createEntitlements, FEATURE_KEYS, type EntitlementSource } from "./modules/plan-catalog/index.ts";
import type { ModuleDatabase } from "./platform/db/module-db.ts";
import { registerApi, type ApiOptions } from "./platform/http/api.ts";
import { ApiProblem } from "./platform/http/problem.ts";
import { clientAddressKey } from "./platform/http/rate-limit.ts";
import { cookieContext, readSessionCookie } from "./platform/http/cookies.ts";
import { moduleIdempotencyStore } from "./platform/http/idempotency.ts";
import { platformRoutes } from "./platform/http/meta.ts";
import { requestedSpace, type ApiRoute, type Principal } from "./platform/http/route.ts";
import { reportServerErrorToTelemetry } from "./platform/telemetry/errors.ts";
import { requestTraceId } from "./platform/telemetry/http.ts";

/** Every route of the API, in registry order: what is served and what the contract describes. */
export const apiRoutes: readonly ApiRoute[] = [...platformRoutes, ...modules.flatMap((m) => m.routes ?? [])];

export interface ApiWiring {
  readonly databases: { for(module: string): ModuleDatabase };
  readonly entitlements: EntitlementSource;
  /** Flags and kill switches (feature-flags: `createFlagRuntimeFor(databases.for("feature-flags"))`). */
  readonly flags: Pick<FlagRuntime, "isModuleAvailable" | "isEnabled"> &
    Partial<Pick<FlagRuntime, "moduleState" | "isEnabledForAll">>;
  /**
   * The identity module's ports and settings (ACC-01): mail, CAPTCHA, clock, web origin. Omitted: its public
   * routes answer 500 (never in the API process, main.ts wires them).
   */
  readonly identity?: IdentityServices;
  /**
   * The household module's spaces (ACC-01 part c): with `identity`, the caller of a protected route is the account
   * of the session cookie in its space with its role there.
   */
  readonly spaces?: Pick<HouseholdSpaces, "membershipOf" | "ensureFirstSpace">;
  /** The data-erasure module's ports («clear all data», NFR-12 / ACC-07). Omitted: its routes answer 500. */
  readonly dataErasure?: DataErasureServices;
  /** The household module's ports (ACC-08: the space's audit log for a rename). Omitted: its writes answer 500. */
  readonly household?: HouseholdServices;
  /**
   * The accounts module's ports (FIN-01: ledger, liabilities, the space's key for the number, audit log, clock).
   * Omitted: its routes answer 500.
   */
  readonly accounts?: AccountsServices;
  /**
   * The transactions module's ports (FIN-03: the accounts directory, ledger, list totals, audit log, clock).
   * Omitted: its routes answer 500.
   */
  readonly transactions?: TransactionsServices;
  /** The categories module's ports (BUD-01: the audit log, clock). Omitted: its routes answer 500. */
  readonly categories?: CategoriesServices;
  /** The goals module's ports (BUD-05: the accounts directory and the journal for balances, audit log, clock). */
  readonly goals?: GoalsServices;
  /** The saved-views module's ports (DAT-01@accounts FR 7, FR 9: the audit log, ids). Omitted: its routes answer 500. */
  readonly savedViews?: SavedViewsServices;
  /** The budget module's ports (BUD-02: categories, accounts, transactions, categorization, rates, audit log, clock). */
  readonly budget?: BudgetServices;
  /** The cashflow module's ports (BUD-08: categories, accounts, transactions, categorization, transfer proposals, rates). */
  readonly cashflow?: CashflowServices;
  /** The debt-payoff module's ports (BUD-19: the credit accounts, liabilities, the journal, audit log, clock). */
  readonly debtPayoff?: DebtPayoffServices;
  /** The import-sessions module's ports (IMP-01: file-storage's originals, the audit log, clock). */
  readonly importSessions?: ImportSessionsServices;
  /** The import-recipes module's ports (IMP-06: the space keys for the account value, the audit log, clock). */
  readonly importRecipes?: ImportRecipesServices;
  /**
   * The categorization module's ports (BUD-01 b: the transactions lookup, the category directory, the audit log).
   * Omitted: its routes answer 500.
   */
  readonly categorization?: CategorizationServices;
  /** The merchants module's ports (BUD-14 a: the transactions' texts, the audit log). Omitted: its routes answer 500. */
  readonly merchants?: MerchantsServices;
  /**
   * The recurring module's ports (BUD-07 a1: the transactions' history, the merchants, the accounts' kinds, clock).
   * Omitted: its routes answer 500.
   */
  readonly recurring?: RecurringServices;
  /**
   * The bulk-actions module's ports (DAT-03: the targets and actions of the selection panels, the audit log, clock).
   * Omitted: its routes answer 500.
   */
  readonly bulkActions?: BulkActionsServices;
  /**
   * The transfer-matching module's ports (FIN-03: the transactions module's candidate pairs, the official rates).
   * Omitted: its routes answer 500.
   */
  readonly transferMatching?: TransferMatchingServices;
  /** The duplicate-matching module's ports (FIN-03: the transactions module's candidate pairs). Omitted: 500. */
  readonly duplicateMatching?: DuplicateMatchingServices;
  /** Served over HTTPS only (staging, production): session cookies are always `__Secure-`. */
  readonly deployed?: boolean;
  /** The session of a request; by default the session cookie (with identity and spaces), else nobody. */
  readonly authenticate?: (request: FastifyRequest) => Promise<Principal | null>;
  readonly supportId?: ApiOptions["supportId"];
  readonly reportError?: ApiOptions["reportError"];
  /** Rate limits (NFR-14): omitted — on, counters in this process; `"off"` only for a load test. */
  readonly rateLimits?: ApiOptions["rateLimits"];
  /** Origins whose pages may send writes (NFR-15 FR 5); omitted — none. */
  readonly allowedOrigins?: ApiOptions["allowedOrigins"];
}

export function apiOptions(wiring: ApiWiring): ApiOptions {
  const entitlements = createEntitlements(wiring.entitlements);
  return {
    routes: apiRoutes,
    authenticate: wiring.authenticate ?? sessionAuthenticator(wiring),
    moduleAvailable: (module) => wiring.flags.isModuleAvailable(module),
    ...(wiring.flags.moduleState
      ? { moduleState: (module: string) => wiring.flags.moduleState!(module) }
      : {}),
    checkFlag: (principal, flag) => wiring.flags.isEnabled(principal.householdId, flag),
    ...(wiring.flags.isEnabledForAll
      ? { checkFlagForAll: (flag: string) => wiring.flags.isEnabledForAll!(flag) }
      : {}),
    services: (module) =>
      module === "identity"
        ? wiring.identity
        : module === "data-erasure"
          ? wiring.dataErasure
          : module === "household"
            ? wiring.household
            : module === "accounts"
              ? wiring.accounts
              : module === "transactions"
                ? wiring.transactions
                : module === "categories"
                  ? wiring.categories
                  : module === "categorization"
                    ? wiring.categorization
                    : module === "bulk-actions"
                      ? wiring.bulkActions
                      : module === "transfer-matching"
                        ? wiring.transferMatching
                        : module === "duplicate-matching"
                          ? wiring.duplicateMatching
                          : module === "goals"
                            ? wiring.goals
                            : module === "debt-payoff"
                              ? wiring.debtPayoff
                              : module === "merchants"
                                ? wiring.merchants
                                : module === "recurring"
                                  ? wiring.recurring
                                  : module === "budget"
                                    ? wiring.budget
                                    : module === "cashflow"
                                      ? wiring.cashflow
                                      : module === "import-sessions"
                                        ? wiring.importSessions
                                        : module === "import-recipes"
                                          ? wiring.importRecipes
                                          : module === "saved-views"
                                            ? wiring.savedViews
                                            : undefined,
    secureCookies: wiring.deployed ?? false,
    checkPermission: (principal, permission) => checkPermission(principal, permission),
    checkFeature: (principal, feature) => entitlements.isEnabled(principal.householdId, feature),
    ...(wiring.dataErasure
      ? {
          spaceClearing: (principal: Principal) =>
            wiring.dataErasure!.clearData.clearing(principal.householdId),
        }
      : {}),
    permissions: new Set(PERMISSION_KEYS),
    features: new Set(FEATURE_KEYS),
    flags: new Set(FLAG_KEYS),
    flagRequires: (flag) =>
      Object.hasOwn(FLAGS, flag)
        ? (FLAGS[flag as keyof typeof FLAGS] as { requires?: string }).requires
        : undefined,
    databases: wiring.databases,
    idempotency: (module) => moduleIdempotencyStore(wiring.databases.for(module)),
    // ARC-09: the support id of a problem is the request's trace id; server errors go to telemetry.
    supportId: wiring.supportId ?? requestTraceId,
    reportError: wiring.reportError ?? reportServerErrorToTelemetry,
    ...(wiring.rateLimits !== undefined ? { rateLimits: wiring.rateLimits } : {}),
    ...(wiring.allowedOrigins !== undefined ? { allowedOrigins: wiring.allowedOrigins } : {}),
  };
}

const IDENTITY_FLAG = "identity.sign-in";

/**
 * The caller of a protected route (ACC-01 part c; ADR-0010): the live session of the cookie (identity), then the
 * account's space and role (household). The space is the account's earliest one, or the one the request names in
 * `Willowsum-Space` after the membership check (ACC-08@accounts); nothing else of the request chooses it (П-5). While
 * identity is switched off (kill switch) or its flag is not on for everyone, no session is served: the switch
 * that hides sign-in also signs everybody out of the API.
 */
function sessionAuthenticator(wiring: ApiWiring): (request: FastifyRequest) => Promise<Principal | null> {
  const { identity, spaces } = wiring;
  if (!identity || !spaces) return async () => null;
  const db = wiring.databases.for("identity");
  return async (request) => {
    const token = readSessionCookie(
      request,
      SESSION_COOKIE,
      cookieContext(request, wiring.deployed ?? false),
    );
    if (token === undefined) return null;
    if (!(await wiring.flags.isModuleAvailable("identity"))) return null;
    if (!(await (wiring.flags.isEnabledForAll?.(IDENTITY_FLAG) ?? Promise.resolve(false)))) return null;
    // The request's address and device: the journal's entry when this check ends a lapsed session (ACC-04).
    const account = await authenticateSession(identity, db, token, {
      clientAddress: clientAddressKey(request.ip),
      userAgent: (request.headers["user-agent"] ?? "").slice(0, 512),
    });
    if (!account) return null;
    // ACC-08@accounts FR 2, FR 7: the space the request names, only if the account belongs to it; a space of others
    // and a space that does not exist answer the same «not found» (AC4).
    const named = requestedSpace(request.headers);
    let membership = await spaces.membershipOf(account.accountId, named);
    if (!membership) {
      if (named !== undefined) throw new ApiProblem("NOT_FOUND");
      // A return to a live session with no space, as after «clear all data»: the first-sign-in rule (ACC-07 FR 2,
      // ACC-08@accounts FR 10) makes one, once.
      const owner = await firstSpaceOwnerOf(db, account.accountId);
      if (owner) await spaces.ensureFirstSpace(owner);
      membership = await spaces.membershipOf(account.accountId);
      if (!membership) return null;
    }
    return {
      userId: account.accountId,
      householdId: membership.householdId,
      role: membership.role,
      scoped: false,
    };
  };
}

export function mountApi(app: FastifyInstance, wiring: ApiWiring): void {
  registerApi(app, apiOptions(wiring));
}
