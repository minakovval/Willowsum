/**
 * The owner's on-demand ledger integrity check (FIN-04@PoC FR 9; wave-4 row 17): `pnpm local:integrity` runs it on
 * the `pnpm local:dev` database. DATABASE_URL is a superuser URL of a PostgreSQL on this machine (the same rule as
 * `pnpm local:dev`); the session is read-only. Prints the number of violations per kind; never the URL, amounts,
 * names or ids (scripts/lib/ledger-integrity.ts).
 *   node scripts/ledger-integrity.ts
 * Exit code: 0 no violations, 1 violations or a space not checked, 2 the check could not run.
 * Everything is imported inside the guard below: Node exits 1 when a static import fails (a missing `pg` before
 * `pnpm install`), which would read as «violations found».
 */
const EXIT_NOT_RUN = 2;
const fail = (message: string): never => {
  console.error(`ledger-integrity: ${message}`);
  process.exit(EXIT_NOT_RUN);
};

let loaded;
try {
  loaded = await Promise.all([
    import("pg"),
    import("./lib/ledger-integrity.ts"),
    import("./lib/local-dev.ts"),
  ]);
} catch (error) {
  // Only the code: the message holds local paths.
  const code = (error as { code?: unknown } | null)?.code;
  fail(
    `the check could not load (${typeof code === "string" ? code : "error"}): run \`pnpm install\` first.`,
  );
}
const [{ default: pg }, lib, { assertLocalServer }] = loaded!;
const {
  LEDGER_INTEGRITY_USAGE,
  READ_ONLY_OPTIONS,
  ledgerIntegrityErrorMessage,
  ledgerIntegrityExitCode,
  ledgerIntegrityReport,
  parseLedgerIntegrityArgs,
  runLedgerIntegrity,
} = lib;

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

let client: InstanceType<typeof pg.Client> | undefined;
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
