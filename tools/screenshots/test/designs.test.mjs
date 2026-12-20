import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BRANCH, publish, readApproved } from "../approved.mjs";
import { allowedArtifactPath, commentBody, compareManifests, validateManifest } from "../diff-lib.mjs";
import { DEFAULT_DESIGN, DESIGNS, designId, designUrl, fileOf, manifestOf, parseDesigns, sha256, sheetHtml } from "../lib.mjs";

/** Release ds, row B2 part 3: screenshots of both design versions, the approved set and before/after with them. */
const root = path.resolve(import.meta.dirname, "../../..");
const tmp = () => mkdtempSync(path.join(tmpdir(), "ws-designs-"));

/** A manifest of pages `{id: bytes}` per design version; no `design` key at all when `legacy` (artifacts before part 3). */
function build(byDesign, { legacy = false, dir } = {}) {
  const shots = Object.entries(byDesign).flatMap(([design, pages]) =>
    Object.entries(pages).map(([id, bytes]) => {
      const file = fileOf("page", id, design);
      if (dir) {
        mkdirSync(path.join(dir, "pages"), { recursive: true });
        writeFileSync(path.join(dir, file), bytes);
      }
      const s = { kind: "page", id: designId(id, design), path: `/${id}`, file, width: 1280, height: 800, sha256: sha256(Buffer.from(bytes)) };
      return legacy ? s : { ...s, design };
    }),
  );
  const m = manifestOf(shots, { browser: "chromium 1", designs: Object.keys(byDesign) });
  if (dir) writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(m));
  return m;
}

test("ds B2 part 3: the versions and the default are those of the token source, and theme-init.js knows each of them", async () => {
  const ui = await import(path.join(root, "packages/ui/src/tokens/design.ts"));
  assert.deepEqual(DESIGNS, [...ui.DESIGNS]);
  assert.equal(DEFAULT_DESIGN, ui.DEFAULT_DESIGN);
  const init = readFileSync(path.join(root, "apps/web/public/theme-init.js"), "utf8");
  for (const d of DESIGNS) assert.ok(init.includes(`d === "${d}"`), `theme-init.js does not accept ?design=${d}`);
});

test("ds B2 part 3: --design takes a list of known versions; none means all, an unknown or repeated one is an error", () => {
  assert.deepEqual(parseDesigns(""), ["v1", "v2"]);
  assert.deepEqual(parseDesigns(undefined), ["v1", "v2"]);
  assert.deepEqual(parseDesigns("v2,v1"), ["v1", "v2"], "in the order of DESIGNS");
  assert.deepEqual(parseDesigns("v2"), ["v2"]);
  assert.throws(() => parseDesigns("v3"), /unknown design version «v3»/);
  assert.throws(() => parseDesigns("v1,v1"), /listed twice/);
});

test("ds B2 part 3: the default version keeps the plain id and file; another one gets a suffix the artifact format allows", () => {
  assert.equal(designId("budget", "v1"), "budget");
  assert.equal(fileOf("page", "budget", "v1"), "pages/budget.png");
  assert.equal(fileOf("page", "budget"), "pages/budget.png");
  assert.equal(designId("g-button", "v2"), "g-button.v2");
  assert.equal(fileOf("component", "g-button", "v2"), "components/g-button.v2.png");
  assert.ok(allowedArtifactPath("pages/budget.v2.png") && allowedArtifactPath("components/g-button.v2.png"));
  assert.equal(designUrl("/#/planning/budget", "v2"), "/?design=v2#/planning/budget");
  assert.equal(designUrl("/#/gallery/tokens", "v1"), "/?design=v1#/gallery/tokens");
});

test("ds B2 part 3: a manifest of two versions validates and keeps each shot's version; a bad version is refused", () => {
  const m = validateManifest(build({ v1: { a: "1" }, v2: { a: "1" } }));
  assert.deepEqual(m.shots.map((s) => [s.id, s.design]), [["a", "v1"], ["a.v2", "v2"]]);
  const legacy = validateManifest(build({ v1: { a: "1" } }, { legacy: true }));
  assert.equal(legacy.shots[0].design, undefined, "an artifact made before part 3 still validates");
  for (const design of ["2", "v", "v100", "../v2", 2]) {
    const bad = build({ v1: { a: "1" } });
    bad.shots[0].design = design;
    assert.throws(() => validateManifest(bad), /bad design/, String(design));
  }
});

test("ds B2 part 3: before/after against a v1-only main lists the v2 shots as new and leaves v1 unchanged", () => {
  const base = validateManifest(build({ v1: { a: "1", b: "2" } }, { legacy: true }));
  const head = validateManifest(build({ v1: { a: "1", b: "2" }, v2: { a: "1", b: "2" } }));
  const d = compareManifests(base, head);
  assert.deepEqual(d.added.map((x) => x.after.id), ["a.v2", "b.v2"]);
  assert.deepEqual([d.changed.length, d.removed.length, d.unchanged], [0, 0, 2]);
});

test("ds B2 part 3: a change in one version only is reported for that version, and the comment names it", () => {
  const base = validateManifest(build({ v1: { a: "1", b: "2" }, v2: { a: "1", b: "2" } }));
  const head = validateManifest(build({ v1: { a: "1", b: "2" }, v2: { a: "1", b: "X" } }));
  const d = compareManifests(base, head);
  assert.deepEqual(d.changed.map((x) => x.after.id), ["b.v2"]);
  assert.equal(d.unchanged, 3);
  const body = commentBody({ diff: d, headSha: "a".repeat(40), baseSha: "b".repeat(40), repoUrl: "https://github.com/o/r" });
  assert.match(body, /змінені \(1\): `b\.v2`/);
});

test("ds B2 part 3: the sheet groups the shots by version; a sheet of one version keeps the old headings", () => {
  const two = sheetHtml(build({ v1: { a: "1" }, v2: { a: "1" } }));
  assert.match(two, /<h2>Сторінки · v1 \(1\)<\/h2>[\s\S]*src="pages\/a\.png"[\s\S]*<h2>Сторінки · v2 \(1\)<\/h2>[\s\S]*src="pages\/a\.v2\.png"/);
  const one = sheetHtml(build({ v1: { a: "1" } }));
  assert.match(one, /<h2>Сторінки \(1\)<\/h2>/);
  assert.doesNotMatch(one, /· v1/);
});

test("ds B2 part 3: the approved set holds both versions — publish and read keep every shot, file and version", () => {
  const r = tmp();
  const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.test", ...a], { stdio: "pipe" });
  git(r, "init", "-q", "-b", "main");
  git(r, "commit", "-q", "--allow-empty", "-m", "init");
  const wt = path.join(tmp(), "wt");
  git(r, "worktree", "add", "-q", "--orphan", "-b", BRANCH, wt);
  const from = tmp();
  build({ v1: { a: "1" }, v2: { a: "2" } }, { dir: from });
  assert.equal(publish({ from, to: wt, commit: "c".repeat(40), pr: 7 }).shots, 2);
  git(wt, "add", "-A");
  git(wt, "commit", "-q", "-m", "approved: PR #7");
  const set = readApproved({ cwd: r, ref: BRANCH });
  assert.deepEqual(set.manifest.shots.map((s) => [s.id, s.file, s.design]), [["a", "pages/a.png", "v1"], ["a.v2", "pages/a.v2.png", "v2"]]);
  assert.equal(set.images.get("pages/a.v2.png").toString(), "2");
});
