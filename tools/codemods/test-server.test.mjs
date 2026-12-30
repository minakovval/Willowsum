// The codemod of issue #2782: a hand-built server of an API test becomes the shared builder, nothing else changes.
import test from "node:test";
import assert from "node:assert/strict";
import { isImportTest, transform } from "./test-server.mjs";

const HEAD = `import { randomUUID } from "node:crypto";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createCategoriesServices } from "../src/modules/categories/index.ts";
import { createSavedViewsServices } from "../src/modules/saved-views/index.ts";
import { fakeFlags, testAuthenticate } from "./http.ts";
`;

const suite = (services, wiring = "", before = "") => `${HEAD}
let audit: AuditLog;
afterEach(() => checkAudit(audit));
beforeAll(async () => {
  audit = createAuditLog(db.databases.for("audit"));
${before}  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        ${services}
        ${wiring}
        allowedOrigins: new Set(["http://localhost:5173"]),
      }),
  });
});
`;

const categories = (clock = "{ now: () => NOW }", extra = "") =>
  `categories: createCategoriesServices({ audit, clock: ${clock}, newId: randomUUID, usage: []${extra} }),`;

test("the builder's defaults are dropped, the unused imports go", () => {
  const r = transform(suite(categories()));
  assert.equal(r.status, "converted");
  assert.match(r.output, /testParts\(db, \{ now: \(\) => NOW, audit \}\)\.categories\(\)/);
  assert.match(r.output, /testServer\(db, \{/);
  assert.match(r.output, /import \{ testParts, testServer \} from "\.\/test-server\.ts";/);
  assert.doesNotMatch(r.output, /mountApi|buildServer\(|createCategoriesServices|randomUUID|testAuthenticate/);
});

test("anything that is not the default stays", () => {
  const r = transform(
    suite(
      categories("{ now: () => NOW }", ", locale: 'uk'").replace("usage: []", "usage: [mine]"),
      "rateLimits: \"off\", // many requests\n        readiness: undefined,",
    ),
  );
  assert.equal(r.status, "converted");
  assert.match(r.output, /usage: \[mine\]/);
  assert.match(r.output, /locale: 'uk'/);
  assert.match(r.output, /rateLimits: "off"/);
  assert.match(r.output, /\/\/ many requests/);
});

test("a second clock stays beside the clock of the parts", () => {
  const r = transform(
    suite(
      `${categories()}
        savedViews: createSavedViewsServices({ audit, newId: () => "1" }),
        goals: createCategoriesServices({ audit, clock: { now: () => LATER }, newId: randomUUID, usage: [] }),
        more: createCategoriesServices({ audit, clock: { now: () => NOW }, newId: randomUUID, usage: [] }),`,
    ),
  );
  assert.equal(r.status, "converted");
  assert.match(r.output, /clock: \{ now: \(\) => LATER \}/);
  assert.match(r.output, /savedViews\(\{ newId: \(\) => "1" \}\)/);
});

test("a changing clock is passed as the test's own object", () => {
  const r = transform(suite(categories("clock"), "", "  const clock = { now: () => now };\n"));
  assert.match(r.output, /testParts\(db, \{ clock, audit \}\)/);
  assert.match(r.output, /const clock = \{ now: \(\) => now \};/);
});

test("a spied part is the one the services work with", () => {
  const r = transform(suite(categories(), "", '  vi.spyOn(audit, "record");\n'));
  assert.match(r.output, /testParts\(db, \{ now: \(\) => NOW, audit \}\)/);
  assert.match(r.output, /spyOn\(audit, "record"\)/);
});

test("without authenticate and allowedOrigins the server keeps the API's own", () => {
  const source = suite(categories())
    .replace("authenticate: testAuthenticate,", "")
    .replace('allowedOrigins: new Set(["http://localhost:5173"]),', "");
  const r = transform(source);
  assert.match(r.output, /authenticate: undefined/);
  assert.match(r.output, /allowedOrigins: undefined/);
});

test("an object the test reads elsewhere is not replaced by a default", () => {
  const source = suite(
    "identity: createIdentityServices({ captcha, audit }),",
    "",
    "  captcha = syntheticCaptchaVerifier();\n",
  ).replace("let audit: AuditLog;", "let audit: AuditLog;\nlet captcha;\nconst checked = () => captcha.checked;");
  assert.match(transform(source).output, /identity\(\{ captcha,? \}\)/);
});

test("a form the codemod does not know leaves the whole file", () => {
  const source = `${HEAD}const app = buildServer({ readiness, api: (a) => mountApi(a, wiring()) });\n`;
  const r = transform(source);
  assert.equal(r.status, "left");
  assert.equal(r.output, source);
});

test("a file without the server is not touched; import tests are step 2", () => {
  assert.equal(transform("const a = 1;\n").status, "nothing");
  assert.ok(isImportTest("apps/api/test/imp01-file.it.test.ts", ""));
  assert.ok(isImportTest("apps/api/test/x.it.test.ts", "createImportSessionsServices({})"));
  assert.ok(!isImportTest("apps/api/test/x.it.test.ts", "createCategoriesServices({})"));
});
