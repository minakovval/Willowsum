// The one place where API tests build the server's parts (issue #2782; guard:
// tools/test-guards/api-server.mjs, its exceptions: hand-built-servers.json).
//
//   const parts = testParts(db, { now: () => NOW });
//   app = testServer(db, { accounts: parts.accounts(), transactions: parts.transactions({ flags }) });
//
// A new MANDATORY part is added here only:
//   1. a new required option of a `create<X>Services`: give it its default in that service's function below;
//   2. a new service in `ApiWiring`: add its function below (the guard then asks tests to use it);
//   3. a new part that several services share: add it to `PartOverrides` and to `shared` below.
// Only REQUIRED options get a default. An optional one is the test's own choice, so that a test never starts to
// check something it did not ask for; `undefined` passed for any option counts as «not passed».
import { randomBytes, randomUUID } from "node:crypto";
import { mountApi, type ApiWiring } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { syntheticCaptchaVerifier } from "../src/platform/adapters/captcha/index.ts";
import { syntheticMailSender } from "../src/platform/adapters/mail/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { syntheticBreachedPasswords } from "../src/platform/adapters/password-breach/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { buildServer, type ServerOptions } from "../src/platform/process/server.ts";
import {
  createAccountDirectory,
  createAccountList,
  createAccountsServices,
  createCreditAccounts,
} from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createBudgetAccounts, createBudgetServices } from "../src/modules/budget/index.ts";
import { createBulkActionsServices } from "../src/modules/bulk-actions/index.ts";
import { createCashflowServices } from "../src/modules/cashflow/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createCategorizationServices,
  createTransactionCategories,
} from "../src/modules/categorization/index.ts";
import { createDataErasureServices } from "../src/modules/data-erasure/index.ts";
import { createDebtPayoffServices } from "../src/modules/debt-payoff/index.ts";
import { createDuplicateMatchingServices } from "../src/modules/duplicate-matching/index.ts";
import { createFileStorage, linkKey } from "../src/modules/file-storage/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import { createGoalFlows, createGoalSpends, createGoalsServices } from "../src/modules/goals/index.ts";
import {
  createHouseholdServices,
  createSpaceKeys,
  createSpaceTodays,
} from "../src/modules/household/index.ts";
import { createIdentityServices } from "../src/modules/identity/index.ts";
import { createImportRecipesServices } from "../src/modules/import-recipes/index.ts";
import { createImportSessionsServices } from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createMerchantDirectory, createMerchantsServices } from "../src/modules/merchants/index.ts";
import { createRecurringServices } from "../src/modules/recurring/index.ts";
import type { ReportsServices } from "../src/modules/reports/index.ts";
import { createSavedViewsServices } from "../src/modules/saved-views/index.ts";
import {
  createBudgetTransactions,
  createCashflowMovements,
  createTransactionHistory,
  createTransactionLookup,
  createTransactionsServices,
  createTransactionTexts,
  createTransferCandidates,
  createDuplicateCandidates,
} from "../src/modules/transactions/index.ts";
import {
  createTransferMatchingServices,
  createTransferProposalSides,
} from "../src/modules/transfer-matching/index.ts";
import { bulkActionsServicesFor } from "../src/wiring.ts";
import { fakeFlags, testAuthenticate } from "./http.ts";
import { householdSpaces, type RealModulesDatabase } from "./real-modules.ts";

/** The origin the tests' requests come from. */
export const WEB = "http://localhost:5173";

type Options<F extends (...args: never[]) => unknown> = Partial<Parameters<F>[0]>;
type Database = Pick<RealModulesDatabase, "databases">;
type Clock = { now(): number };

/** Shared parts a test may bring itself — to watch it, to break it or to use it beside the server. */
export interface PartOverrides {
  readonly now?: () => number;
  readonly clock?: Clock;
  readonly newId?: () => string;
  readonly audit?: AuditLog;
  readonly ledger?: ReturnType<typeof createLedger>;
  readonly keys?: ReturnType<typeof createSpaceKeys>;
  readonly liabilities?: ReturnType<typeof createLiabilities>;
  readonly fx?: ReturnType<typeof createFxReporting>;
  readonly fxRates?: ReturnType<typeof createFxRates>;
  readonly totals?: ReturnType<typeof createListTotals>;
  readonly accountDirectory?: ReturnType<typeof createAccountDirectory>;
  readonly categoryDirectory?: ReturnType<typeof createCategoryDirectory>;
  readonly transactionLookup?: ReturnType<typeof createTransactionLookup>;
  readonly files?: ReturnType<typeof createFileStorage>;
}

