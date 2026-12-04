import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";

/**
 * STOPGAP. `pnpm local:dev` shows the e-mail confirmation link only at its stdin prompt, and `pnpm evaluator` holds
 * that prompt (#1092 follow-up), so a scenario has no supported way to confirm an e-mail. Until the runner offers one,
 * this helper does what the prompt does (a fresh token in place of the live link), but only when the person running
 * the scenarios hands it the superuser URL of the PostgreSQL cluster in WS_EVALUATOR_CONFIRM_PG_URL (the runner
 * itself never passes a database URL to scenarios). Without it the scenario that needs a confirmed account fails
 * with the reason below.
 */
export function confirmationLinkFor(email: string, origin: string): string {
  const adminUrl = process.env["WS_EVALUATOR_CONFIRM_PG_URL"];
  if (!adminUrl) {
    throw new Error(
      "BLOCKED: no way to get the confirmation link in a scenario (pnpm local:dev prints it only at the prompt that " +
        "pnpm evaluator holds). Set WS_EVALUATOR_CONFIRM_PG_URL to the cluster's superuser URL for a local run.",
    );
  }
  const psql = (url: string, sql: string) =>
    execFileSync("psql", [url, "-v", "ON_ERROR_STOP=1", "-At", "-c", sql], { encoding: "utf8" }).trim();
  const databases = psql(
    adminUrl,
    "SELECT datname FROM pg_database WHERE datname LIKE 'ws\\_t\\_evaluator\\_%'",
  )
    .split("\n")
    .filter(Boolean);
  if (databases.length !== 1)
    throw new Error(`expected one running evaluator database, found ${databases.length}`);
  const url = new URL(adminUrl);
  url.pathname = `/${databases[0]}`;
  const token = randomBytes(32).toString("base64url");
  const digest = createHash("sha256").update(token, "utf8").digest("hex");
  const safeEmail = email.toLowerCase().replace(/'/g, "''");
  const updated = psql(
    url.toString(),
    `WITH u AS (UPDATE identity.email_confirmations c SET token_digest = decode('${digest}', 'hex')
       FROM identity.accounts a WHERE a.id = c.account_id AND a.email_normalized = '${safeEmail}'
        AND c.used_at IS NULL AND c.revoked_at IS NULL AND c.expires_at > now() RETURNING 1) SELECT count(*) FROM u`,
  );
  if (updated !== "1") throw new Error("no live confirmation link for this email");
  return `${origin}/#/verify?token=${encodeURIComponent(token)}`;
}
