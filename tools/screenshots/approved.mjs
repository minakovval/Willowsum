import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { validateManifest } from "./diff-lib.mjs";
import { sha256 } from "./lib.mjs";

/**
 * S1 part 2: the storage of APPROVED snapshots for S3 (owner decision 2026-12-10: a separate branch of the repository, not CI run
 * artifacts, which expire). Branch `screenshots-approved` has no history in common with `main` and holds exactly one set:
 *
 *   manifest.json  APPROVED.json  README.md  pages/*.png  components/*.png
 *
 * Writing (`publish`) is a local step of a person or the lead agent; it never commits or pushes. Reading (`read`, `readApproved`)
 * is what S3 uses: it takes the manifest and images from any git ref, validates them as data and never runs anything from them.
 *
 *   node tools/screenshots/approved.mjs publish --from <artifact dir> --to <worktree of the branch> --commit <sha of main> [--pr <n>]
 *   node tools/screenshots/approved.mjs read [--repo <path>] [--ref origin/screenshots-approved] --out <dir>
 */

export const BRANCH = "screenshots-approved";
export const DEFAULT_REF = `origin/${BRANCH}`;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$/;
const SHA_RE = /^[0-9a-f]{40}$/;

export const BRANCH_README = `# screenshots-approved

Затверджені знімки застосунку для перевірки S3 (docs/plans/release-ui-base.md). Гілка без спільної історії з \`main\`, лише
один набір: \`manifest.json\`, \`APPROVED.json\` (коміт \`main\`, з якого знімки, і PR), \`pages/\`, \`components/\`. Не правити вручну:
оновлює \`node tools/screenshots/approved.mjs publish\`, правила — tools/screenshots/README.md, розділ «Затверджені знімки».
`;

const git = (cwd, args, opts = {}) => execFileSync("git", ["-C", cwd, ...args], { maxBuffer: 64 * 1024 * 1024, ...opts });

/** Read the approved set from a git ref. Null when the ref does not exist (nothing approved yet). Images are checked against the manifest. */
export function readApproved({ cwd = ".", ref = DEFAULT_REF } = {}) {
  if (!REF_RE.test(ref)) throw new Error(`bad ref ${JSON.stringify(ref)}`);
  try {
    git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { stdio: "pipe" });
  } catch {
    return null;
  }
  const show = (file) => git(cwd, ["show", `${ref}:${file}`], { stdio: ["ignore", "pipe", "pipe"] });
  const manifest = validateManifest(JSON.parse(show("manifest.json").toString("utf8")));
  const meta = JSON.parse(show("APPROVED.json").toString("utf8"));
  const images = new Map();
  for (const s of manifest.shots) {
    const bytes = show(s.file);
    if (sha256(bytes) !== s.sha256) throw new Error(`approved set: hash of ${s.id} differs from the manifest`);
    images.set(s.file, bytes);
  }
  return { manifest, sourceCommit: SHA_RE.test(meta.sourceCommit ?? "") ? meta.sourceCommit : null, pr: Number.isInteger(meta.pr) ? meta.pr : null, images };
}

/** Put a validated artifact folder into the worktree of the approved branch (replacing the old set). No git commands that write. */
export function publish({ from, to, commit, pr = null }) {
  if (!SHA_RE.test(commit ?? "")) throw new Error("--commit must be the full 40-character sha of the main commit the shots were made from");
  if (pr !== null && !Number.isInteger(pr)) throw new Error("--pr must be a number");
  const branch = git(to, ["symbolic-ref", "--short", "HEAD"]).toString().trim();
  if (branch !== BRANCH) throw new Error(`--to must be a worktree of branch ${BRANCH} (it is on ${branch})`);
  const manifest = validateManifest(JSON.parse(readFileSync(path.join(from, "manifest.json"), "utf8")));
  for (const s of manifest.shots) {
    const file = path.join(from, s.file);
    if (!existsSync(file) || sha256(readFileSync(file)) !== s.sha256) throw new Error(`image of ${s.id} is missing or differs from the manifest`);
  }
  for (const dir of ["pages", "components"]) rmSync(path.join(to, dir), { recursive: true, force: true });
  for (const s of manifest.shots) {
    mkdirSync(path.dirname(path.join(to, s.file)), { recursive: true });
    copyFileSync(path.join(from, s.file), path.join(to, s.file));
  }
  writeFileSync(path.join(to, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(path.join(to, "APPROVED.json"), `${JSON.stringify({ version: 1, sourceCommit: commit, pr }, null, 2)}\n`);
  writeFileSync(path.join(to, "README.md"), BRANCH_README);
  return { shots: manifest.shots.length };
}

/** Write what `readApproved` returned into a folder in the format of `capture.mjs` (manifest.json + images). */
export function writeApproved(set, out) {
  for (const [file, bytes] of set.images) {
    mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
    writeFileSync(path.join(out, file), bytes);
  }
  writeFileSync(path.join(out, "manifest.json"), `${JSON.stringify(set.manifest, null, 2)}\n`);
}

function args(argv) {
  const o = {};
  for (let i = 1; i < argv.length; i += 2) {
    if (!argv[i]?.startsWith("--") || argv[i + 1] === undefined) throw new Error(`bad argument ${argv[i]}`);
    o[argv[i].slice(2)] = argv[i + 1];
  }
  return o;
}

function cli(argv) {
  const o = args(argv);
  if (argv[0] === "publish") {
    if (!o.from || !o.to) throw new Error("publish needs --from and --to");
    const r = publish({ from: o.from, to: o.to, commit: o.commit, pr: o.pr === undefined ? null : Number(o.pr) });
    console.log(`${r.shots} знімків записано в ${o.to}. Далі вручну: git -C ${o.to} add -A && git -C ${o.to} commit -m "approved: <PR або партія>" && git -C ${o.to} push origin ${BRANCH}`);
    return 0;
  }
  if (argv[0] === "read") {
    if (!o.out) throw new Error("read needs --out");
    const set = readApproved({ cwd: o.repo ?? ".", ref: o.ref ?? DEFAULT_REF });
    if (!set) {
      console.log(`Затверджених знімків ще немає (немає ${o.ref ?? DEFAULT_REF}).`);
      return 3;
    }
    writeApproved(set, o.out);
    console.log(`${set.manifest.shots.length} затверджених знімків у ${o.out} (main ${set.sourceCommit ?? "?"}, PR ${set.pr ?? "—"}).`);
    return 0;
  }
  throw new Error("usage: approved.mjs publish|read (see tools/screenshots/README.md)");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = cli(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
  }
}
