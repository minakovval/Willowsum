/**
 * The letter about a stale copy (NFR-16@cloud FR 5): `node scripts/backup-alert.ts wal=22 files=?`, or about a finding of the log scan (CICD-07@cloud FR 7): `logpii=<field>:<detector>`, run by
 * /opt/willowsum/alert-send in the live release image (`docker compose run alert`) with api.env, so the letter goes
 * through the app's own mail adapter (`WS_PROVIDER_MODE`, `WS_MAIL_API_KEY`, `WS_MAIL_FROM`, `WS_ALERT_EMAIL`).
 * Exit 0: sent; 1: not sent; 2: wrong arguments. The address and the key are never printed; a failure prints only `config` or `provider`.
 */
import { mailSender } from "../src/platform/adapters/mail/index.ts";
import { backupAlertMessage, parseStale, sendAlert } from "./lib/backup-alert.ts";
import { drillAlertMessage, isDrillArgs, parseDrill } from "./lib/drill-alert.ts";
import { logAlertMessage, parseLogFindings } from "./lib/log-alert.ts";

/** `config` for the settings this script checks itself, `provider` for anything raised while sending. */
function failureCategory(error: unknown): "config" | "provider" {
  return error instanceof ConfigError ? "config" : "provider";
}
class ConfigError extends Error {}

let letter;
try {
  // `logpii=<field>:<detector>` arguments are the findings of the weekly log scan (CICD-07@cloud FR 7), the rest are copies.
  const args = process.argv.slice(2);
  // `drill=`, `nodrill=` and `drillfail=` arguments are the weekly restore drill (CICD-07@cloud FR 3).
  letter = args[0]?.startsWith("logpii=")
    ? logAlertMessage(parseLogFindings(args))
    : isDrillArgs(args)
      ? drillAlertMessage(parseDrill(args))
      : backupAlertMessage(parseStale(args));
} catch (error) {
  console.error((error as Error).message);
  process.exit(2);
}
try {
  // The synthetic adapter would «send» into memory and report success: only the live one is a letter.
  if (process.env["WS_PROVIDER_MODE"] !== "live") throw new ConfigError("WS_PROVIDER_MODE is not live");
  if (!process.env["WS_ALERT_EMAIL"]) throw new ConfigError("WS_ALERT_EMAIL is not set");
  const apiKey = process.env["WS_MAIL_API_KEY"];
  const from = process.env["WS_MAIL_FROM"];
  const mail = mailSender("live", () => {
    if (!apiKey || !from) throw new ConfigError("WS_MAIL_API_KEY and WS_MAIL_FROM are not set");
    return { apiKey, from };
  });
  await sendAlert(letter, mail, process.env["WS_ALERT_EMAIL"]);
  console.log("alert sent");
} catch (error) {
  // A fixed category only: the message of a provider error can hold the address or a key.
  console.error(`alert not sent: ${failureCategory(error)}`);
  process.exit(1);
}
