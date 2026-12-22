import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CATEGORIES, RECURRING_PAYMENTS, TRANSACTIONS } from "../fixture-data.mjs";
import { ANSWERS, answerFor } from "../fixtures.mjs";
import { responseSchema, rootOf, validate } from "./json-schema.mjs";

/**
 * S1 follow-up (#1360 item 2): every fictional answer of the screenshot tool is parsed with the response schema it stands
 * for in the committed contract, so a contract change that the fixtures do not follow fails here, not in a blurred sheet.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const contract = JSON.parse(readFileSync(path.join(root, "packages/api-contract/openapi.json"), "utf8"));
const R = rootOf(contract);

/** A concrete address for a contract path: `{transactionId}` / `{paymentId}` → one of the fixtures, any other `{x}` → `2026-12`. */
const concrete = (p) => p.replace("{transactionId}", TRANSACTIONS[0].id).replace("{paymentId}", RECURRING_PAYMENTS.items[0].id).replace("{list}", "liabilities").replace(/\{[^}]+\}/g, "2026-12");

test("every answer that names a contract path is valid against that response schema", () => {
  const named = ANSWERS.filter((a) => a.contract !== null);
  assert.ok(named.length >= 20, "the pages with data have their answers");
  for (const a of named) {
    const answer = answerFor(a.method, concrete(a.contract));
    const schema = responseSchema(contract, a.method, a.contract, answer.status);
    const errors = validate(schema, answer.body, "$", R);
    assert.deepEqual(errors.slice(0, 5), [], `${a.method} ${a.contract}`);
  }
});

test("an answer without a contract path is a bodiless 204 or the empty-list fallback, nothing else", () => {
  const unnamed = ANSWERS.filter((a) => a.contract === null);
  assert.equal(unnamed.length, 2);
  assert.equal(unnamed[0].answer.status, 204);
  assert.equal(unnamed[1].path.source, "^\\/v1\\/");
});

test("every contract path of an answer is reached by its own address, not by an earlier answer", () => {
  for (const a of ANSWERS.filter((x) => x.contract !== null)) {
    const pathname = concrete(a.contract);
    const first = ANSWERS.find((x) => x.method === a.method && x.path.test(pathname));
    assert.equal(first, a, `${a.method} ${pathname}`);
  }
});

test("every transaction of the list has its own category answer, and the list is the one the answers describe", () => {
  for (const t of TRANSACTIONS) {
    const a = answerFor("GET", `/v1/transactions/${t.id}/category`);
    assert.equal(a.body.transactionId, t.id);
  }
  assert.equal(answerFor("GET", "/v1/transactions").body.count, TRANSACTIONS.length);
});

test("the validator catches a drifted fixture: a missing field, an unknown field, a wrong type, a bad enum", () => {
  const schema = responseSchema(contract, "GET", "/v1/session");
  assert.deepEqual(validate(schema, { name: "А", email: "a@example.test" }, "$", R), []);
  assert.match(validate(schema, { name: "А" }, "$", R)[0], /missing «email»/);
  assert.match(validate(schema, { name: "А", email: "a@example.test", id: 1 }, "$", R)[0], /unknown «id»/);
  assert.match(validate(schema, { name: 1, email: "a@example.test" }, "$", R)[0], /is integer, must be string/);
  const feat = responseSchema(contract, "GET", "/v1/me/permissions");
  assert.match(validate(feat, { role: "boss", scoped: false, permissions: [] }, "$", R)[0], /not one of/);
});

test("the data is invented: example.test addresses only, and the fixtures hold no clock and no random", () => {
  const all = JSON.stringify(ANSWERS.filter((a) => typeof a.answer !== "function").map((a) => a.answer));
  for (const email of all.match(/[\w.+-]+@[\w.-]+/g) ?? []) assert.match(email, /@example\.test$/);
  for (const f of ["fixtures.mjs", "fixture-data.mjs"]) {
    assert.doesNotMatch(readFileSync(path.join(root, "tools/screenshots", f), "utf8"), /Date\.now|new Date\(|Math\.random|randomUUID/, f);
  }
});

test("every category icon of the fixtures is a name the app draws (an unknown one would be shot as «shapes»)", () => {
  const src = readFileSync(path.join(root, "packages/ui/src/icons/CategoryIcon.tsx"), "utf8");
  const names = [.../CATEGORY_ICON_NAMES = \[([^\]]+)\]/.exec(src)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(names.length >= 50, `${names.length} names`);
  for (const c of CATEGORIES.groups.flatMap((g) => g.categories)) assert.ok(names.includes(c.icon), `${c.name}: «${c.icon}»`);
});
