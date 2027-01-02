/**
 * Entry point of the one backend image (ARC-02 FR 1): `node src/main.ts --role api|worker|scheduler`.
 * The role decides what runs; configuration comes only from the environment (FR 3).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import pg from "pg";
import { randomBytes, randomUUID } from "node:crypto";
import { mountApi } from "./api.ts";
import { createSavedViewsServices } from "./modules/saved-views/index.ts";
import {
  createAccountNumbers,
  bankDirectory,
  createAccountCandidates,
  createAccountDirectory,
  createStartBalances,
  createAccountNames,
  createAccountList,
  createAccountsServices,
  createAccountStatements,
  createFileAccountCreation,
  createImportedAccountRollback,
  createCreditAccounts,
} from "./modules/accounts/index.ts";
import {
  createBudgetAccounts,
  createBudgetCategoryUsage,
  createBudgetObligations,
  createBudgetPlanSources,
  createBudgetServices,
} from "./modules/budget/index.ts";
import {
  createCashflowServices,
  createLoanInterest,
  createPendingLoanPayments,
  type CashflowPorts,
} from "./modules/cashflow/index.ts";
import { createAuditLog } from "./modules/audit/index.ts";
import {
  createCategoriesServices,
  createCategoryDirectory,
  createFileCategoryCreation,
  createImportedCategoryRemoval,
  createHistoryLabels,
  FEE_CATEGORY_KEY,
} from "./modules/categories/index.ts";
import {
  createCategorizationCategoryUsage,
  createCategoryTransactions,
  categorizationRulePorts,
  createCategorizationServices,
  createRefundCategories,
  createHistoryDerivations,
  createSpaceLearningRows,
  createSpaceLearningSource,
  createImportMerchants,
  createTransactionCategories,
} from "./modules/categorization/index.ts";
import { createAccountCreationGate, createCategoryCreationGate } from "./account-creation-gate.ts";
import { createEntitlements } from "./modules/plan-catalog/index.ts";
import { createFlagRuntimeFor } from "./modules/feature-flags/index.ts";
import { createDebtPayoffServices, createDebtPlannedExpenses } from "./modules/debt-payoff/index.ts";
import { isolatedStatementParser } from "./modules/file-parsers/index.ts";
import { createFileStorage, linkKey } from "./modules/file-storage/index.ts";
import {
  createImportRecipesAccountMemory,
  createImportRecipesReader,
  createImportRecipesServices,
} from "./modules/import-recipes/index.ts";
import {
  createHistoryDerivationRows,
  createImportBatchDirectory,
  createImportParsePorts,
  createAccountIbanTails,
  createImportSessionsServices,
  createOriginalService,
  createImportSessionsCategoryUsage,
} from "./modules/import-sessions/index.ts";
import {
  createGoalFlows,
  createGoalPlans,
  createGoalSpends,
  createGoalsServices,
} from "./modules/goals/index.ts";
import {
  createMerchantDirectory,
  createMerchantNames,
  createMerchantsServices,
  createReviewGroupDirectory,
} from "./modules/merchants/index.ts";
import {
  createRecurringCategoryUsage,
  createRecurringHistory,
  createRecurringMonth,
  createRecurringLoans,
  createRecurringServices,
} from "./modules/recurring/index.ts";
import {
  createFxRates,
  createFxReporting,
  officialDatedRates,
  startBlendedRatesRefresh,
  startFxRatesRefresh,
  startMarketPriceRefresh,
} from "./modules/fx-rates/index.ts";
import { createReportsRatesRefresh } from "./modules/reports/index.ts";
import {
  createHouseholdServices,
  createHouseholdSpaces,
  createSpaceKeys,
  createSpaceTodays,
} from "./modules/household/index.ts";
import {
  authenticateSession,
  createIdentityErasure,
  createIdentityServices,
  spendSessionStepUp,
} from "./modules/identity/index.ts";
import {
  createClearData,
  createDataErasure,
  createDataErasureServices,
  type ClearDataRunner,
} from "./modules/data-erasure/index.ts";
import { erasureLog } from "./platform/adapters/erasure-log/index.ts";
import { withErasureDatabases } from "./platform/db/erasure-db.ts";
import { createLedger } from "./modules/ledger/index.ts";
import { createLiabilities } from "./modules/liabilities/index.ts";
import {
  createAccountInflows,
  createAccountPayments,
  createBudgetTransactions,
  createCashflowMovements,
  createDuplicateCandidates,
  createTransactionCategoryUsage,
  createTransactionHistory,
  createGoalTransactions,
  createTransactionLookup,
  createTransactionRuleInputs,
  createTransactionRuleTags,
  createReviewConfirmations,
  createReviewQueueState,
  createTransactionTexts,
  createImportBatchTransactions,
  createImportOrigins,
  createImportCandidates,
  createSheetFingerprintAccounts,
  createAccountOperations,
  createTransactionPendingPostings,
  createTransactionMergeTransactions,
  createTransactionWalletUsage,
  createTransactionsServices,
  createTransferCandidates,
  createTransferMarking,
  createHoldSettlement,
  createOneSidedFlagging,
} from "./modules/transactions/index.ts";
import {
  createCardPaymentTransfers,
  createImportBatchProposals,
  createObviousPairs,
  createTransferMatchingServices,
  createRefundPairLookup,
  type OneSidedDeps,
  createTransferProposalSides,
} from "./modules/transfer-matching/index.ts";
import { createDuplicateCheck, createDuplicateMatchingServices } from "./modules/duplicate-matching/index.ts";
import { systemClock } from "./platform/adapters/index.ts";
import { captchaVerifier } from "./platform/adapters/captcha/index.ts";
import { breachedPasswords } from "./platform/adapters/password-breach/index.ts";
import {
  keyManagement,
  KmsKeyFileError,
  RealDataKmsError,
  type KeyManagement,
} from "./platform/adapters/kms/index.ts";
import {
  directoryObjectStorage,
  ensureBucket,
  memoryObjectStorage,
  s3ObjectStorage,
} from "./platform/adapters/object-storage/index.ts";
import { mailSender } from "./platform/adapters/mail/index.ts";
import { ConfigError, loadConfig, requireVault, type Config } from "./platform/config/config.ts";
import { CONTEXT_ROLE } from "./platform/db/isolation.ts";
import { ModuleDatabases } from "./platform/db/module-db.ts";
import { PROBE_ROLE, pendingMigrations, readMigrations } from "./platform/db/migrate.ts";
import { moduleRoleName, topologicalOrder, type ModuleRules } from "./platform/modules/rules.ts";
import { scheduleDaily } from "./platform/process/daily.ts";
import { createLifecycle } from "./platform/process/lifecycle.ts";
import { createWorker, DEFAULT_CONCURRENCY, pgWakeups } from "./platform/queue/index.ts";
import { createApiRateLimits } from "./platform/http/rate-limit.ts";
import { createListTotals } from "./platform/lists/list-total.ts";
import { fetchAccessKeys } from "./platform/adapters/access-keys.ts";
import { createAccessGuard } from "./platform/http/access-guard.ts";
import { createAccessVerifier } from "./platform/http/access-jwt.ts";
import { buildServer } from "./platform/process/server.ts";
import { logEvent } from "./platform/telemetry/signals.ts";
import { registerPoolGauges } from "./platform/telemetry/pool-gauges.ts";
import { startTelemetry } from "./platform/telemetry/telemetry.ts";
import {
  contextPoolOptions,
  flagReloadHealthLog,
  modulePoolOptions,
  modulePoolSize,
  moduleSpaceShare,
  readinessCheck,
  bulkActionsServicesFor,
  schedulerDailyTasks,
  importedTransactionsFor,
  workerHouseholds,
  markReportsRatesChanged,
  workerQueues,
  readingEngineFlag,
  createCardAccounts,
  personEntriesElsewhere,
} from "./wiring.ts";

const rules = JSON.parse(
  readFileSync(new URL("../module-rules.json", import.meta.url), "utf8"),
) as ModuleRules;
const modules = topologicalOrder(rules);
const { values } = parseArgs({ options: { role: { type: "string", default: "" } } });

let config: Config;
try {
  config = loadConfig(process.env, values.role, modules);
} catch (error) {
  // The message names variables only (ConfigError); nothing else is printed.
  console.error(error instanceof ConfigError ? error.message : "Configuration error");
  process.exit(1);
}

// The master key through the KMS port (ARC-06 FR 1; NFR-01@PoC FR 3): locally the installation's key file, opened (or
// made) before anything else. A key file that may not be used, or a real-data instance without one, stops the process;
// the message names the file and the reason only, never a key.
let kms: KeyManagement;
try {
  // A process never makes the key file: only the checked re-wrap step does (`pnpm local:dev` runs it first).
  kms = keyManagement(config.providerMode, () => requireVault(config), {
    deployed: config.deployed,
    realData: config.kms.realData,
    ...(config.kms.keyFile !== undefined ? { keyFile: config.kms.keyFile } : {}),
    createKeyFile: false,
  });
} catch (error) {
  console.error(
    error instanceof KmsKeyFileError || error instanceof RealDataKmsError || error instanceof ConfigError
      ? error.message
      : "KMS error",
  );
  process.exit(1);
}

// Telemetry first, so everything after it is traced (ARC-09; every role). Its exporter is configuration only.
const telemetry = startTelemetry({
  mode: config.telemetry.mode,
  role: config.role,
  environment: config.telemetry.environment,
  ...(config.telemetry.otlp ? { otlp: config.telemetry.otlp } : {}),
});

const expected = readMigrations({
  modules,
  modulesDir: fileURLToPath(new URL("./modules", import.meta.url)),
});
const probe = new pg.Pool({
  host: config.database.host,
  port: config.database.port,
  database: config.database.name,
  user: PROBE_ROLE,
  password: config.database.probePassword,
  ssl: config.database.ssl,
  max: 1,
  connectionTimeoutMillis: 2_000,
});
// An idle client that loses its connection (database restart, failover) must not crash the process: the
// next readiness check simply reports «не готовий». Nothing about the error is logged (it holds connection details).
probe.on("error", () => undefined);

const connection = {
  host: config.database.host,
  port: config.database.port,
  database: config.database.name,
  ssl: config.database.ssl,
};
// ARC-04 (#1191): WS_WORKER_CONCURRENCY (unset: the queue's default); the worker's pools and its dispatcher follow it.
const workerConcurrency = config.workerConcurrency ?? DEFAULT_CONCURRENCY;
// Each module's own pool and role (ARC-01); the API serves module routes through them (ARC-07).
const databases = new ModuleDatabases({
  connectionFor: (module) => ({
    ...connection,
    user: moduleRoleName(module),
    password: config.database.modulePasswords.get(module) ?? "",
    // The flag check must never hang on the database (CICD-06 FR 3).
    ...modulePoolOptions(module),
  }),
  context: {
    ...connection,
    user: CONTEXT_ROLE,
    password: config.database.contextPassword,
    ...contextPoolOptions(),
  },
  connectionBudget: config.database.connectionBudget,
  connectionTimeoutMillis: config.database.connectionTimeoutMillis,
  // #494: one space's share of each module pool (api, scheduler: the pool's size minus one; worker: the whole pool).
  ...(moduleSpaceShare(config.role, config.database.spaceShare, workerConcurrency) !== undefined
    ? { spaceShare: moduleSpaceShare(config.role, config.database.spaceShare, workerConcurrency)! }
    : {}),
  // The worker runs up to `workerConcurrency` jobs of one module at a time, each on its own connection.
  ...(modulePoolSize(config.role, workerConcurrency)
    ? { poolSize: modulePoolSize(config.role, workerConcurrency)! }
    : {}),
});

// Flags and kill switches (CICD-06): read from the database by the readiness probe and by requests, reloaded
// when older than 15 s.
const flags = createFlagRuntimeFor(databases.for("feature-flags"), {
  // Once when reloads start failing (by error class) and once when they recover — never on every attempt.
  onReloadHealth: flagReloadHealthLog,
});

const audit = createAuditLog(databases.for("audit"));
// Spaces (ACC-01 part c): the first space on the first sign-in, and the space of a session.
// Keys of spaces (ARC-06 FR 1; ADR-0012): the master key only through the KMS port, chosen by WS_PROVIDER_MODE (kms,
// opened right after the configuration). The live adapter (OCI Vault) is not built yet and fails closed.
const spaces = createHouseholdSpaces(databases.for("household"), audit, kms);

// Stored files (ARC-06 FR 4, NFR-01 FR 4; IMP-01 b): the S3-compatible storage and the key of signed links from the
// configuration (required in staging and production); locally and in CI without them, the process's memory and a key
// drawn at start (links then end with the process). Locally the bucket is made if missing (the `pnpm local:up` storage).
// `pnpm local:dev` gives every role the same storage and link key: the S3 of `pnpm local:up`, or without Docker a
// directory of this machine (`WS_FILES_DIR`, which the configuration refuses in staging and production).
const s3 = config.files.s3;
// The scheduler too: its daily cleanup removes unapplied import batches with their originals (IMP-01 FR 20); and the
// worker: the parse step reads each statement's original (IMP-01 FR 5).
const filesRole = config.role === "api" || config.role === "scheduler" || config.role === "worker";
if (s3 && !config.deployed && filesRole) await ensureBucket(s3);
const filesConfigured = s3 !== undefined && config.files.linkKey !== undefined;
// A deployed process never keeps a space's files in memory: without the storage it serves none (fail closed).
if (config.deployed && !filesConfigured && filesRole)
  logEvent("files.storage_missing", "error", { "ws.module": "file-storage", "ws.role": config.role });
const files =
  filesRole && (filesConfigured || !config.deployed)
    ? createFileStorage({
        db: databases.for("file-storage"),
        audit,
        keys: createSpaceKeys(databases.for("household"), audit, kms),
        objects: s3
          ? s3ObjectStorage(s3)
          : config.files.dir && !config.deployed
            ? directoryObjectStorage(config.files.dir)
            : memoryObjectStorage(),
        linkKey: linkKey(config.files.linkKey ?? randomBytes(32)),
        ...(config.files.uploadMemoryMib !== undefined
          ? { uploadMemoryBytes: config.files.uploadMemoryMib * 1024 * 1024 }
          : {}),
      })
    : undefined;

// The API process's own isolated parse worker (file-parsers): the original's pages (IMP-08 FR 4) and the re-parse
// (IMP-07 FR 8–12) take the same turns, within its limit of parse workers at a time.
const apiParser = files ? isolatedStatementParser() : undefined;

// Sign-up and sign-in (ACC-01): the provider ports chosen by WS_PROVIDER_MODE (ARC-05). In staging and production
// the configuration allows only the live adapters (ACC-01 FR 12: no server without CAPTCHA there).
const identity =
  config.role === "api"
    ? createIdentityServices({
        mail: mailSender(
          config.providerMode,
          () => ({ apiKey: config.identity.mail!.apiKey, from: config.identity.mail!.from }),
          // #1140: letters to synthetic personas also go to `pnpm evaluator`'s sink file (synthetic adapter only).
          config.identity.mailSink !== undefined ? { sinkFile: config.identity.mailSink } : {},
        ),
        breaches: breachedPasswords(config.providerMode),
        captcha: captchaVerifier(config.providerMode, () => ({ secret: config.identity.captchaSecret! })),
        audit,
        webOrigin: config.identity.webOrigin,
        spaces,
        // ACC-01 FR 16: sign-up only for the family's addresses (required in staging and production).
        ...(config.identity.signUpAllowlist ? { signUpAllowlist: config.identity.signUpAllowlist } : {}),
      })
    : undefined;

// The erasure log (NFR-16 FR 9, ADR-0013): outside the main database. Locally and in CI the folder `WS_ERASURE_LOG_DIR`;
// a deployed process gets the live log in Object Storage (`WS_ERASURE_LOG_*`), which fails closed without its settings.
// Without a log «clear all data» is not wired.
const erasureLogPort =
  config.deployed || config.providerMode === "live" || config.erasure.logDir !== undefined
    ? erasureLog(
        config.providerMode,
        { deployed: config.deployed },
        () => ({ dir: config.erasure.logDir ?? "" }),
        config.erasure.liveLog,
      )
    : undefined;
// Said loudly: without the settings no erasure is recorded, so none runs.
if (config.deployed && config.erasure.liveLog === undefined)
  logEvent("data_erasure.log_missing", "error", { "ws.module": "data-erasure", "ws.role": config.role });

// The password hashing binding loads now, not at the first sign-up: without it the api role does not start.
if (identity) {
  try {
    await identity.hasher.hash(identity.secrets.token());
  } catch (error) {
    logEvent("identity.hasher_unavailable", "error", {
      "ws.module": "identity",
      "error.type": error instanceof Error ? error.constructor.name : "Error",
    });
    process.exit(1);
  }
}

// BUD-21 c: a confirmed history file's rows (import-sessions) for the derivation of rules (categorization).
// BUD-21@main-flows FR 5: the rules learn from the whole space's history (the transactions «з файлу»), not one file.
const historyRows = createSpaceLearningSource(
  createHistoryDerivationRows({
    db: databases.for("import-sessions"),
    keys: createSpaceKeys(databases.for("household"), audit, kms),
    accounts: createAccountDirectory(databases.for("accounts")),
  }),
  { db: databases.for("categorization"), inputs: createTransactionRuleInputs(databases.for("transactions")) },
);

// ARC-03@PoC FR 7, П-27: «сьогодні» of a space in its own time zone (module household) — the one `today(space)` of
// transactions, recurring, goals, budget, accounts, cashflow and debt-payoff.
const spaceTodays = createSpaceTodays(databases.for("household"), () => systemClock.now());

// BUD-07 a: proposals of regular payments from the transactions (transactions), grouped by merchant (merchants), none
// from a loan account (accounts); payments confirmed or added by hand name a category (categories) and an account
// (accounts); b: a charge is matched by its category (categorization), in another currency at the rate of its date
// (fx-rates). One instance for the recurring routes and the budget's month of charges (#567).
const recurring = createRecurringServices({
  history: createTransactionHistory(databases.for("transactions")),
  merchants: createMerchantDirectory(databases.for("merchants")),
  accounts: createAccountDirectory(databases.for("accounts")),
  categories: createCategoryDirectory({
    db: databases.for("categories"),
    audit,
    newId: randomUUID,
  }),
  transactionCategories: createTransactionCategories(databases.for("categorization")),
  fx: createFxReporting({ db: databases.for("fx-rates"), now: () => systemClock.now() }),
  spaceToday: spaceTodays,
  // BUD-07@PoC FR 16: the monthly payments of «Кредит» accounts in the calendar.
  loans: createRecurringLoans({
    credit: createCreditAccounts(databases.for("accounts")),
    liabilities: createLiabilities(databases.for("liabilities"), audit),
    inflows: createAccountInflows(databases.for("transactions")),
    ledger: createLedger(databases.for("ledger")),
  }),
  audit,
  clock: systemClock,
  newId: randomUUID,
});

// BUD-01@PoC FR 7, AC4 (#722 D): a payment to a credit card from an own account of the space is a transfer at once —
// the proposals of transfer-matching, the cards of the space (accounts' kind), the transactions module's mark; run after
// «Нова транзакція» and after an import batch's apply, while `transactions.transfers` is on for the space.
// IMP-03@PoC FR 14, FR 15, FR 18, FR 23 (row 242): the one-sided transfers — the free transactions and the lists of
// transactions, the space's credit cards (accounts' kind), the flag of transactions; today of the space (ARC-03 FR 7).
const oneSidedTransfers: OneSidedDeps = {
  singles: (householdId, limit, after, markers) =>
    createTransferCandidates(databases.for("transactions")).singles(householdId, limit, after, markers),
  oneSided: (householdId, limit) =>
    createTransferCandidates(databases.for("transactions")).oneSided(householdId, limit),
  confirmed: (householdId, limit) =>
    createTransferCandidates(databases.for("transactions")).confirmed(householdId, limit),
  cards: createCardAccounts(databases.for("accounts")),
  ownNumbers: (householdId) =>
    createAccountNumbers(
      databases.for("accounts"),
      createSpaceKeys(databases.for("household"), audit, kms),
    ).numbers(householdId),
  flag: (householdId, actorAccountId, items) =>
    createOneSidedFlagging(databases.for("transactions"), {
      accounts: createAccountDirectory(databases.for("accounts")),
      ledger: createLedger(databases.for("ledger")),
      audit,
      categorizedByHand: (householdId, ids) =>
        createTransactionCategories(databases.for("categorization")).categorizedByHand(householdId, ids),
    }).flag(householdId, actorAccountId, items),
  today: (householdId) => spaceTodays.today(householdId),
};

// IMP-03 FR 12: the transactions of confirmed refund pairs are no side of a transfer (proposals, counterparts, the mark).
const refundPairLookup = createRefundPairLookup(databases.for("transfer-matching"));

// IMP-03@PoC FR 25–30 «Очевидна пара»: the pair search confirms the obvious pairs by itself, behind its flag.
const transferMarking = createTransferMarking(databases.for("transactions"), {
  inRefundPair: refundPairLookup.inPair,
  accounts: createAccountDirectory(databases.for("accounts")),
  ledger: createLedger(databases.for("ledger")),
  audit,
  newId: randomUUID,
  rates: (requests) =>
    createFxRates({ db: databases.for("fx-rates"), now: () => systemClock.now() }).rates(requests),
});
const obviousPairs = createObviousPairs({
  db: databases.for("transfer-matching"),
  enabled: (householdId) => flags.isEnabled(householdId, "transactions.obvious-pairs"),
  candidates: createTransferCandidates(databases.for("transactions")),
  marking: transferMarking,
  rates: (requests) =>
    createFxRates({ db: databases.for("fx-rates"), now: () => systemClock.now() }).rates(requests),
  refunds: {
    audit,
    sides: createTransferCandidates(databases.for("transactions")),
    categories: createRefundCategories(
      databases.for("categorization"),
      createCategoryDirectory({ db: databases.for("categories"), audit, newId: randomUUID }),
    ),
  },
  holds: { sides: createTransferCandidates(databases.for("transactions")) },
});

const cardPaymentTransfers = createCardPaymentTransfers({
  obvious: obviousPairs,
  paired: refundPairLookup.pairedIds,
  oneSided: oneSidedTransfers,
  candidates: createTransferCandidates(databases.for("transactions")),
  // IMP-03@main-flows FR 1, FR 2 (G6 part 3): the sides the user's table marked as transfers.
  tableSides: (householdId, batchId, limit) =>
    createTransferCandidates(databases.for("transactions")).tableTransferSides(householdId, batchId, limit),
  // IMP-03 FR 15 (#731): whether a card's credit reads as its repayment.
  texts: (householdId, ids) =>
    createTransferCandidates(databases.for("transactions")).pairingTexts(householdId, ids),
  rates: (requests) =>
    createFxRates({ db: databases.for("fx-rates"), now: () => systemClock.now() }).rates(requests),
  cards: createCardAccounts(databases.for("accounts")),
  enabled: (householdId) => flags.isEnabled(householdId, "transactions.transfers"),
  mark: transferMarking.mark,
});

// BUD-06@PoC FR 8: «Одноразова витрата» acts (leaves the averages) only while its flag is on for the space.
const oneOffOn = (householdId: string) => flags.isEnabled(householdId, "transactions.one-off");

// BUD-08 FR 8: the proposed transfers. FR 7 (owner decision 2026-12-28): a proposed pair into a «Кредит» account is
// not spending in «Грошовий потік», the budget and «Подушка безпеки».
const transferProposalSides = createTransferProposalSides({
  paired: refundPairLookup.pairedIds,
  candidates: createTransferCandidates(databases.for("transactions")),
  rates: (requests) =>
    createFxRates({ db: databases.for("fx-rates"), now: () => systemClock.now() }).rates(requests),
});
const pendingLoanPayments = createPendingLoanPayments({
  transfers: transferProposalSides,
  credit: createCreditAccounts(databases.for("accounts")),
});

// BUD-05: savings goals; a part's account balance is the journal's balance of its wallet (accounts); «Витратити»
// reads the transaction (transactions) and its journal event (ledger). One instance for the goals routes and «План» of
// the budget (BUD-17).
const goals = createGoalsServices({
  accounts: createAccountDirectory(databases.for("accounts")),
  spaceToday: spaceTodays,
  ledger: createLedger(databases.for("ledger")),
  transactions: createTransactionLookup(databases.for("transactions")),
  // «Подушка безпеки» and the list of «Витратити»: expenses and candidates (transactions), rates (fx-rates).
  reads: {
    // BUD-06 FR 8: «Одноразова витрата» leaves the cushion's average while `transactions.one-off` is on.
    transactions: createGoalTransactions(databases.for("transactions"), { oneOffEnabled: oneOffOn }),
    fx: createFxReporting({ db: databases.for("fx-rates"), now: () => systemClock.now() }),
    categorization: createTransactionCategories(databases.for("categorization")),
    categories: createCategoryDirectory({
      db: databases.for("categories"),
      audit,
      newId: randomUUID,
    }),
    pendingLoanPayments,
  },
  audit,
  clock: systemClock,
  newId: randomUUID,
});

// FIN-03@PoC FR 8 (owner, 2026-11-26, decision 11): the budget and «Грошовий потік» count a transfer's fee and its
// currency difference against the official rate in «Комісії банку» of the space (module categories).
const feeCategoryDirectory = createCategoryDirectory({
  db: databases.for("categories"),
  audit,
  newId: randomUUID,
});
const feeCategory = async (householdId: string): Promise<string | null> =>
  (await feeCategoryDirectory.categories(householdId)).find((c) => c.systemKey === FEE_CATEGORY_KEY)?.id ??
  null;

// BUD-02 a: the space's budget services — the routes' and, BUD-01 FR 12, the category delete's (its limits).
// BUD-08 a, b: the ports of «Грошовий потік» — the category tree, the accounts, the period's transactions with their
// categories, the proposed transfers (left out), the NBU rate of each date (fx-rates), transfers and loan operations
// (transactions), goals' accounts, marks and spends (goals), the active loans (accounts) with their rate (liabilities)
// and debt (ledger). FIN-01 FR 26: the same reads answer accounts what interest a loan's journal lacks.
const cashflowPorts: CashflowPorts = {
  categories: createCategoryDirectory({
    db: databases.for("categories"),
    audit,
    newId: randomUUID,
  }),
  // #682 item 3: the accounts of «Рахунки бюджету» (module budget), as «Підсумок періоду» counts them.
  budgetAccounts: createBudgetAccounts(databases.for("budget"), createAccountList(databases.for("accounts"))),
  transactions: createBudgetTransactions(databases.for("transactions"), { feeCategory }),
  categorization: createTransactionCategories(databases.for("categorization")),
  transfers: transferProposalSides,
  fx: createFxReporting({ db: databases.for("fx-rates"), now: () => systemClock.now() }),
  // BUD-08 b: transfers and loan operations (transactions), goals' accounts, marks and spends (goals), the
  // active loans (accounts) with their rate (liabilities) and debt (ledger).
  movements: createCashflowMovements(databases.for("transactions")),
  goals: {
    ...createGoalFlows(databases.for("goals")),
    ...createGoalSpends(databases.for("goals")),
  },
  credit: createCreditAccounts(databases.for("accounts")),
  liabilities: createLiabilities(databases.for("liabilities"), audit),
  ledger: createLedger(databases.for("ledger")),
};

// FIN-01 FR 26: the loans' calculated interest, one object for accounts (the debt, closing, «Оновити залишок»),
// debt-payoff («Борги») and budget (the actuals of «Відсотки за кредитами»), each through its own port.
const loanInterest = createLoanInterest(cashflowPorts);

const budgetServices = createBudgetServices({
  categories: createCategoryDirectory({
    db: databases.for("categories"),
    audit,
    newId: randomUUID,
  }),
  accounts: createAccountList(databases.for("accounts")),
  // BUD-06 FR 8: «Одноразова витрата» leaves the averages while `transactions.one-off` is on.
  transactions: createBudgetTransactions(databases.for("transactions"), {
    oneOffEnabled: oneOffOn,
    feeCategory,
  }),
  categorization: createTransactionCategories(databases.for("categorization")),
  fx: createFxReporting({ db: databases.for("fx-rates"), now: () => systemClock.now() }),
  audit,
  clock: systemClock,
  spaceToday: spaceTodays,
  newId: randomUUID,
  // #567: the month's regular charges (recurring) and loans' monthly payments (accounts, liabilities) with
  // whether the month has a payment to the loan (transactions), at today's NBU rate (fx-rates).
  // BUD-17 a: «План» — the active goals' required contributions (goals), the saved payoff plans' extra
  // payments (debt-payoff), at today's NBU rate (fx-rates).
  planSources: createBudgetPlanSources({
    goals: createGoalPlans(databases.for("goals"), goals),
    debts: createDebtPlannedExpenses(
      databases.for("debt-payoff"),
      createCreditAccounts(databases.for("accounts")),
    ),
    fx: createFxReporting({ db: databases.for("fx-rates"), now: () => systemClock.now() }),
  }),
  // BUD-03 EC5: «Витратити з цілі» — a goal's spends leave «Можна витратити» (goals).
  goalSpends: createGoalSpends(databases.for("goals")),
  // FLW-38 (S-135): «Підсумок періоду» — a finished month's regular charges (recurring).
  chargeHistory: createRecurringHistory(databases.for("recurring"), recurring),
  // FIN-01 FR 26: a loan payment's interest is spending in «Відсотки за кредитами» (cashflow).
  loanInterest,
  // BUD-02 FR 12: an unconfirmed loan payment is not spending (cashflow).
  pendingLoanPayments,
  // BUD-17 (owner decision 2026-11-20, batch 2, item 2): «План» off — its typed values act nowhere.
  planEnabled: (householdId) => flags.isEnabled(householdId, "budget.plan"),
  obligations: createBudgetObligations({
    recurring: createRecurringMonth(databases.for("recurring"), recurring),
    credit: createCreditAccounts(databases.for("accounts")),
    liabilities: createLiabilities(databases.for("liabilities"), audit),
    payments: createAccountPayments(databases.for("transactions")),
    fx: createFxReporting({ db: databases.for("fx-rates"), now: () => systemClock.now() }),
    // #588 item 3: a repaid loan adds no monthly payment; the last one is no more than the debt left.
    debts: { ledger: createLedger(databases.for("ledger")), interest: loanInterest },
  }),
});

// FIN-01 / IMP-17: the accounts' services, shared by the routes and by the import's balance step.
const accountsServices = createAccountsServices({
  ledger: createLedger(databases.for("ledger")),
  liabilities: createLiabilities(databases.for("liabilities"), audit),
  keys: createSpaceKeys(databases.for("household"), audit, kms),
  fx: createFxReporting({ db: databases.for("fx-rates"), now: () => systemClock.now() }),
  audit,
  clock: systemClock,
  spaceToday: spaceTodays,
  newId: randomUUID,
  walletUsage: [createTransactionWalletUsage(databases.for("transactions"))],
  // FIN-01 EC4: a closing first finishes the account's transactions still in the transactions queue.
  pendingPostings: [
    createTransactionPendingPostings(databases.for("transactions"), {
      accounts: createAccountDirectory(databases.for("accounts")),
      ledger: createLedger(databases.for("ledger")),
      audit,
    }),
  ],
  // FIN-12 FR 12: a merge moves the merged account's transactions (and their transfers) to the kept one.
  mergeTransactions: [
    createTransactionMergeTransactions(databases.for("transactions"), {
      accounts: createAccountDirectory(databases.for("accounts")),
      ledger: createLedger(databases.for("ledger")),
      audit,
    }),
  ],
  // FIN-01 FR 26: a loan's debt holds the interest calculated on its payments (cashflow's split).
  loanInterest,
});

// IMP-17 FR 3, FR 4: the applied statement's closing balance against the accounts.
const accountStatements = createAccountStatements(databases.for("accounts"), accountsServices);

// IMP-16@main-flows FR 3 (G4): «Скасувати імпорт» takes away the accounts and categories the import made — the accounts'
// own steps and the categories' removal, which asks every module that keeps a category id (as the category's deletion).
const importedAccounts = createImportedAccountRollback(databases.for("accounts"), accountsServices);
const importedCategories = createImportedCategoryRemoval({
  db: databases.for("categories"),
  audit,
  newId: randomUUID,
  usage: [
    createTransactionCategoryUsage(databases.for("transactions")),
    createCategorizationCategoryUsage(
      databases.for("categorization"),
      createTransactionLookup(databases.for("transactions")),
    ),
    createBudgetCategoryUsage(databases.for("budget"), budgetServices),
    createRecurringCategoryUsage(databases.for("recurring")),
    createImportSessionsCategoryUsage(databases.for("import-sessions")),
  ],
});

const lifecycle = createLifecycle(config.shutdownTimeoutMs);
// Stop hooks run in reverse order: telemetry is flushed last, after the server and the pools.
// ARC-10 FR 1, ADR-0017: the connection counters of the module pools, read at each metrics export.
const stopPoolGauges = registerPoolGauges(databases);
lifecycle.onStop(async () => stopPoolGauges());
lifecycle.onStop(() => telemetry.shutdown());
// NFR-14 FR 9: rate limits are off only by the explicit load-test setting (never in production, config.ts).
if (config.http.rateLimits !== "on") logEvent("rate_limits.disabled", "warn", { "ws.role": config.role });
// C9b: off unless WS_ACCESS_CHECK=on (config.http.access is then set, role api only).
const accessGuard = config.http.access
  ? createAccessGuard(
      createAccessVerifier({
        teamDomain: config.http.access.teamDomain,
        audience: config.http.access.audience,
        keys: fetchAccessKeys(config.http.access.teamDomain),
      }),
    )
  : undefined;
const server = buildServer({
  build: config.build,
  ...(accessGuard ? { access: accessGuard } : {}),
  // A protected route's caller is the session's account in its space (ACC-01 part c, ADR-0010).
  ...(config.role === "api"
    ? {
        api: (app) =>
          mountApi(app, {
            databases,
            entitlements: config.planEntitlements,
            flags,
            // Counters in this process: the configuration allows one API instance with them (NFR-14 FR 10).
            rateLimits: config.http.rateLimits === "on" ? createApiRateLimits() : "off",
            allowedOrigins: config.http.allowedOrigins,
            ...(identity ? { identity, spaces } : {}),
            // ACC-08: the space's settings write the rename into the space's own log.
            household: createHouseholdServices({
              audit,
              // ACC-08@accounts: the account's spaces and «Створити простір»; the new owner person has its name.
              spaces,
              displayName: (accountId) =>
                createIdentityErasure({ db: databases.for("identity"), audit }).displayNameOf(accountId),
            }),
            // NFR-12 / ACC-07: «clear all data» records its request here and queues the run; the worker erases.
            ...(identity && erasureLogPort
              ? {
                  dataErasure: createDataErasureServices(
                    createClearData({
                      databases,
                      log: erasureLogPort,
                      session: {
                        account: (token) => authenticateSession(identity, databases.for("identity"), token),
                        membership: (accountId, requested) => spaces.membershipOf(accountId, requested),
                        spendStepUp: async (token, stepUpToken) => {
                          const result = await spendSessionStepUp(
                            identity,
                            databases.for("identity"),
                            token,
                            {
                              action: "clear-data",
                              stepUpToken,
                            },
                          );
                          return result.kind === "used"
                            ? "used"
                            : result.kind === "step-up-required"
                              ? "step-up-required"
                              : "none";
                        },
                      },
                    }),
                  ),
                }
              : {}),
            // FIN-01: accounts post «Початковий залишок» to the journal, keep a loan's and a card's terms in
            // liabilities, seal the number with the space's key and show balances at the NBU rate (fx-rates).
            accounts: accountsServices,
            // FIN-03: a transaction is one journal event on the account's subaccount (accounts' directory); the
            // list totals convert at the official rate of each transaction's date (DAT-01, fx-rates); split parts
            // take categories of the space's tree (categories' directory); «Очікує» is behind its flag.
            transactions: createTransactionsServices({
              inRefundPair: refundPairLookup.inPair,
              accounts: createAccountDirectory(databases.for("accounts")),
              ledger: createLedger(databases.for("ledger")),
              totals: createListTotals({
                rates: officialDatedRates(
                  createFxRates({ db: databases.for("fx-rates"), now: () => systemClock.now() }),
                ),
                now: () => systemClock.now(),
              }),
              audit,
              clock: systemClock,
              newId: randomUUID,
              categories: createCategoryDirectory({
                db: databases.for("categories"),
                audit,
                newId: randomUUID,
              }),
              flags,
              // A transfer in two currencies keeps the official rate of its date (FIN-03 FR 8).
              rates: (requests) =>
                createFxRates({ db: databases.for("fx-rates"), now: () => systemClock.now() }).rates(
                  requests,
                ),
              // FIN-03 FR 18: only a «Можливий дубль» is hidden, by duplicate-matching's rule.
              duplicates: createDuplicateCheck(),
              // IMP-01@engine FR 3: off, as the import's (below) — «Роз'єднати» reads the same switch.
              pendingOutsideBalance: () => Promise.resolve(false),
              // FIN-03 FR 24: «Об'єднати» never hides an «Очікує» one that settles a charge or is in a refund pair.
              enteredElsewhere: personEntriesElsewhere(databases),
              // BUD-12 FR 7: «Підтвердити» on a card whose category was changed elsewhere is refused.
              categoryOf: createTransactionCategories(databases.for("categorization")),
              // FIN-03 FR 22 «Категорії»: the list «Транзакції» by category («Показати транзакції», BUD-01 AC 20).
              categoryTransactions: createCategoryTransactions(databases.for("categorization")),
              // BUD-01 FR 7: «Нова транзакція» paying a credit card from an own account is a transfer at once.
              cardPayments: cardPaymentTransfers,
              // BUD-06@PoC FR 9: the mark «з цілі» on an expense written off from a goal.
              goalSpends: createGoalSpends(databases.for("goals")),
              // FIN-03@PoC AC29: a future date is judged by «сьогодні» of the space (today(space), ARC-03 FR 7).
              spaceToday: spaceTodays,
              // FIN-03@PoC FR 13: the merchant name and the pair account of a transfer in the list's rows.
              merchantNames: createMerchantNames(databases.for("merchants")),
              accountNames: createAccountNames(databases.for("accounts")),
            }),
            // FIN-03 FR 12: «Можливий дубль» pairs from the space's transactions.
            duplicateMatching: createDuplicateMatchingServices(
              { candidates: createDuplicateCandidates(databases.for("transactions")) },
              // IMP-04@main-flows FR 3, FR 5 (G5): the merge with the bank and the re-import of a table read the account.
              { importCandidates: createImportCandidates(databases.for("transactions")) },
              // FIN-03@main-flows FR 5: `?batchId=` must be a batch of the space.
              createImportBatchDirectory(databases.for("import-sessions")),
            ),
            // FIN-03 FR 5, FR 6: proposals of transfers from the space's transactions at the official rates.
            transferMatching: createTransferMatchingServices({
              obvious: obviousPairs,
              paired: refundPairLookup.pairedIds,
              oneSided: oneSidedTransfers,
              // IMP-03 FR 10 (refund part): the refund reads of transactions and the refund's category (categorization).
              refunds: {
                audit,
                sides: createTransferCandidates(databases.for("transactions")),
                categories: createRefundCategories(
                  databases.for("categorization"),
                  createCategoryDirectory({ db: databases.for("categories"), audit, newId: randomUUID }),
                ),
              },
              // IMP-03 FR 11 (hold part): the hold reads of transactions and its hiding (the same module's port).
              holds: {
                audit,
                sides: createTransferCandidates(databases.for("transactions")),
                settlement: createHoldSettlement(databases.for("transactions"), {
                  accounts: createAccountDirectory(databases.for("accounts")),
                  ledger: createLedger(databases.for("ledger")),
                  audit,
                }),
              },
              // IMP-03 FR 35: which operation each side is — its texts and its category.
              sideFacts: {
                texts: (householdId, ids) =>
                  createTransferCandidates(databases.for("transactions")).pairingTexts(householdId, ids),
                categories: (householdId, ids) =>
                  createTransactionCategories(databases.for("categorization")).categoriesOf(householdId, ids),
              },
              candidates: createTransferCandidates(databases.for("transactions")),
              rates: (requests) =>
                createFxRates({ db: databases.for("fx-rates"), now: () => systemClock.now() }).rates(
                  requests,
                ),
              // IMP-03 FR 34: «Загальна сума» in the reporting currency (VAL-04), one read of the rates a sum.
              totals: (amounts) =>
                createFxReporting({ db: databases.for("fx-rates"), now: () => systemClock.now() }).total(
                  amounts,
                ),
            }),
            // DAT-03: bulk actions of the selection panels, with the same targets and actions as the worker's.
            bulkActions: bulkActionsServicesFor(audit, databases, systemClock, flags),
            // BUD-01 b: a transaction's category and its source, changed by hand (categorization).
            categorization: createCategorizationServices({
              transactions: createTransactionLookup(databases.for("transactions")),
              categories: createCategoryDirectory({
                db: databases.for("categories"),
                audit,
                newId: randomUUID,
              }),
              audit,
              // BUD-14 b: the category rules read the accounts, the merchants and the transactions' rule inputs.
              rules: categorizationRulePorts({
                accounts: createAccountDirectory(databases.for("accounts")),
                merchants: createMerchantDirectory(databases.for("merchants")),
                inputs: createTransactionRuleInputs(databases.for("transactions")),
                // BUD-14@main-flows FR 11: «Поставити категорії транзакціям без категорії» looks up places too.
                ...(config.placesDir !== undefined ? { placesDir: config.placesDir } : {}),
                // BUD-14 b2: the tags action of a rule in «Застосувати до N наявних…».
                tags: createTransactionRuleTags({
                  db: databases.for("transactions"),
                  accounts: createAccountDirectory(databases.for("accounts")),
                  newId: randomUUID,
                  flags,
                }),
              }),
              // BUD-14 b2: when a run began and ended, and its 7 days of «Відмінити».
              clock: systemClock,
              // BUD-21 c: the derivation of rules from a confirmed history file's rows (import-sessions).
              // BUD-21 d: the file's transfer rows take «Переказ» of the space (module categories).
              history: { source: historyRows, newId: randomUUID, transfers: feeCategoryDirectory },
              // BUD-12 FR 14: «Запам'ятати» of «До розбору» — the group (merchants) and the confirmation (transactions).
              reviewRule: {
                groups: createReviewGroupDirectory(
                  databases.for("merchants"),
                  createTransactionTexts(databases.for("transactions")),
                ),
                confirmations: createReviewConfirmations(databases.for("transactions")),
                newId: randomUUID,
                // BUD-21@main-flows FR 13: the question of an unsure rule under a row of «До розбору».
                queue: createReviewQueueState(databases.for("transactions")),
                learning: createSpaceLearningRows({
                  db: databases.for("categorization"),
                  inputs: createTransactionRuleInputs(databases.for("transactions")),
                }),
              },
              // BUD-21 e: the acceptance of suggestions writes rules — behind `categorization.rules` too.
              flags,
            }),
            // DAT-01@accounts FR 7, FR 9: the user's saved views of the lists and own columns, with their audit entries.
            savedViews: createSavedViewsServices({ audit, newId: randomUUID }),
            // BUD-01: the category tree of the space; the system tree is written on first use. FR 12: a custom
            // category is deleted only while empty — every module that keeps category ids answers here (today the
            // split parts of transactions, the categorization's and the regular payments'; budget adds its own).
            categories: createCategoriesServices({
              audit,
              clock: systemClock,
              newId: randomUUID,
              usage: [
                createTransactionCategoryUsage(databases.for("transactions")),
                createCategorizationCategoryUsage(
                  databases.for("categorization"),
                  createTransactionLookup(databases.for("transactions")),
                ),
                createBudgetCategoryUsage(databases.for("budget"), budgetServices),
                createRecurringCategoryUsage(databases.for("recurring")),
                createImportSessionsCategoryUsage(databases.for("import-sessions")),
              ],
            }),
            // BUD-02 a: the space's budget over the category tree, the accounts, the period's transactions with their
            // categories, each converted at the NBU rate of its date (fx-rates).
            budget: budgetServices,
            // ARC-10@accounts FR 2: the reads of the net-worth snapshots.
            reports: spaceTodays,
            // BUD-08 a: «Грошовий потік» over the category tree, the accounts, the period's transactions with their
            // categories, the proposed transfers (left out) and the NBU rate of each date (fx-rates).
            cashflow: createCashflowServices({
              ...cashflowPorts,
              clock: systemClock,
              spaceToday: spaceTodays,
            }),
            // BUD-14 a: the merchant of a transaction from its description, renamed and merged for the space.
            merchants: createMerchantsServices({
              transactions: createTransactionTexts(databases.for("transactions")),
              audit,
              // BUD-12 FR 14: the suggested category of a merchant's group in «До розбору».
              categories: createTransactionCategories(databases.for("categorization")),
            }),
            recurring,
            // BUD-05: savings goals (one instance with «План» of the budget, above).
            goals,
            // BUD-19 a: «Борги» — the credit cards and loans (accounts) with their terms (liabilities) and debts (ledger).
            debtPayoff: createDebtPayoffServices({
              accounts: createCreditAccounts(databases.for("accounts")),
              liabilities: createLiabilities(databases.for("liabilities"), audit),
              ledger: createLedger(databases.for("ledger")),
              // BUD-19 FR 9: the sums of «Борги» in the reporting currency.
              fx: createFxReporting({ db: databases.for("fx-rates"), now: () => systemClock.now() }),
              audit,
              clock: systemClock,
              spaceToday: spaceTodays,
              newId: randomUUID,
              loanInterest,
            }),
            // IMP-06 a: parsing recipes of the space; the account binding's value sealed with the space's key.
            importRecipes: createImportRecipesServices({
              keys: createSpaceKeys(databases.for("household"), audit, kms),
              // IMP-07 FR 1: a template of scope «рахунок» is for an account of this space.
              accounts: createAccountDirectory(databases.for("accounts")),
              audit,
              clock: systemClock,
              newId: randomUUID,
              // ENG-09@engine FR 13: the account memory's routes; off with the new engine (ENG-08 FR 16).
              newEngine: readingEngineFlag(flags),
            }),
            // IMP-01 b: import batches; each original is stored by file-storage (type by content, the space's key).
            ...(files
              ? {
                  importSessions: createImportSessionsServices({
                    files,
                    audit,
                    clock: systemClock,
                    newId: randomUUID,
                    // IMP-08 FR 8: «Створити рахунок» also needs the space's `accounts.manual` (flag and plan feature).
                    accountCreation: createAccountCreationGate({
                      flags,
                      entitlements: createEntitlements(config.planEntitlements),
                    }),
                    // IMP-08 FR 9: «Створити категорію» also needs the space's `categories.tree` (flag and plan feature).
                    categoryCreation: createCategoryCreationGate({
                      flags,
                      entitlements: createEntitlements(config.planEntitlements),
                    }),
                    // The parse step: the recipes and accounts a request may name, the key of the parsed rows.
                    parse: {
                      recipes: createImportRecipesReader(databases.for("import-recipes")),
                      accounts: createAccountDirectory(databases.for("accounts")),
                      keys: createSpaceKeys(databases.for("household"), audit, kms),
                      // IMP-08@main-flows FR 7: the accounts a row of «Рахунки» may be offered.
                      candidates: createAccountCandidates(databases.for("accounts")),
                      // IMP-15@main-flows FR 4: the IBAN of an account of a file with several, against the account's own
                      // and the one pinned to its saved import setting (owner decision 2026-12-18, «5. в»).
                      ibanTails: createAccountIbanTails({
                        candidates: createAccountCandidates(databases.for("accounts")),
                        recipes: createImportRecipesReader(databases.for("import-recipes")),
                      }),
                      // IMP-08 FR 4: the pages of the original, read in the isolated parse worker.
                      original: createOriginalService({
                        files,
                        recipes: createImportRecipesReader(databases.for("import-recipes")),
                        reader: apiParser!,
                      }),
                      // IMP-07 FR 8–12: the re-parse reads the stored original again in the isolated parse worker.
                      reparse: createImportParsePorts({
                        files,
                        keys: createSpaceKeys(databases.for("household"), audit, kms),
                        recipes: createImportRecipesReader(databases.for("import-recipes")),
                        accounts: createAccountDirectory(databases.for("accounts")),
                        banks: bankDirectory,
                        candidates: createAccountCandidates(databases.for("accounts")),
                        // IMP-08@main-flows FR 7: which accounts already hold the file's operations.
                        operations: createAccountOperations(databases.for("transactions")),
                        // IMP-04@main-flows FR 3: a re-imported table's accounts — those its rows went to last time.
                        sheetAccounts: createSheetFingerprintAccounts(databases.for("transactions")),
                        // IMP-02@import FR 9, FR 10: local names and withdrawn codes only where the space's flag is on.
                        legacyCurrencies: (householdId) =>
                          flags.isEnabled(householdId, "import.legacy-currencies"),
                        // ENG-08@engine FR 16: per space.
                        newEngine: readingEngineFlag(flags),
                        // ENG-09@engine FR 9: the account's operations the hints are compared with.
                        accountOperations: createImportCandidates(databases.for("transactions")),
                        // ENG-09@engine FR 3: hints for the open fields, read only where the new engine is on.
                        accountMemory: createImportRecipesAccountMemory({
                          db: databases.for("import-recipes"),
                          keys: createSpaceKeys(databases.for("household"), audit, kms),
                          audit,
                          clock: systemClock,
                          newId: randomUUID,
                        }),
                        rates: (requests) =>
                          createFxRates({
                            db: databases.for("fx-rates"),
                            now: () => systemClock.now(),
                          }).rates(requests),
                        startBalances: createStartBalances(
                          databases.for("accounts"),
                          createLedger(databases.for("ledger")),
                          [
                            createTransactionPendingPostings(databases.for("transactions"), {
                              accounts: createAccountDirectory(databases.for("accounts")),
                              ledger: createLedger(databases.for("ledger")),
                              audit,
                            }),
                          ],
                        ),
                        readEngine: (bytes, input, answers, budget) =>
                          apiParser!.readEngine(() => Promise.resolve(bytes), input, answers, budget),
                        readBoth: (bytes, statement, input, answers, budget) =>
                          apiParser!.readBoth(
                            () => Promise.resolve(bytes),
                            statement,
                            input,
                            answers,
                            budget,
                          ),
                        parser: apiParser!,
                      }),
                    },
                    // BUD-21 a: history files — the key of their read and answers, the accounts of the account column.
                    history: {
                      keys: createSpaceKeys(databases.for("household"), audit, kms),
                      accounts: createAccountDirectory(databases.for("accounts")),
                      // BUD-21 b: the file's labels matched with the space's tree; the missing categories created at
                      // the confirmation (module categories, one audit entry), the matching kept for the next file.
                      labels: createHistoryLabels({
                        db: databases.for("categories"),
                        audit,
                        newId: randomUUID,
                        // FR 7: among similar categories the one with more transactions of the space is chosen.
                        usage: [
                          createTransactionCategoryUsage(databases.for("transactions")),
                          createCategorizationCategoryUsage(
                            databases.for("categorization"),
                            createTransactionLookup(databases.for("transactions")),
                          ),
                        ],
                      }),
                      // BUD-21 c: the confirmation starts the derivation of rules (categorization).
                      derivation: createHistoryDerivations({
                        db: databases.for("categorization"),
                        source: historyRows,
                        merchants: categorizationRulePorts({
                          accounts: createAccountDirectory(databases.for("accounts")),
                          merchants: createMerchantDirectory(databases.for("merchants")),
                          inputs: createTransactionRuleInputs(databases.for("transactions")),
                        }).merchants,
                        transfers: feeCategoryDirectory,
                        audit,
                        newId: randomUUID,
                        clock: systemClock,
                      }),
                    },
                    // IMP-01 FR 11: «Застосувати» — module transactions writes the batch's rows (journal by hand-off).
                    apply: {
                      transactions: importedTransactionsFor({
                        databases,
                        audit,
                        now: () => systemClock.now(),
                      }),
                      // IMP-01@engine FR 3: off until the new engine has its flag (row 14 of the plan).
                      pendingOutsideBalance: () => Promise.resolve(false),
                      // ENG-09@engine FR 1: what was confirmed is remembered; off with the new engine (ENG-08 FR 16).
                      newEngine: readingEngineFlag(flags),
                      accountMemory: createImportRecipesAccountMemory({
                        db: databases.for("import-recipes"),
                        keys: createSpaceKeys(databases.for("household"), audit, kms),
                        audit,
                        clock: systemClock,
                        newId: randomUUID,
                      }),
                      // BUD-01 FR 7: the batch's card payments from an own account become transfers at once.
                      cardPayments: cardPaymentTransfers,
                      // IMP-08@main-flows FR 8: «Створити рахунок» makes the account when the batch is applied.
                      accounts: createFileAccountCreation(databases.for("accounts"), accountsServices),
                      // IMP-16@main-flows FR 3 (G4): «Скасувати імпорт» — the balances, accounts and categories of the batch.
                      cleanup: { accounts: importedAccounts, categories: importedCategories },
                      // IMP-08@main-flows FR 9: «Створити категорію» makes the category (module categories) when the batch is applied.
                      categories: createFileCategoryCreation({
                        db: databases.for("categories"),
                        audit,
                        newId: randomUUID,
                      }),
                      // BUD-14@PoC FR 19: the merchant from the description when the file has no counterparty column.
                      merchants: createImportMerchants(createMerchantDirectory(databases.for("merchants"))),
                    },
                    // ENG-07@engine FR 6: the batch, file and row an operation came from.
                    origin: { transactions: createImportOrigins(databases.for("transactions")) },
                    // IMP-08 FR 6: the duplicate preview reads the accounts' transactions as the apply's plan does.
                    preview: { candidates: createImportCandidates(databases.for("transactions")) },
                    // IMP-08 FR 11: the step «Результат» — the batch's transactions (transactions), their categories
                    // (categorization) and the proposals of transfers with a side of the batch (transfer-matching).
                    result: {
                      transactions: createImportBatchTransactions(databases.for("transactions")),
                      categories: createTransactionCategories(databases.for("categorization")),
                      proposals: createImportBatchProposals({
                        obvious: obviousPairs,
                        paired: refundPairLookup.pairedIds,
                        candidates: createTransferCandidates(databases.for("transactions")),
                        rates: (requests) =>
                          createFxRates({
                            db: databases.for("fx-rates"),
                            now: () => systemClock.now(),
                          }).rates(requests),
                      }),
                    },
                  }),
                }
              : {}),
            deployed: config.deployed,
          }),
      }
    : {}),
  hsts: config.deployed,
  trustedProxyHops: config.http.trustedProxyHops,
  // Schema at least this version; for the api role fresh flags too (before that every module answers 503).
  readiness: readinessCheck({
    role: config.role,
    pendingMigrations: async () => {
      const client = await probe.connect();
      try {
        return (await pendingMigrations(client, expected)).length;
      } finally {
        client.release();
      }
    },
    flags,
  }),
});

lifecycle.onStop(() => probe.end());
lifecycle.onStop(() => databases.end());
lifecycle.onStop(() => server.close());
// The worker role (ARC-04, ARC-02 FR 1–2): the job queue and outbox of every module that has them, over every space.
// It holds no state of its own: jobs and leases are in the database. On stop, interrupted jobs go back to the queue.
if (config.role === "worker") {
  // New work in any space wakes the worker (LISTEN/NOTIFY); the worker still sweeps every space every 10 s.
  const wakeups = pgWakeups({ ...connection, user: CONTEXT_ROLE, password: config.database.contextPassword });
  lifecycle.onStop(() => wakeups.close());
  // NFR-12 / ACC-07: the worker alone may let the erasure roles in (`WS_ERASURE_ADMIN_URL`), for the length of one run.
  const adminUrl = config.erasure.adminUrl;
  const clearData: ClearDataRunner | undefined =
    adminUrl && erasureLogPort
      ? {
          async run(requestId, timeZone) {
            const admin = new pg.Client({ connectionString: adminUrl });
            await admin.connect();
            try {
              await withErasureDatabases(
                {
                  admin,
                  connectionAs: (user, password) => ({ ...connection, user, password }),
                  context: { ...connection, user: CONTEXT_ROLE, password: config.database.contextPassword },
                },
                (erasureDatabases) =>
                  createDataErasure({
                    databases,
                    erasureDatabases,
                    log: erasureLogPort,
                    objects: s3
                      ? s3ObjectStorage(s3)
                      : config.files.dir && !config.deployed
                        ? directoryObjectStorage(config.files.dir)
                        : memoryObjectStorage(),
                    spaces,
                  }).runClearData(requestId, timeZone),
              );
            } finally {
              await admin.end();
            }
          },
        }
      : undefined;
  const worker = createWorker({
    concurrency: workerConcurrency,
    wakeups,
    ...workerQueues(
      databases,
      flags,
      // IMP-01 FR 5: the parse of import batches' files: the originals the API process stored, so the worker needs the
      // same storage (`pnpm local:dev` passes it; with neither S3 nor WS_FILES_DIR a file is refused as FILE_MISSING).
      files ? { files, keys: createSpaceKeys(databases.for("household"), audit, kms) } : undefined,
      // IMP-17 FR 3, FR 4: the closing balance of an applied batch's file, and its give-back after a rollback.
      accountStatements,
      clearData,
      importedAccounts,
      loanInterest,
      config.placesDir,
      {
        ...createFileAccountCreation(databases.for("accounts"), accountsServices),
        openingBalanceOf: importedAccounts.openingBalanceOf,
      },
    ),
    // A space being cleared is still visited after its record is gone: its job and its retries are in its queue.
    households: workerHouseholds(() => spaces.spaceIds(), clearData ? erasureLogPort : undefined, {
      // The live log is a paid request per read and the worker asks on every pass: read it every 5 minutes.
      refreshMs: config.deployed ? 5 * 60_000 : 0,
    }),
    moduleAvailable: (module) => flags.isModuleAvailable(module),
  });
  worker.start();
  lifecycle.onStop(() => worker.stop());
  logEvent("worker.started", "info", { "ws.role": config.role });
}
// The scheduler's daily tasks (ADR-0010).
if (config.role === "scheduler") {
  // The owner's alert letters (VAL-05 FR 4, FIN-04 FR 10; owner decision 2026-11-12: PoC alerts are app emails).
  const alertMail = config.alerts.email
    ? {
        to: config.alerts.email,
        mail: mailSender(config.providerMode, () => ({
          apiKey: config.identity.mail!.apiKey,
          from: config.identity.mail!.from,
        })),
      }
    : undefined;
  // Identity's cleanup (NFR-12@PoC: unconfirmed accounts after 30 days) and the ledger's integrity check with the
  // owner's letter (FIN-04 FR 9, FR 10; without a recipient, an «error» event instead).
  const daily = scheduleDaily(
    schedulerDailyTasks({
      databases,
      audit,
      spaces,
      // ARC-06 FR 3: the keys of spaces follow a master key rotation in the background.
      spaceKeys: createSpaceKeys(databases.for("household"), audit, kms),
      // IMP-01 FR 20: unapplied import batches go with their originals 30 days after their last action. Locally
      // without S3 the scheduler's storage is its own memory: the rows go, the API process's objects end with it.
      ...(files ? { files } : {}),
      ...(alertMail ? { alertMail } : {}),
      ...(erasureLogPort ? { erasureLog: erasureLogPort } : {}),
      // G4, issue #1653: the recovery finishes the balances of an apply and the cleanup of a cancel that crashed.
      importCleanup: {
        accounts: {
          ...createFileAccountCreation(databases.for("accounts"), accountsServices),
          ...importedAccounts,
        },
        categories: importedCategories,
      },
    }),
  );
  lifecycle.onStop(() => daily.stop());
  // VAL-05 FR 4: without the owner's address no alert letter can go out; say so loudly (the address is never logged).
  if (config.deployed && !config.alerts.email)
    logEvent("alerts.recipient_missing", "error", { "ws.module": "fx-rates", "ws.role": config.role });
  // Exchange rates once a day with retries (VAL-05): the NBU in deployed environments, synthetic locally and in CI.
  // Not wrapped in runScheduled: it logs every failed run at error level, and VAL-05 FR 4 keeps the error level for
  // 24 h without a successful update; a failed attempt is a warning.
  const reportsRates = createReportsRatesRefresh(databases.for("reports"), () => spaces.spaceIds());
  const fx = startFxRatesRefresh({
    db: databases.for("fx-rates"),
    mode: config.providerMode,
    // VAL-05 FR 4 (owner decision 2026-11-12): one letter to the product owner per stale period, via the mail adapter.
    ...(alertMail ? { alertMail } : {}),
    report: (event) => {
      const attributes = { "ws.module": "fx-rates", "ws.job.name": "fx-rates.refresh" };
      // FR 4, AC2: 24 h without a successful update is an error-level event in the server log.
      if (event.kind === "stale")
        logEvent("fx_rates.stale", "error", {
          ...attributes,
          "ws.provider.attempts": Math.min(event.failures, 100),
        });
      else if (event.kind === "updated") {
        logEvent("fx_rates.updated", "info", { ...attributes, "ws.outcome": "success" });
        void markReportsRatesChanged(reportsRates);
      } else if (event.kind === "failed")
        logEvent("fx_rates.attempt_failed", "warn", { ...attributes, "error.type": event.errorClass });
      else if (event.kind === "past-failed")
        logEvent("fx_rates.past_failed", "warn", { ...attributes, "error.type": event.errorClass });
      else if (event.kind === "alert-sent") logEvent("fx_rates.alert_sent", "info", attributes);
      else logEvent("fx_rates.alert_failed", "error", { ...attributes, "error.type": event.errorClass });
    },
  });
  lifecycle.onStop(() => fx.stop());
  // The third source of rates (VAL-05@accounts FR 6, FR 7): a loop of its own, so neither update waits for or fails
  // the other. No alert letter; in the synthetic mode nothing starts.
  const blended = startBlendedRatesRefresh({
    db: databases.for("fx-rates"),
    mode: config.providerMode,
    report: (event) => {
      const attributes = { "ws.module": "fx-rates", "ws.job.name": "fx-rates.blended-refresh" };
      if (event.kind === "updated") {
        logEvent("fx_rates.blended_updated", "info", { ...attributes, "ws.outcome": "success" });
        void markReportsRatesChanged(reportsRates);
      } else if (event.kind === "failed")
        logEvent("fx_rates.blended_attempt_failed", "warn", {
          ...attributes,
          "error.type": event.errorClass,
        });
      else if (event.kind === "past-failed")
        logEvent("fx_rates.blended_past_failed", "warn", { ...attributes, "error.type": event.errorClass });
      else if (event.kind === "stale") logEvent("fx_rates.blended_stale", "error", attributes);
    },
  });
  if (blended) lifecycle.onStop(() => blended.stop());
  // Closing prices (INV-02@accounts): off unless switched on; a blocked switch is loud, the source is never asked.
  const prices = startMarketPriceRefresh({
    db: databases.for("fx-rates"),
    mode: config.providerMode,
    enabled: config.marketPriceFeed,
    deployed: config.deployed,
    report: (event) => {
      const attributes = { "ws.module": "fx-rates", "ws.job.name": "market-prices.refresh" };
      if (event.kind === "updated") {
        logEvent("market_prices.updated", "info", { ...attributes, "ws.outcome": "success" });
        void markReportsRatesChanged(reportsRates);
      } else if (event.kind === "failed")
        logEvent("market_prices.attempt_failed", "warn", { ...attributes, "error.type": event.errorClass });
      else if (event.kind === "stale") logEvent("market_prices.stale", "error", attributes);
    },
  });
  if (prices.blocked === null) lifecycle.onStop(() => prices.stop());
  else if (prices.blocked !== "off")
    logEvent("market_prices.blocked", "error", { "ws.module": "fx-rates", "error.type": prices.blocked });
}

await server.listen({ host: config.host, port: config.port });
logEvent("process.started", "info", { "ws.role": config.role });
/**
 * Lifecycle lines written directly to stdout, outside telemetry: «stopped» comes after telemetry has stopped.
 * Same base fields as the server log lines of `WS_TELEMETRY=off` (time, severity, event), no personal data.
 */
const lifecycleLine = (event: string, severity: "INFO" | "WARN", fields: Record<string, string | number>) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), severity, event, ...fields }));
lifecycleLine("started", "INFO", { role: config.role, port: config.port });

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    void lifecycle.stop().then((outcome) => {
      lifecycleLine("stopped", outcome === "clean" ? "INFO" : "WARN", { role: config.role, outcome });
      process.exit(outcome === "clean" ? 0 : 1);
    });
  });
}
