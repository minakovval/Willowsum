/**
 * The letter about a stale copy (NFR-16@cloud FR 5): `node scripts/backup-alert.ts wal=22 files=?`, run by
 * /opt/willowsum/alert-send in the live release image (`docker compose run alert`) with api.env, so the letter goes
 * through the app's own mail adapter (`WS_PROVIDER_MODE`, `WS_MAIL_API_KEY`, `WS_MAIL_FROM`, `WS_ALERT_EMAIL`).
 * Exit 0: sent; 1: not sent; 2: wrong arguments. The address and the key are never printed.
 */
import { mailSender } from "../src/platform/adapters/mail/index.ts";
import { parseStale, sendBackupAlert } from "./lib/backup-alert.ts";

let stale;
try {
  stale = parseStale(process.argv.slice(2));
} catch (error) {
  console.error((error as Error).message);
  process.exit(2);
}
try {
  // The synthetic adapter would «send» into memory and report success: only the live one is a letter.
  if (process.env["WS_PROVIDER_MODE"] !== "live") throw new Error("WS_PROVIDER_MODE is not live");
  const apiKey = process.env["WS_MAIL_API_KEY"];
  const from = process.env["WS_MAIL_FROM"];
  const mail = mailSender("live", () => {
    if (!apiKey || !from) throw new Error("WS_MAIL_API_KEY and WS_MAIL_FROM are not set");
    return { apiKey, from };
  });
  await sendBackupAlert(stale, mail, process.env["WS_ALERT_EMAIL"]);
  console.log("backup alert sent");
} catch (error) {
  console.error(`backup alert not sent: ${(error as Error).name}`);
  process.exit(1);
}
