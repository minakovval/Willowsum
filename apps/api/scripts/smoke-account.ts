/**
 * Prepares the smoke account of the test space (CICD-05@cloud FR 4): a confirmed account with the address and password
 * of smoke.env, its own space and one open account in it, through the modules' own use cases. Run by
 * /opt/willowsum/deploy in the new release's image (`docker compose run smoke-account`) after the migrations and
 * before the proxy switches, and by the operator once at the first deployment. Safe to repeat: a second run changes
 * nothing. It refuses an address that has an account it did not make, and a password other than the one it made it
 * with. It never touches a flag: the operator turns them on with scripts/flags.ts and marks the printed space as a
 * test space. Uses api.env (the module roles) and smoke.env. Prints the space id only, never the address or the
 * password. Exit 0 = ready, 1 = refused or failed, 2 = not configured.
 *   node scripts/smoke-account.ts
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createAccountsServices, createFileAccountCreation } from "../src/modules/accounts/index.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createHouseholdSpaces, createSpaceTodays } from "../src/modules/household/index.ts";
import { createSmokeAccounts } from "../src/modules/identity/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { keyManagement } from "../src/platform/adapters/kms/index.ts";
import { ConfigError, loadConfig, requireVault } from "../src/platform/config/config.ts";
import { CONTEXT_ROLE } from "../src/platform/db/isolation.ts";
import { ModuleDatabases } from "../src/platform/db/module-db.ts";
import { moduleRoleName, topologicalOrder, type ModuleRules } from "../src/platform/modules/rules.ts";

/** The name of the account, its space («Родина випуску») and the money account in it: plainly synthetic. */
const NAME = "Перевірка випуску";
const REFUSALS = {
  invalid:
    "WS_SMOKE_EMAIL or WS_SMOKE_PASSWORD breaks the sign-up rules (a valid address, a long enough password)",
  "not-ours":
    "the address of smoke.env has an account this command did not make; give smoke.env its own address",
  "other-password":
    "the smoke account has another password; put the former one back in smoke.env, or give smoke.env a new address",
} as const;

const email = process.env["WS_SMOKE_EMAIL"];
const password = process.env["WS_SMOKE_PASSWORD"];
if (process.argv.length !== 2 || !email || !password) {
  console.error("usage: smoke-account.ts, with WS_SMOKE_EMAIL and WS_SMOKE_PASSWORD set");
  process.exit(2);
}

/** A stable UUID of the space's one money account, so a repeated run finds it instead of making a second. */
function walletId(householdId: string): string {
  const h = createHash("sha256").update(`smoke-wallet:${householdId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const noKeys = () => Promise.reject(new Error("smoke account: nothing to seal or open"));

let databases: ModuleDatabases | undefined;
try {
  const modules = topologicalOrder(
    JSON.parse(readFileSync(new URL("../module-rules.json", import.meta.url), "utf8")) as ModuleRules,
  );
  const config = loadConfig(process.env, "worker", modules);
  const { database } = config;
  const kms = keyManagement(config.providerMode, () => requireVault(config), {
    deployed: config.deployed,
    realData: config.kms.realData,
    ...(config.kms.keyFile !== undefined ? { keyFile: config.kms.keyFile } : {}),
    createKeyFile: false,
  });
  const connection = { host: database.host, port: database.port, database: database.name, ssl: database.ssl };
  databases = new ModuleDatabases({
    connectionFor: (module) => ({
      ...connection,
      user: moduleRoleName(module),
      password: database.modulePasswords.get(module) ?? "",
    }),
    context: { ...connection, user: CONTEXT_ROLE, password: database.contextPassword },
    poolSize: 1,
  });
  const audit = createAuditLog(databases.for("audit"));

  const account = await createSmokeAccounts({ db: databases.for("identity"), audit }).ensure({
    email,
    password,
    displayName: NAME,
  });
  if (account.kind === "refused") {
    console.error(`smoke account refused: ${REFUSALS[account.reason]}`);
    process.exitCode = 1;
  } else {
    const space = await createHouseholdSpaces(databases.for("household"), audit, kms).ensureFirstSpace({
      accountId: account.accountId,
      displayName: NAME,
    });
    const now = () => Date.now();
    const accounts = createFileAccountCreation(
      databases.for("accounts"),
      createAccountsServices({
        ledger: createLedger(databases.for("ledger")),
        liabilities: createLiabilities(databases.for("liabilities"), audit),
        // The account has no number, so nothing is sealed: the command gets no `SpaceKeys` (ARC-01@poc FR 2).
        keys: { seal: noKeys, open: noKeys },
        fx: createFxReporting({ db: databases.for("fx-rates"), now }),
        audit,
        clock: { now },
        newId: randomUUID,
        walletUsage: [],
        pendingPostings: [],
        spaceToday: createSpaceTodays(databases.for("household"), now),
      }),
    );
    const wallet = await accounts.create(space.householdId, account.accountId, {
      id: walletId(space.householdId),
      name: NAME,
      bank: null,
      currency: "EUR",
      number: null,
    });
    if (wallet.kind !== "created" && wallet.kind !== "exists") {
      console.error("smoke account failed: the test space takes no account");
      process.exitCode = 1;
    } else {
      console.log(`smoke account ready: test space ${space.householdId}`);
    }
  }
} catch (error) {
  // Variable names, or the error's class and SQLSTATE: a database message may hold connection details or values.
  const code = (error as { code?: unknown } | null)?.code;
  console.error(
    error instanceof ConfigError
      ? error.message
      : `smoke account failed: ${error instanceof Error ? error.constructor.name : "Error"}${
          typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? ` ${code}` : ""
        }`,
  );
  process.exitCode = 1;
} finally {
  await databases?.end();
}
