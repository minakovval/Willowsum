/**
 * The weekly scan of the server's log lines (CICD-07@cloud FR 7): `journalctl … | node scripts/log-scan.ts`, run by
 * /opt/willowsum/log-scan in the live image (`docker compose run -T logscan`). Reads JSON lines from stdin and prints one
 * `<field>:<detector>` per finding, at most 20, never a value. Exit 0: scanned; 2: stdin could not be read.
 */
import { createInterface } from "node:readline";
import { logScanner } from "./lib/log-scan.ts";

try {
  const scanner = logScanner();
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) scanner.add(line);
  for (const { field, detector } of scanner.findings) console.log(`${field}:${detector}`);
} catch {
  console.error("log scan: stdin could not be read");
  process.exit(2);
}
