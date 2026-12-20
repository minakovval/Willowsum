/**
 * The owner's measurement of database connections in the cloud (ADR-0017 «Що виміряти в хмарі»; C11 part 2). Read-only:
 * it samples `pg_stat_activity` and prints the peaks per login role against the database limit — counts only, never
 * query text, process ids, addresses or the URL.
 *   DATABASE_URL=<a monitoring role that may read pg_stat_activity: pg_monitor> node scripts/measure-connections.ts [samples] [interval-seconds]
 * Defaults: 60 samples, 5 s apart. Run it on the server during the busiest hour. Exit code: 0 below 80 % of the limit,
 * 1 above it (the ADR's trigger to ask the owner again), 2 the measurement could not run.
 * Imports sit inside the guard so that a missing `pg` reads as «could not run», not as «over the limit».
 */
const NOT_RUN = 2;
const fail = (message: string): never => {
  console.error(`measure-connections: ${message}`);
  process.exit(NOT_RUN);
};

const [samplesArg = "60", intervalArg = "5"] = process.argv.slice(2);
const count = Number(samplesArg);
const interval = Number(intervalArg);
if (!Number.isInteger(count) || count < 1 || count > 10_000 || !(interval >= 1) || interval > 3600)
  fail("usage: measure-connections.ts [samples 1-10000] [interval-seconds 1-3600]");
const url = process.env["DATABASE_URL"];
if (!url) fail("DATABASE_URL is not set");

let loaded;
try {
  loaded = await Promise.all([import("pg"), import("./lib/connection-report.ts")]);
} catch {
  fail("could not load: run `pnpm install` first.");
}
const [{ default: pg }, report] = loaded!;
const client = new pg.Client({ connectionString: url });
try {
  await client.connect();
  await client.query("SET default_transaction_read_only = on");
  const samples = [];
  for (let i = 0; i < count; i += 1) {
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, interval * 1000));
    samples.push(await report.sampleConnections(client));
  }
  const summary = report.summarise(samples);
  console.log(JSON.stringify(summary, null, 2));
  process.exitCode = summary.overThreshold ? 1 : 0;
} catch (error) {
  const code = (error as { code?: unknown } | null)?.code;
  fail(`the measurement failed (${typeof code === "string" ? code : "error"}).`);
} finally {
  await client.end().catch(() => undefined);
}
