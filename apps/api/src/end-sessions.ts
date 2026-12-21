/**
 * The operator's command on the server after a restore of the database from a copy (NFR-16@cloud FR 10; runbook
 * docs/ops/restore-runbook.md): ends every open session of every account and writes each end to the sign-in journal
 * (NFR-15 FR 29). Run in the API image with the app's configuration, while the application is stopped:
 *   node src/end-sessions.ts
 * It lives in src/ because the image holds all of it (and only listed scripts). No HTTP route leads here. Safe to run
 * again. Prints the number of sessions ended and nothing else. Exit 0: done; 1: not done, no session was ended (a
 * fixed category only: a database error message can hold values); 2: arguments were given.
 */
import { readFileSync } from "node:fs";
import { createAuditLog } from "./modules/audit/index.ts";
import { createSpaceDirectory } from "./modules/household/index.ts";
import { createSessionRevocation } from "./modules/identity/index.ts";
import { ConfigError, loadConfig } from "./platform/config/config.ts";
import { CONTEXT_ROLE } from "./platform/db/isolation.ts";
import { ModuleDatabases } from "./platform/db/module-db.ts";
import { moduleRoleName, topologicalOrder, type ModuleRules } from "./platform/modules/rules.ts";

if (process.argv.length > 2) {
  console.error("usage: node src/end-sessions.ts (no arguments)");
  process.exit(2);
}
let databases: ModuleDatabases | undefined;
try {
  const modules = topologicalOrder(
    JSON.parse(readFileSync(new URL("../module-rules.json", import.meta.url), "utf8")) as ModuleRules,
  );
  // The settings of the worker, which needs no web origin, mail or captcha: the database ones are used.
  const { database } = loadConfig(process.env, "worker", modules);
  const connection = {
    host: database.host,
    port: database.port,
    database: database.name,
    ssl: database.ssl,
  };
  databases = new ModuleDatabases({
    connectionFor: (module) => ({
      ...connection,
      user: moduleRoleName(module),
      password: database.modulePasswords.get(module) ?? "",
    }),
    context: { ...connection, user: CONTEXT_ROLE, password: database.contextPassword },
    poolSize: 1,
  });
  const ended = await createSessionRevocation({
    db: databases.for("identity"),
    audit: createAuditLog(databases.for("audit")),
    spaces: createSpaceDirectory(databases.for("household")),
  }).endAll();
  console.log(ended);
} catch (error) {
  console.error(
    `sessions not ended: ${error instanceof ConfigError ? `config (${error.message})` : "database"}`,
  );
  process.exitCode = 1;
} finally {
  await databases?.end();
}
