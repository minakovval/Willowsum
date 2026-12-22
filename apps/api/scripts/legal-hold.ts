/**
 * Legal hold on a space or an account (NFR-12@accounts FR 6): placed and lifted by the operator only — there is no
 * application route and no admin screen in this release. An allowlisted production action like scripts/erasure.ts.
 * While a hold stands, no path deletes the data for good: «clear all data», the erasure script, the daily deletion of
 * unconfirmed accounts and of unfinished imports. Every placing and lifting is in the platform log first.
 *   node scripts/legal-hold.ts place|lift --space <uuid>|--account <uuid> --reason <ref> | list
 */
import { readFileSync } from "node:fs";
import pg from "pg";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { insertHold, liftHold, listHolds, lockHoldSubject } from "../src/modules/household/index.ts";
import { liftAccountHold, placeAccountHold } from "../src/modules/identity/index.ts";
import { ConfigError, loadConfig } from "../src/platform/config/config.ts";
import { CONTEXT_ROLE } from "../src/platform/db/isolation.ts";
import { ModuleDatabases } from "../src/platform/db/module-db.ts";
import { moduleRoleName, topologicalOrder, type ModuleRules } from "../src/platform/modules/rules.ts";
import { LEGAL_HOLD_USAGE, parseLegalHoldCommand, type LegalHoldCommand } from "./lib/legal-hold-cli.ts";

const modules = topologicalOrder(
  JSON.parse(readFileSync(new URL("../module-rules.json", import.meta.url), "utf8")) as ModuleRules,
);

let command: LegalHoldCommand;
try {
  command = parseLegalHoldCommand(process.argv.slice(2));
} catch (error) {
  console.error(`${(error as Error).message}\n${LEGAL_HOLD_USAGE}`);
  process.exit(2);
}

const adminUrl = process.env["DATABASE_URL"];
if (!adminUrl) {
  console.error("DATABASE_URL (the migration role) is not set");
  process.exit(2);
}

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig(process.env, "worker", modules);
} catch (error) {
  console.error(error instanceof ConfigError ? error.message : "Configuration error");
  process.exit(1);
}
const { database } = config;
const connection = { host: database.host, port: database.port, database: database.name, ssl: database.ssl };
const databases = new ModuleDatabases({
  connectionFor: (module) => ({
    ...connection,
    user: moduleRoleName(module),
    password: database.modulePasswords.get(module) ?? "",
  }),
  context: { ...connection, user: CONTEXT_ROLE, password: database.contextPassword },
  poolSize: 1,
});

const admin = new pg.Client({ connectionString: adminUrl });
try {
  await admin.connect();
  await admin.query("BEGIN");
  if (command.kind === "list") {
    console.log(JSON.stringify(await listHolds(admin)));
  } else {
    const { kind, subject, reasonRef } = command;
    const exists = await lockHoldSubject(admin, subject);
    // An account may have no space (after «clear all data»): its hold still stands. A space must exist.
    const account =
      subject.kind === "account" && kind === "place"
        ? await placeAccountHold(admin, subject.id, reasonRef)
        : exists;
    if (kind === "place" && !account) throw new Error(`No such ${subject.kind}`);
    const changed =
      kind === "place" ? await insertHold(admin, subject, reasonRef) : await liftHold(admin, subject);
    if (subject.kind === "account" && kind === "lift") await liftAccountHold(admin, subject.id);
    // Before the commit: a hold never stands, or goes, without its entry.
    if (changed)
      await createAuditLog(databases.for("audit")).recordPlatform({
        actor: { kind: "system" },
        channel: "system",
        entity: { type: `data-erasure.${subject.kind}-hold`, id: subject.id },
        action: kind === "place" ? "create" : "delete",
        changes: [{ field: "reasonRef", before: null, after: reasonRef, sensitive: false }],
      });
    console.log(
      JSON.stringify({ kind: subject.kind, subjectId: subject.id, held: kind === "place", changed }),
    );
  }
  await admin.query("COMMIT");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Legal hold failed");
  process.exitCode = 1;
} finally {
  await admin.end();
  await databases.end();
}
