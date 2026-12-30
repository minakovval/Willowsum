// CMP-61@PoC AC11 (owner, 2026-12-30): the rule «one or two actions visible, «…» from three» lives in one component.
// A «…» button built anywhere else would escape it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ALLOWED = new Map([
  ["packages/ui/src/shell/MoreActions.tsx", "the rule itself"],
  ["apps/web/src/routing/routes.ts", "the icon of the «Ще» section of the navigation"],
  ["apps/web/src/pages/ButtonDemo.tsx", "gallery sample of the icon button, opens no actions"],
]);
// `name="more"`, `icon="more"`, `name={"more"}`, `icon: "more"`.
const OWN_DOTS = /\b(?:name|icon)\s*(?:=\s*\{?|:)\s*["'`]more["'`]/;

const sources = (dir) =>
  readdirSync(join(ROOT, dir), { recursive: true })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => relative(ROOT, join(ROOT, dir, f)).replaceAll("\\", "/"));

const hasOwnDots = (file) => OWN_DOTS.test(readFileSync(join(ROOT, file), "utf8"));

test("CMP-61@PoC AC11: only MoreActions builds a «…» button", () => {
  const files = [...sources("apps/web/src"), ...sources("packages/ui/src")];
  assert.deepEqual(
    files.filter((f) => hasOwnDots(f) && !ALLOWED.has(f)),
    [],
    "pass the list to MoreActions or RowActions",
  );
});

test("CMP-61@PoC AC11: every exception is still needed, and the pattern sees each spelling", () => {
  for (const file of ALLOWED.keys()) assert.ok(hasOwnDots(file), `${file} needs no exception any more`);
  for (const code of ['<Icon name="more" />', "icon={'more'}", '{ icon: "more" }']) assert.match(code, OWN_DOTS);
  assert.doesNotMatch('icon="more-vertical"', OWN_DOTS);
});
