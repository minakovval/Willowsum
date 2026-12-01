/**
 * Loads the template files of the library (IMP-10@PoC FR 3, FR 6, FR 10) from `import-library/templates` into the
 * platform's library table. Run at deploy, after the migrations (`pnpm --filter @willowsum/api import-library:load`),
 * with the same configuration as the processes (WS_DB_*, the module passwords). Idempotent: a version already loaded is
 * skipped, a changed file under the same version, an older version or a bad file fails the run (exit 1) and loads
 * nothing; every created version and replacement is an entry of the platform audit log. The output names keys,
 * versions and counts only — never a file's content.
 */
import { readFileSync } from "node:fs";
import { createAuditLog } from "../src/modules/audit/index.ts";
import {
  createImportRecipesLibrary,
  describeProblem,
  LibraryLoadError,
} from "../src/modules/import-recipes/index.ts";
import { ConfigError, loadConfig } from "../src/platform/config/config.ts";
import { CONTEXT_ROLE } from "../src/platform/db/isolation.ts";
import { ModuleDatabases } from "../src/platform/db/module-db.ts";
import { moduleRoleName, topologicalOrder, type ModuleRules } from "../src/platform/modules/rules.ts";
import { readTemplateSources } from "./lib/import-library.ts";

const modules = topologicalOrder(
  JSON.parse(readFileSync(new URL("../module-rules.json", import.meta.url), "utf8")) as ModuleRules,
);

let databases: ModuleDatabases;
try {
  const { database } = loadConfig(process.env, "worker", modules);
  const connection = { host: database.host, port: database.port, database: database.name, ssl: database.ssl };
  databases = new ModuleDatabases({
    connectionFor: (module) => ({
      ...connection,
      user: moduleRoleName(module),
      password: database.modulePasswords.get(module) ?? "",
    }),
    context: { ...connection, user: CONTEXT_ROLE, password: database.contextPassword },
    poolSize: 1,
  });
} catch (error) {
  console.error(error instanceof ConfigError ? error.message : "Configuration error");
  process.exit(1);
}

const library = createImportRecipesLibrary(
  databases.for("import-recipes"),
  createAuditLog(databases.for("audit")),
);
let code = 0;
try {
  const result = await library.load(readTemplateSources());
  for (const c of result.created)
    console.log(`created ${c.key} v${c.version} (${c.state}${c.withdrawn ? ", withdrawn" : ""})`);
  for (const r of result.replaced) console.log(`replaced ${r.key} v${r.version}`);
  console.log(
    `library: ${result.created.length} created, ${result.replaced.length} replaced, ${result.unchanged} unchanged`,
  );
} catch (error) {
  if (error instanceof LibraryLoadError) {
    for (const p of error.problems) console.error(describeProblem(p));
    console.error("Library not loaded: nothing was changed.");
  } else console.error("Library load failed");
  code = 1;
} finally {
  await databases.end();
}
process.exit(code);
