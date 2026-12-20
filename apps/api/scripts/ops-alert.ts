/**
 * The letter about a failed delivery step (CICD-09@cloud FR 1): `node scripts/ops-alert.ts event=rolled-back tag=abcdef0`,
 * run by /opt/willowsum/alert-send (`event=` arguments) in the live release image with api.env, so the letter goes
 * through the app's own mail adapter. Exit 0: sent; 1: not sent; 2: wrong arguments. The address and the key are never
 * printed; a failure prints only `config` or `provider`.
 */
import { mailSender } from "../src/platform/adapters/mail/index.ts";
import { parseOpsAlert, sendOpsAlert } from "./lib/ops-alert.ts";

class ConfigError extends Error {}

let alert;
try {
  alert = parseOpsAlert(process.argv.slice(2));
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
  await sendOpsAlert(alert, mail, process.env["WS_ALERT_EMAIL"]);
  console.log("ops alert sent");
} catch (error) {
  // A fixed category only: the message of a provider error can hold the address or a key.
  console.error(`ops alert not sent: ${error instanceof ConfigError ? "config" : "provider"}`);
  process.exit(1);
}
