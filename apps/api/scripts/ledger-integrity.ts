/**
 * The owner's on-demand ledger integrity check (FIN-04@PoC FR 9; wave-4 row 17): `pnpm local:integrity` runs it on
 * the `pnpm local:dev` database. DATABASE_URL is a superuser URL of a PostgreSQL on this machine (the same rule as
 * `pnpm local:dev`); the session is read-only. Prints the number of violations per kind; never the URL, amounts,
 * names or ids (scripts/lib/ledger-integrity.ts).
 *   node scripts/ledger-integrity.ts
 * Exit code: 0 no violations, 1 violations or a space not checked, 2 the check could not run.
 */
import pg from "pg";
import {
  EXIT_NOT_RUN,
  LEDGER_INTEGRITY_USAGE,
  READ_ONLY_OPTIONS,
  ledgerIntegrityErrorMessage,
  ledgerIntegrityExitCode,
  ledgerIntegrityReport,
  parseLedgerIntegrityArgs,
  runLedgerIntegrity,
} from "./lib/ledger-integrity.ts";
import { assertLocalServer } from "./lib/local-dev.ts";

const fail = (message: string): never => {
  console.error(`ledger-integrity: ${message}`);
  process.exit(EXIT_NOT_RUN);
};

try {
  parseLedgerIntegrityArgs(process.argv.slice(2));
} catch (error) {
  fail(`${(error as Error).message}\n${LEDGER_INTEGRITY_USAGE}`);
}

const url = process.env["DATABASE_URL"];
if (!url) fail("DATABASE_URL is not set (run it through `pnpm local:integrity`).");
try {
  // The owner's data stays on this machine: never a remote server, whatever the URL says.
  assertLocalServer(url!);
} catch {
  fail("DATABASE_URL must point at a PostgreSQL on this machine.");
}

let client: pg.Client | undefined;
try {
  // Inside the try: pg reads the URL (and any sslrootcert / sslcert file it names) here, and a failure is «could not
  // run» (2) with a fixed message, never an uncaught stack trace and exit 1 («violations»).
  client = new pg.Client({
    connectionString: url!,
    options: READ_ONLY_OPTIONS,
    application_name: "ws-ledger-integrity",
    connectionTimeoutMillis: 10_000,
  });
  client.on("error", () => undefined);
  await client.connect();
  const result = await runLedgerIntegrity(client);
  console.log(ledgerIntegrityReport(result));
  process.exitCode = ledgerIntegrityExitCode(result);
} catch (error) {
  console.error(`ledger-integrity: ${ledgerIntegrityErrorMessage(error)}`);
  process.exitCode = EXIT_NOT_RUN;
} finally {
  await client?.end().catch(() => undefined);
}