/** The server's parts over a test database: shared ones (each made on first use) and every service of `ApiWiring`. */
export function testParts(db: Database, own: PartOverrides = {}) {
  const made = new Map<string, unknown>();
  const once = <T>(name: string, given: T | undefined, make: () => T): T => {
    if (given !== undefined) return given;
    if (!made.has(name)) made.set(name, make());
    return made.get(name) as T;
  };
  const module = (name: string) => db.databases.for(name);
  const newId = own.newId ?? randomUUID;
  const clock: Clock = own.clock ?? { now: own.now ?? (() => Date.now()) };
  const now = own.now ?? (() => clock.now());

  const shared = {
    clock,
    now,
    newId,
    get audit() {
      return once("audit", own.audit, () => createAuditLog(module("audit")));
    },
    get ledger() {
      return once("ledger", own.ledger, () => createLedger(module("ledger")));
    },
    get keys() {
      return once("keys", own.keys, () =>
        createSpaceKeys(module("household"), shared.audit, localKeyManagement()),
      );
    },
    get liabilities() {
      return once("liabilities", own.liabilities, () =>
        createLiabilities(module("liabilities"), shared.audit),
      );
    },
    get fx() {
      return once("fx", own.fx, () => createFxReporting({ db: module("fx-rates"), now }));
    },
    get fxRates() {
      return once("fxRates", own.fxRates, () => createFxRates({ db: module("fx-rates"), now }));
    },
    get totals() {
      return once("totals", own.totals, () =>
        createListTotals({ rates: officialDatedRates(shared.fxRates), now }),
      );
    },
    get accountDirectory() {
      return once("accountDirectory", own.accountDirectory, () => createAccountDirectory(module("accounts")));
    },
    get categoryDirectory() {
      return once("categoryDirectory", own.categoryDirectory, () =>
        createCategoryDirectory({ db: module("categories"), audit: shared.audit, newId }),
      );
    },
    get transactionLookup() {
      return once("transactionLookup", own.transactionLookup, () =>
        createTransactionLookup(module("transactions")),
      );
    },
    get files() {
      return once("files", own.files, () =>
        createFileStorage({
          db: module("file-storage"),
          audit: shared.audit,
          keys: shared.keys,
          objects: memoryObjectStorage(),
          linkKey: linkKey(randomBytes(32)),
          now: () => new Date(now()),
        }),
      );
    },
  };

  const creditAccounts = () => createCreditAccounts(module("accounts"));
  const transactionCategories = () => createTransactionCategories(module("categorization"));
  const transferCandidates = () => createTransferCandidates(module("transactions"));
  const rates = (requests: Parameters<ReturnType<typeof createFxRates>["rates"]>[0]) =>
    shared.fxRates.rates(requests);

  // Module reports has no factory of its own: main.ts wires the spaces' «today» (household).
  const createReportsServices = (o: Partial<ReportsServices> = {}): ReportsServices => ({
    ...o,
    today: o.today ?? ((householdId) => createSpaceTodays(module("household"), now).today(householdId)),
  });

  const services = {
    accounts: (o: Options<typeof createAccountsServices> = {}) =>
      createAccountsServices({
        ...o,
        walletUsage: o.walletUsage ?? [],
        pendingPostings: o.pendingPostings ?? [],
        ledger: o.ledger ?? shared.ledger,
        liabilities: o.liabilities ?? shared.liabilities,
        keys: o.keys ?? shared.keys,
        fx: o.fx ?? shared.fx,
        audit: o.audit ?? shared.audit,
        clock: o.clock ?? clock,
        newId: o.newId ?? newId,
      }),
    transactions: (o: Options<typeof createTransactionsServices> = {}) =>
      createTransactionsServices({
        ...o,
        accounts: o.accounts ?? shared.accountDirectory,
        ledger: o.ledger ?? shared.ledger,
        totals: o.totals ?? shared.totals,
        audit: o.audit ?? shared.audit,
        clock: o.clock ?? clock,
        newId: o.newId ?? newId,
      }),
    categories: (o: Options<typeof createCategoriesServices> = {}) =>
      createCategoriesServices({
        ...o,
        audit: o.audit ?? shared.audit,
        clock: o.clock ?? clock,
        newId: o.newId ?? newId,
        usage: o.usage ?? [],
      }),
    categorization: (o: Options<typeof createCategorizationServices> = {}) =>
      createCategorizationServices({
        ...o,
        transactions: o.transactions ?? shared.transactionLookup,
        categories: o.categories ?? shared.categoryDirectory,
        audit: o.audit ?? shared.audit,
      }),
    transferMatching: (o: Options<typeof createTransferMatchingServices> = {}) =>
      createTransferMatchingServices({
        ...o,
        candidates: o.candidates ?? transferCandidates(),
        rates: o.rates ?? rates,
      }),
    duplicateMatching: (
      o: Options<typeof createDuplicateMatchingServices> = {},
      sheetDeps?: Parameters<typeof createDuplicateMatchingServices>[1],
      batches?: Parameters<typeof createDuplicateMatchingServices>[2],
    ) =>
      createDuplicateMatchingServices(
        { ...o, candidates: o.candidates ?? createDuplicateCandidates(module("transactions")) },
        sheetDeps,
        batches,
      ),
    budget: (o: Options<typeof createBudgetServices> = {}) =>
      createBudgetServices({
        ...o,
        planEnabled: o.planEnabled ?? (async () => true),
        categories: o.categories ?? shared.categoryDirectory,
        accounts: o.accounts ?? createAccountList(module("accounts")),
        transactions: o.transactions ?? createBudgetTransactions(module("transactions")),
        categorization: o.categorization ?? transactionCategories(),
        fx: o.fx ?? shared.fx,
        audit: o.audit ?? shared.audit,
        clock: o.clock ?? clock,
        newId: o.newId ?? newId,
      }),
    goals: (o: Options<typeof createGoalsServices> = {}) =>
      createGoalsServices({
        ...o,
        accounts: o.accounts ?? shared.accountDirectory,
        ledger: o.ledger ?? shared.ledger,
        audit: o.audit ?? shared.audit,
        clock: o.clock ?? clock,
        newId: o.newId ?? newId,
      }),
    recurring: (o: Options<typeof createRecurringServices> = {}) =>
      createRecurringServices({
        ...o,
        history: o.history ?? createTransactionHistory(module("transactions")),
        merchants: o.merchants ?? createMerchantDirectory(module("merchants")),
        accounts: o.accounts ?? shared.accountDirectory,
        categories: o.categories ?? shared.categoryDirectory,
        transactionCategories: o.transactionCategories ?? transactionCategories(),
        fx: o.fx ?? shared.fx,
        audit: o.audit ?? shared.audit,
        clock: o.clock ?? clock,
        newId: o.newId ?? newId,
      }),
    cashflow: (o: Options<typeof createCashflowServices> = {}) =>
      createCashflowServices({
        ...o,
        categories: o.categories ?? shared.categoryDirectory,
        budgetAccounts:
          o.budgetAccounts ?? createBudgetAccounts(module("budget"), createAccountList(module("accounts"))),
        transactions: o.transactions ?? createBudgetTransactions(module("transactions")),
        categorization: o.categorization ?? transactionCategories(),
        transfers: o.transfers ?? createTransferProposalSides({ candidates: transferCandidates(), rates }),
        fx: o.fx ?? shared.fx,
        movements: o.movements ?? createCashflowMovements(module("transactions")),
        goals: o.goals ?? { ...createGoalFlows(module("goals")), ...createGoalSpends(module("goals")) },
        credit: o.credit ?? creditAccounts(),
        liabilities: o.liabilities ?? shared.liabilities,
        ledger: o.ledger ?? shared.ledger,
        clock: o.clock ?? clock,
      }),
    reports: createReportsServices,
    merchants: (o: Options<typeof createMerchantsServices> = {}) =>
      createMerchantsServices({
        ...o,
        transactions: o.transactions ?? createTransactionTexts(module("transactions")),
        audit: o.audit ?? shared.audit,
      }),
    savedViews: (o: Options<typeof createSavedViewsServices> = {}) =>
      createSavedViewsServices({ ...o, audit: o.audit ?? shared.audit, newId: o.newId ?? newId }),
    debtPayoff: (o: Options<typeof createDebtPayoffServices> = {}) =>
      createDebtPayoffServices({
        ...o,
        accounts: o.accounts ?? creditAccounts(),
        liabilities: o.liabilities ?? shared.liabilities,
        ledger: o.ledger ?? shared.ledger,
        fx: o.fx ?? shared.fx,
        audit: o.audit ?? shared.audit,
        clock: o.clock ?? clock,
        newId: o.newId ?? newId,
      }),
    /** Without options — the bulk actions of the API process (src/wiring.ts). */
    bulkActions: (
      o?: Options<typeof createBulkActionsServices>,
      flags?: Parameters<typeof bulkActionsServicesFor>[3],
    ) =>
      o === undefined
        ? bulkActionsServicesFor(shared.audit, db.databases, clock, flags)
        : createBulkActionsServices({
            ...o,
            targets: o.targets ?? [],
            actions: o.actions ?? [],
            audit: o.audit ?? shared.audit,
            clock: o.clock ?? clock,
            newId: o.newId ?? newId,
          }),
    household: (o: Options<typeof createHouseholdServices> = {}) =>
      createHouseholdServices({ ...o, audit: o.audit ?? shared.audit }),
    identity: (o: Options<typeof createIdentityServices> = {}) =>
      createIdentityServices({
        ...o,
        mail: o.mail ?? syntheticMailSender(),
        captcha: o.captcha ?? syntheticCaptchaVerifier(),
        breaches: o.breaches ?? syntheticBreachedPasswords(),
        audit: o.audit ?? shared.audit,
        webOrigin: o.webOrigin ?? WEB,
        spaces: o.spaces ?? householdSpaces(db),
      }),
    dataErasure: createDataErasureServices,
    importSessions: (o: Options<typeof createImportSessionsServices> = {}) =>
      createImportSessionsServices({
        ...o,
        files: o.files ?? shared.files,
        audit: o.audit ?? shared.audit,
        clock: o.clock ?? clock,
        newId: o.newId ?? newId,
      }),
    importRecipes: (o: Options<typeof createImportRecipesServices> = {}) =>
      createImportRecipesServices({
        ...o,
        keys: o.keys ?? shared.keys,
        audit: o.audit ?? shared.audit,
        clock: o.clock ?? clock,
        newId: o.newId ?? newId,
      }),
  };

  // `shared` keeps its getters: `Object.assign` would read, and so build, every part at once.
  return Object.defineProperties(services, Object.getOwnPropertyDescriptors(shared)) as typeof services &
    typeof shared;
}

/**
 * The HTTP server with the API mounted and the tests' usual defaults; `wiring` and `options` override any of them.
 * `authenticate` and `allowedOrigins` passed as `undefined` mean «none of the test's»: the session cookie, no origin.
 * A sign-in or session test must pass `authenticate: undefined`, else `testAuthenticate` replaces the session check.
 */
export function testServer(
  db: Database,
  wiring: { [K in keyof ApiWiring]?: ApiWiring[K] | undefined } = {},
  options: Partial<Omit<ServerOptions, "api">> = {},
) {
  // A part passed as `undefined` stays `undefined`, as `mountApi` takes it.
  const api = {
    ...wiring,
    databases: wiring.databases ?? db.databases,
    entitlements: wiring.entitlements ?? "all-enabled",
    flags: wiring.flags ?? fakeFlags(),
    ...("authenticate" in wiring ? {} : { authenticate: testAuthenticate }),
    ...("allowedOrigins" in wiring ? {} : { allowedOrigins: new Set([WEB]) }),
  } as ApiWiring;
  return buildServer({
    ...options,
    readiness: options.readiness ?? (async () => ({ ready: true })),
    api: (app) => mountApi(app, api),
  });
}
