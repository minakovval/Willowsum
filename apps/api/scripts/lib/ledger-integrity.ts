/**
 * The owner's on-demand ledger integrity check (FIN-04@PoC FR 9; wave-4 row 17, PoC exit condition 5): the four
 * checks of the daily run (`INTEGRITY_CHECKS`, `createLedgerIntegrityCheck`) over every space of the owner's local
 * database, in read-only transactions, printing the number of violations per kind and nothing else — no amounts,
 * names, ids, spaces or connection details (agents never see the owner's data).
 */
import type pg from "pg";
import {
  createLedgerIntegrityCheck,
  INTEGRITY_CHECKS,
  type IntegrityFindings,
} from "../../src/modules/ledger/index.ts";
import { createSpaceDirectory } from "../../src/modules/household/index.ts";
import type {
  HouseholdQueryRunner,
  ModuleDatabase,
  ModuleQueryRunner,
} from "../../src/platform/db/module-db.ts";
import { schemaName } from "../../src/platform/modules/rules.ts";

export const LEDGER_INTEGRITY_USAGE = `Usage: node scripts/ledger-integrity.ts   (pnpm local:integrity)
Runs the ledger integrity checks on the database of DATABASE_URL (a PostgreSQL on this machine) without changing it.
Prints the number of violations per kind; no amounts, names or ids.
Exit code: 0 no violations, 1 violations found or a space could not be checked, 2 the check could not run.`;

/** Exit codes: the owner (and a script) can tell «clean», «found something» and «did not run» apart. */
export const EXIT_CLEAN = 0;
export const EXIT_FINDINGS = 1;
export const EXIT_NOT_RUN = 2;

export function parseLedgerIntegrityArgs(args: readonly string[]): void {
  if (args.length > 0) throw new Error(`no arguments expected: ${args.length} given`);
}

/** The settings of the connection: every transaction of the session is read-only, whatever the code sends. */
export const READ_ONLY_OPTIONS = "-c default_transaction_read_only=on";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The transactions of one module's schema on a single superuser connection, each `READ ONLY` and rolled back at the
 * end: nothing can be written (PostgreSQL refuses it with SQLSTATE 25006). Module roles are not used — their passwords
 * belong to a running `pnpm local:dev` and are not stored — so row policies do not apply; the module's SQL filters by
 * `household_id` itself (`INTEGRITY` in the ledger store), as the code-side filter of every module query does.
 */
export function readOnlyModuleDatabase(
  client: Pick<pg.ClientBase, "query" | "escapeIdentifier">,
  module: string,
): Pick<ModuleDatabase, "inHousehold" | "transaction"> {
  const schema = client.escapeIdentifier(schemaName(module));
  async function run<T>(work: (q: ModuleQueryRunner) => Promise<T>): Promise<T> {
    await client.query("BEGIN TRANSACTION READ ONLY");
    let open = true;
    try {
      // Checked, not assumed: a URL's `options=` can turn the session default off, and nothing runs unless the
      // server itself says this transaction is read-only.
      const { rows } = await client.query<{ ro: string }>(
        "SELECT current_setting('transaction_read_only') AS ro",
      );
      if (rows[0]?.ro !== "on") throw new Error("the transaction is not read-only");
      // A parameter, not SQL text: the value is the escaped schema name and pg_temp last.
      await client.query("SELECT set_config('search_path', $1, true)", [`${schema}, pg_temp`]);
      await client.query(`SET LOCAL TimeZone = 'UTC'`);
      return await work({
        query: <R extends pg.QueryResultRow>(text: string, values?: readonly unknown[]) => {
          if (!open) return Promise.reject(new Error("This transaction has ended"));
          return client.query<R>(text, values as unknown[] | undefined);
        },
      });
    } finally {
      open = false;
      await client.query("ROLLBACK");
    }
  }
  return {
    transaction: (work) => run(work),
    inHousehold: (householdId, work) => {
      if (!UUID_RE.test(householdId)) return Promise.reject(new Error("householdId must be a UUID"));
      return run((q) => work({ ...q, householdId } satisfies HouseholdQueryRunner));
    },
  };
}

export interface LedgerIntegrityResult {
  readonly findings: IntegrityFindings;
  /** Spaces whose check failed with an error (their violations are unknown). */
  readonly failedSpaces: number;
  /** Spaces checked or tried. */
  readonly spaces: number;
}

/** The daily run's checks, reused as they are: no alert letter, no server-log event, nothing written. */
export async function runLedgerIntegrity(
  client: Pick<pg.ClientBase, "query" | "escapeIdentifier">,
): Promise<LedgerIntegrityResult> {
  const directory = createSpaceDirectory(readOnlyModuleDatabase(client, "household"));
  const ids = await directory.spaceIds();
  let failedSpaces = 0;
  const findings = await createLedgerIntegrityCheck(
    readOnlyModuleDatabase(client, "ledger"),
    async () => ids,
    () => undefined,
    (n) => {
      failedSpaces = n;
    },
  ).run();
  return { findings, failedSpaces, spaces: ids.length };
}

const TITLES: Record<(typeof INTEGRITY_CHECKS)[number], string> = {
  "unbalanced-entry": "entries",
  "empty-entry": "entries",
  "reversal-mismatch": "entries",
  "balance-cache": "accounts",
};

/** The report: fixed words and counts only, one line per check in the fixed order of the checks. */
export function ledgerIntegrityReport(result: LedgerIntegrityResult): string {
  return [
    `Ledger integrity check: ${result.spaces} space(s).`,
    ...INTEGRITY_CHECKS.map((check) => `${check}: ${result.findings[check]} ${TITLES[check]}`),
    `spaces-not-checked: ${result.failedSpaces}`,
    hasViolations(result)
      ? "Violations found. Nothing was changed; agents see only these counts."
      : "No violations.",
  ].join("\n");
}

const hasViolations = (result: LedgerIntegrityResult) =>
  result.failedSpaces > 0 || INTEGRITY_CHECKS.some((check) => result.findings[check] > 0);

export const ledgerIntegrityExitCode = (result: LedgerIntegrityResult): number =>
  hasViolations(result) ? EXIT_FINDINGS : EXIT_CLEAN;

/**
 * What went wrong, without the error's message: a driver or server message may hold the URL, host, user, database
 * or a value. Only a fixed text and the error's code or class.
 */
export function ledgerIntegrityErrorMessage(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "3D000") return "The database does not exist yet: run `pnpm local:dev` once first.";
  if (code === "28P01" || code === "28000") return "PostgreSQL refused the login (code " + code + ").";
  if (code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "EHOSTUNREACH" || code === "ETIMEDOUT")
    return `PostgreSQL is not reachable (${code}): start it with \`pnpm local:up\` or check WS_TEST_PG_ADMIN_URL.`;
  if (code === "42P01" || code === "3F000")
    return `The database has no ledger tables (code ${code}): is it the \`pnpm local:dev\` database?`;
  const kind =
    typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)
      ? `code ${code}`
      : error instanceof Error
        ? error.constructor.name || "Error"
        : typeof error;
  return `The integrity check failed (${kind}).`;
}
