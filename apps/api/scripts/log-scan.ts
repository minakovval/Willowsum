/**
 * The weekly scan of the server's log lines (CICD-07@cloud FR 7): `journalctl … | node scripts/log-scan.ts`, run by
 * /opt/willowsum/log-scan in the live image (`docker compose run -T logscan`). Reads JSON lines from stdin and prints one
 * `<field>:<detector>` per finding, at most 20, never a value. The caller ends stdin with a `#end` line; only when that
 * line came last is the scan whole, and the last output line is `#complete skipped=<lines that were not JSON objects>`
 * (an empty or cut stdin would otherwise read as a clean week). Exit 0: scanned; 2: stdin could not be read.
 */
import { createInterface } from "node:readline";
import { logScanner } from "./lib/log-scan.ts";

try {
  const scanner = logScanner();
  let ended = false;
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    ended = line === "#end";
    if (!ended) scanner.add(line);
  }
  for (const { field, detector } of scanner.findings) console.log(`${field}:${detector}`);
  if (ended) console.log(`#complete skipped=${scanner.skipped}`);
} catch {
  console.error("log scan: stdin could not be read");
  process.exit(2);
}
