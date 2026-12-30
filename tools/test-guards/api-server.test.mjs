import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { guardedNames, handBuilt, run } from "./api-server.mjs";

const BUILDER = 'import { createAccountsServices } from "../src/modules/accounts/index.ts";';
const API = 'import type { AccountsServices } from "./modules/accounts/index.ts";';
const HAND = "const accounts = createAccountsServices({});\nmountApi(app, { accounts });\n";

function repo(t, files) {
  const root = mkdtempSync(join(tmpdir(), "api-guard-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  put("apps/api/test/test-server.ts", BUILDER);
  put("apps/api/src/api.ts", API);
  for (const [file, text] of Object.entries(files)) put(file, text);
  return { root, put };
}

test("counts calls only, not imports, types or comments", () => {
  const names = guardedNames(BUILDER);
  const quiet = [
    'import { mountApi } from "../src/api.ts";',
    'import type { createAccountsServices } from "x";',
    "// mountApi(app) and createAccountsServices({})",
    'type A = typeof createAccountsServices; const s = "mountApi()"; parts.accounts();',
  ].join("\n");
  assert.equal(handBuilt(quiet, names), 0);
  assert.equal(handBuilt(HAND, names), 2);
  assert.equal(handBuilt('import { mountApi as m } from "a"; m(app);', names), 1);
});

test("a new hand-built file is red, in test/ helpers and in src tests; a builder file is green", (t) => {
  const { root, put } = repo(t, { "apps/api/test/a.test.ts": "testServer(db, {});\n" });
  assert.equal(run(root, ["--init"]).ok, true);
  assert.equal(run(root).ok, true);
  put("apps/api/test/helper.ts", HAND);
  put("apps/api/src/modules/m/b.test.ts", HAND);
  const { ok, lines } = run(root);
  assert.equal(ok, false);
  assert.equal(lines.length, 2);
  assert.match(lines.join("\n"), /helper\.ts: 2 .*test-server\.ts/);
  assert.equal(run(root, ["--update"]).ok, false);
});

test("a shrunk baseline must be updated, and it never grows against the base branch", (t) => {
  const { root, put } = repo(t, { "apps/api/test/a.test.ts": HAND });
  const baseline = join(root, "apps/api/test/hand-built-servers.json");
  run(root, ["--init"]);
  put("base.json", readFileSync(baseline, "utf8"));
  put("apps/api/test/a.test.ts", "mountApi(app, {});\n");
  assert.equal(run(root).ok, false);
  assert.equal(run(root, ["--update"]).ok, true);
  assert.equal(run(root, ["--against", join(root, "base.json")]).ok, true);
  put("apps/api/test/a.test.ts", HAND);
  put("apps/api/test/hand-built-servers.json", JSON.stringify({ files: { "apps/api/test/a.test.ts": 3 } }));
  assert.match(run(root, ["--against", join(root, "base.json")]).lines.join("\n"), /grew against the base/);
  put("base.json", '{"files":null}');
  put("apps/api/test/hand-built-servers.json", JSON.stringify({ files: { "apps/api/test/a.test.ts": 2 } }));
  assert.equal(run(root, ["--against", join(root, "base.json")]).ok, true);
});

test("a baseline count that is not a number does not switch the guard off", (t) => {
  const { root, put } = repo(t, { "apps/api/test/a.test.ts": HAND });
  const baseline = join(root, "apps/api/test/hand-built-servers.json");
  run(root, ["--init"]);
  put("base.json", readFileSync(baseline, "utf8"));
  put("apps/api/test/hand-built-servers.json", JSON.stringify({ files: { "apps/api/test/a.test.ts": "x" } }));
  assert.match(run(root).lines.join("\n"), /NEW apps\/api\/test\/a\.test\.ts/);
  assert.match(run(root, ["--against", join(root, "base.json")]).lines.join("\n"), /grew against the base/);
});

test("every service of api.ts is guarded, and one the builder lacks is red", (t) => {
  const { root, put } = repo(t, {});
  run(root, ["--init"]);
  put("apps/api/src/api.ts", `${API}\nimport { x, type ReportsServices } from "./modules/reports/index.ts";`);
  const { ok, lines } = run(root);
  assert.equal(ok, false);
  assert.match(lines.join("\n"), /MISSING createReportsServices: .*add it to apps\/api\/test\/test-server\.ts/);
  put("apps/api/test/test-server.ts", `${BUILDER}\nfunction createReportsServices() {}`);
  put("apps/api/test/a.test.ts", "createReportsServices(); bulkActionsServicesFor();\n");
  assert.match(run(root).lines.join("\n"), /a\.test\.ts: 2 /);
});
