#!/usr/bin/env node
// Requirements checker for docs/requirements. Zero dependencies, Node 22.
//
//   node tools/req-check/index.mjs                       check, print findings, exit 1 on new errors
//   node tools/req-check/index.mjs --report <file.md>    also write a Markdown report
//   node tools/req-check/index.mjs --update-baseline     accept all current errors into baseline.json
//   node tools/req-check/index.mjs --traceability        also write docs/traceability/ (matrix, releases, coverage)
//   node tools/req-check/index.mjs --release-map        the migration map slice → plan release key: counts, open slices, errors
//   node tools/req-check/index.mjs --impact <target>     list what depends on a requirement, slice, screen, board,
//                                                        П-rule, use case or module (transitively), then exit
//   node tools/req-check/index.mjs --views               write the release views generated from the requirement sources
//   node tools/req-check/index.mjs --convert <ID|all>    turn a card and its slice files into a source (only when the
//                                                        round trip is exact), write the views, report exceptions
//   node tools/req-check/index.mjs --move <ID> --items FR4,AC5 --to "PoC v2" [--from PoC]
//                                                        move items to another release (changes their tags), write the
//                                                        views, report dependents
//   node tools/req-check/index.mjs --coverage            per-item and per-release coverage by tests named by item
//                                                        and a «не тестується: N» line per release
//   node tools/req-check/index.mjs --coverage-json <file> [--sha <commit>]
//                                                        per-release FR/AC/EC covered and total as JSON for the progress
//                                                        dashboard (tools/progress-dashboard), with the time and commit
//   node tools/req-check/index.mjs --releases            the release keys of docs/plans/releases.md in plan order
//                                                        (`1 poc`, `2 accounts`…); a malformed release table is an
//                                                        error, which the plain check run reports too
//   node tools/req-check/index.mjs --release-ready <key|all>  the checklist «Перед стартом» of docs/plans/release-<key>.md
//                                                        (plan-release §4a): each row and the contradictions with the
//                                                        views and the register; exit 1 on a contradiction, a malformed
//                                                        table or (one key) a row not passed. `all`: every card with the
//                                                        section, exit 1 only on contradictions and malformed tables (CI)
//   node tools/req-check/index.mjs --show <ID@release>   one slice: its view, dependencies, the decisions that cite
//                                                        it and its coverage line (instead of reading whole folders)
//   node tools/req-check/index.mjs --check-decisions [base]  fail (exit 1) when a decision-log file added or changed since
//                                                  <base> (default origin/main) names a requirement with «Рішення власника»
//                                                  that the PR neither changes nor links a follow-up (#N) / «без змін вимоги»
//   node tools/req-check/index.mjs --update-token-baseline  rewrite tools/req-check/token-baseline.txt («file|value») from the
//                                                        hex and px values now outside token tables (check 8); use it only
//                                                        after removing values: --check-token-baseline fails on any new pair
//   node tools/req-check/index.mjs --check-token-baseline [base]  fail (exit 1) when token-baseline.txt has a «file|value»
//                                                        line that the file on <base> (default origin/main) does not have
//   node tools/req-check/index.mjs --check-test-value-baseline [base]  fail (exit 1) when a test of packages/ui or apps/web
//                                                        asserts more hex/px literals than test-value-baseline.txt allows
//                                                        («file|count»), or the list allows more than on <base> (row B1)
//   node tools/req-check/index.mjs --update-test-value-baseline  rewrite that list from the tests (after removing values)
//   node tools/req-check/index.mjs --check-mentions      fail (exit 1) on a test that names an item its requirement
//                                                        does not have; prints file:line for each (CI, PRC-02)
//                                                        or an item marked «не тестується» (docs/requirements/README.md)
//   node tools/req-check/index.mjs --check-fingerprints  fail (exit 1) when an item's text changed since its fingerprint
//                                                        (<ID>.fingerprints.json next to the source) was written; names
//                                                        the item and its tests. --require-fingerprints: an item a test
//                                                        names without a fingerprint fails too
//   node tools/req-check/index.mjs --update-fingerprints <ID> [items…]
//                                                        after re-checking the tests and code against the text, rewrite
//                                                        the fingerprints (items: "PoC/FR 3" or "FR 3"; none = every
//                                                        item a test names plus every item that already has one)
//
//   node tools/req-check/index.mjs --changed-since <tag> [--release <key>] [--changed-json file]
//                                                        ПРЛ-18: FR/AC/EC items (of the release) changed after the git tag, then «N змінених з M»
// Options: --root <dir> (repository root, default cwd), --requirements <dir> (default docs/requirements),
// --baseline <file> (default tools/req-check/baseline.json), --no-baseline, --quiet,
// --token-baseline <file> (default <root>/tools/req-check/token-baseline.txt; a root without it has an empty list),
// --traceability-dir <dir> (default docs/traceability).
//
// The tree after the release migration (migrate-releases.mjs; relkeys-2): every mode above reads it as well as the
// unmigrated tree. Slice files, references, «Реліз:» values and «— key» tails, tags, test mentions (`BUD-16@accounts
// AC1`) and fingerprint keys may carry the release keys of docs/plans/releases.md. The key `poc` is the release «PoC»
// (`--show BUD-16@poc`, `--impact BUD-16@poc`); a requirement whose «Реліз:» starts with a key gets its messages and
// fingerprint keys in key form (`BUD-16@poc`, `poc/FR 1`). Coverage and --coverage-json list every release in use
// (old values, then keys); --traceability writes release-<key>.md files for a migrated tree, and coverage.md lists
// the screens whose «Реліз» in docs/ux/screen-map.md names none of those releases. --views removes a stale view
// named by a key as well as by an old value.
import { checkDecisions, parseDecisionArgs } from './lib/decision-audit.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCorpus, addMigrated, readMigratedFile } from './lib/corpus.mjs';
import { runChecks } from './lib/run.mjs';
import { readBaseline, applyBaseline, makeBaseline } from './lib/baseline.mjs';
import { renderReport } from './lib/report.mjs';
import { CHECKS } from './lib/findings.mjs';
import { testValuesMain } from './lib/test-values.mjs';
import { readTokenBaseline, parseTokenBaseline, renderTokenBaseline, collectValues, grownPairs } from './lib/checks/tokens.mjs';
import { execFileSync } from 'node:child_process';
import { loadRegistries } from './lib/registries.mjs';
import { renderTraceability } from './lib/traceability.mjs';
import { computeImpact, renderImpact } from './lib/impact.mjs';
import { convertRequirement, viewFileName } from './lib/source.mjs';
import { moveItems } from './lib/move.mjs';
import { findMentions, computeCoverage, renderCoverage, danglingMentions, untestableMentions, coverageSummary } from './lib/coverage.mjs';
import { SLICE_FILE_KEYS_RE } from './lib/config.mjs';
import { resolveSlice, decisionMentions, renderShow } from './lib/show.mjs';
import { releaseErrors, formatError } from './lib/release-check.mjs';
import { laterErrors } from './lib/release-check-later.mjs';
import { releaseBoardErrors } from './lib/release-check-boards.mjs';
import { releaseRuleErrors } from './lib/release-check-rules.mjs';
import { buildModel } from './lib/model.mjs';
import { changedSince, renderChanged } from './lib/changed-since.mjs';
import { RELEASE_PLAN_PATH, readReleasePlan } from './lib/release-plan.mjs';
import { loadReleaseMap, validateReleaseMap, keyOfSlice, describeKey, renderReleaseMap, planKeysOf } from './lib/release-map.mjs';
import { hasStartSection, parseStartTable, releasePassed, startProblems } from './lib/release-start.mjs';
import { FINGERPRINT_FILE_RE, fingerprintFileName, fingerprintable, checkFingerprints, updateFingerprints, parseFingerprints, renderFingerprints } from './lib/fingerprints.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Names of the files --traceability generates; only these are ever removed from the output folder. */
export const GENERATED_RE = /^(README|matrix|coverage|release-[a-z0-9-]+)\.md$/;

const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Resolve and create the --traceability output folder. It must lie inside the repository root (not the
 * root itself), outside the requirements folder, and must not be a symbolic link (also after resolving
 * links in its parents).
 */
export function traceabilityDir(root, reqDir, outDir) {
  const rootAbs = path.resolve(root);
  const reqAbs = path.resolve(root, reqDir);
  const abs = path.resolve(root, outDir);
  const check = (r, d, req) => {
    if (d === r || !inside(r, d)) throw new Error(`--traceability-dir must be a folder inside the repository root: ${outDir}`);
    if (inside(req, d)) throw new Error(`--traceability-dir must not be inside the requirements folder: ${outDir}`);
  };
  check(rootAbs, abs, reqAbs);
  if (fs.existsSync(abs) || isLink(abs)) {
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) throw new Error(`--traceability-dir is a symbolic link; refusing to write: ${outDir}`);
    if (!st.isDirectory()) throw new Error(`--traceability-dir is not a folder: ${outDir}`);
  }
  fs.mkdirSync(abs, { recursive: true });
  const real = (p) => (fs.existsSync(p) ? fs.realpathSync(p) : p);
  check(real(rootAbs), real(abs), real(reqAbs));
  return abs;
}

function isLink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

export function parseArgs(argv) {
  const opts = { root: process.cwd(), requirements: 'docs/requirements', baseline: path.join(here, 'baseline.json'), facts: path.join(here, 'facts.json'), report: null, impact: null, views: false, convert: null, move: null, items: null, to: null, from: null, coverage: false, coverageJson: null, sha: null, checkMentions: false, checkFingerprints: false, requireFingerprints: false, updateFingerprints: null, fingerprintItems: [], show: null, traceability: false, traceabilityDir: 'docs/traceability', updateBaseline: false, useBaseline: true, quiet: false, migratedBase: null, tokenBaseline: null, updateTokenBaseline: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--root') opts.root = next();
    else if (a === '--requirements') opts.requirements = next();
    else if (a === '--baseline') opts.baseline = next();
    else if (a === '--facts') opts.facts = next();
    else if (a === '--report') opts.report = next();
    else if (a === '--traceability') opts.traceability = true;
    else if (a === '--impact') opts.impact = next();
    else if (a === '--traceability-dir') opts.traceabilityDir = next();
    else if (a === '--views') opts.views = true;
    else if (a === '--convert') opts.convert = next();
    else if (a === '--move') opts.move = next();
    else if (a === '--items') opts.items = next();
    else if (a === '--to') opts.to = next();
    else if (a === '--from') opts.from = next();
    else if (a === '--coverage') opts.coverage = true;
    else if (a === '--coverage-json') opts.coverageJson = next();
    else if (a === '--sha') opts.sha = next();
    else if (a === '--check-mentions') opts.checkMentions = true;
    else if (a === '--check-fingerprints') opts.checkFingerprints = true;
    else if (a === '--require-fingerprints') opts.requireFingerprints = true;
    else if (a === '--update-fingerprints') {
      opts.updateFingerprints = next();
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) opts.fingerprintItems.push(argv[++i]);
    }
    else if (a === '--show') opts.show = next();
    else if (a === '--update-baseline') opts.updateBaseline = true;
    else if (a === '--token-baseline') opts.tokenBaseline = next();
    else if (a === '--update-token-baseline') opts.updateTokenBaseline = true;
    else if (a === '--no-baseline') opts.useBaseline = false;
    else if (a === '--quiet') opts.quiet = true;
    else if (a === '--migrated-base') opts.migratedBase = next();
    else if (a === '--releases') opts.releases = true;
    else if (a === '--release-map') opts.releaseMap = true;
    else if (a === '--release-ready') opts.releaseReady = next();
    else if (a === '--release') opts.release = next();
    else if (a === '--changed-since') opts.changedSince = next();
    else if (a === '--key') opts.key = next();
    else if (a === '--changed-json') opts.changedJson = next();
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (opts.move && (!opts.items || !opts.to)) throw new Error('--move needs --items and --to');
  return opts;
}

const reqPath = (root, rel) => path.resolve(root, rel);
const write = (root, rel, text) => {
  const p = reqPath(root, rel);
  if (fs.existsSync(p) && !fs.lstatSync(p).isFile()) throw new Error(`${rel} is not a regular file; refusing to overwrite it`);
  fs.writeFileSync(p, text);
};

/** Write the views of the given sources (all when ids is null); remove view files a source no longer lists. */
export function writeViews(root, corpus, ids = null) {
  let written = 0;
  let removed = 0;
  for (const s of corpus.sources) {
    if (ids && !ids.includes(s.id)) continue;
    const dir = path.dirname(reqPath(root, s.rel));
    for (const v of s.views.values()) {
      const p = reqPath(root, v.rel);
      if (fs.existsSync(p) && fs.readFileSync(p, 'utf8') === v.text) continue;
      write(root, v.rel, v.text);
      written++;
    }
    const keep = new Set([...s.views.keys()].map((r) => viewFileName(s.id, r)));
    for (const name of fs.readdirSync(dir)) {
      const m = SLICE_FILE_KEYS_RE.exec(name);
      if (!m || m[1] !== s.id || keep.has(name) || !fs.lstatSync(path.join(dir, name)).isFile()) continue;
      fs.rmSync(path.join(dir, name));
      removed++;
    }
  }
  return { written, removed };
}

/** Convert cards with slice files to sources; only exact round trips are written. */
export function convertAll(root, reqDir, which) {
  const corpus = loadCorpus(root, reqDir);
  const model = buildModel(corpus);
  const done = [];
  const exceptions = [];
  const read = (rel) => fs.readFileSync(reqPath(root, rel), 'utf8');
  for (const f of model.features.values()) {
    if (which !== 'all' && f.id !== which) continue;
    if (!f.card || f.doc.source) continue;
    const slices = f.slices.map((s) => ({ release: s.release, text: read(s.doc.rel) }));
    if (!slices.length) {
      exceptions.push({ id: f.id, reason: 'a card without slice files' });
      continue;
    }
    const r = convertRequirement(f.id, read(f.doc.rel), slices);
    if (!r.ok) {
      exceptions.push({ id: f.id, reason: r.reason });
      continue;
    }
    write(root, f.doc.rel, r.source);
    for (const s of f.slices) write(root, s.doc.rel, r.views.get(s.release));
    done.push(f.id);
  }
  if (which !== 'all' && !done.length && !exceptions.length) throw new Error(`--convert: ${which} is not a card with slice files (or is already a source)`);
  return { done, exceptions };
}

/** Test files of the repository (apps, packages, tools), as {rel, text}. */
export function loadTestFiles(root) {
  const out = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isSymbolicLink() || e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(e.name)) out.push({ rel: path.relative(root, p).split(path.sep).join('/'), text: fs.readFileSync(p, 'utf8') });
    }
  };
  for (const top of ['apps', 'packages', 'tools']) walk(path.resolve(root, top));
  return out;
}

// GitHub workflow-command escaping: data encodes % CR LF; properties also encode : and ,
const escData = (v) => String(v).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escProp = (v) => escData(v).replace(/:/g, '%3A').replace(/,/g, '%2C');

/** Print one finding as `LEVEL file:line [rule] message`, plus a GitHub annotation when run in Actions. */
function printFinding(log, f, level) {
  const file = String(f.file).replace(/[\r\n]/g, ' ');
  log(`${level.toUpperCase()} ${file}:${f.line} [${f.rule}] ${String(f.message).replace(/[\r\n]+/g, ' ')}`);
  if (process.env.GITHUB_ACTIONS === 'true') log(`::${level} file=${escProp(f.file)},line=${Math.max(1, f.line)},title=${escProp(`req-check ${f.rule}`)}::${escData(f.message)}`);
}

/** Every `<ID>.fingerprints.json` in the module folders of the requirements dir, as {rel, id, text}. */
export function loadFingerprintFiles(root, reqDir) {
  const out = [];
  const abs = path.resolve(root, reqDir);
  if (!fs.existsSync(abs)) return out;
  for (const dir of fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    for (const name of fs.readdirSync(path.join(abs, dir.name)).sort()) {
      const m = FINGERPRINT_FILE_RE.exec(name);
      const p = path.join(abs, dir.name, name);
      if (!m || !fs.lstatSync(p).isFile()) continue;
      out.push({ rel: path.relative(root, p).split(path.sep).join('/'), id: m[1], text: fs.readFileSync(p, 'utf8') });
    }
  }
  return out;
}

/** Markdown files of the decision log (`docs/decisions/`, the archive and `log/`), as {rel, text}, newest last. */
export function loadDecisionFiles(root) {
  const out = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isSymbolicLink() || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.md')) out.push({ rel: path.relative(root, p).split(path.sep).join('/'), text: fs.readFileSync(p, 'utf8') });
    }
  };
  walk(path.resolve(root, 'docs/decisions'));
  return out;
}

/** The block config of the progress page; null when the file is missing (the page then shows one block). */
function loadBlocks() {
  const p = path.join(here, '../progress-dashboard/blocks.json');
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
}

/** Files under docs/requirements/ named `<ID>.<key>.md` (the release's views), as {rel, text}. */
function releaseViews(root, key) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && !e.isSymbolicLink()) walk(p);
      else if (e.isFile() && (key === null ? /^[A-Z][A-Z0-9]*-\d{2}[a-z]?\.[a-z0-9-]+\.md$/.test(e.name) : e.name.endsWith(`.${key}.md`) && /^[A-Z][A-Z0-9]*-\d{2}[a-z]?\./.test(e.name))) out.push({ rel: path.relative(root, p).split(path.sep).join('/'), text: fs.readFileSync(p, 'utf8') });
    }
  };
  walk(path.resolve(root, 'docs/requirements'));
  return out;
}

/** Source files named by the header line of the views, rel path → text (a missing file is skipped). */
function viewSources(root, views) {
  const out = new Map();
  const reqDir = path.resolve(root, 'docs/requirements');
  for (const v of views) {
    const m = /^>\s*Згенеровано з \[([^\]]+\.md)\]/u.exec(v.text.split('\n')[1] ?? '');
    if (!m) continue;
    const rel = v.rel.slice(0, v.rel.lastIndexOf('/') + 1) + m[1];
    const p = path.resolve(root, rel);
    // Only a file inside docs/requirements (after symlinks); a link outside it is ignored, so check 1 fails closed.
    if (out.has(rel) || !fs.existsSync(p) || !fs.lstatSync(p).isFile()) continue;
    const inside = path.relative(fs.realpathSync(reqDir), fs.realpathSync(p));
    if (inside.startsWith('..') || path.isAbsolute(inside)) continue;
    out.set(rel, fs.readFileSync(p, 'utf8'));
  }
  return out;
}

/** Errors of checks 1, 4, 5 and 17 for the requirements of one release (ПРЛ-5…ПРЛ-9). */
function releaseCheckErrors(root, key) {
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(key)) throw new Error(`--release: «${key}» is not a release key`);
  // A key that is neither in the release plan nor has a card is a typo: fail, never «0 помилок».
  const planned = fs.existsSync(path.resolve(root, RELEASE_PLAN_PATH)) && readReleasePlan(root).includes(key);
  if (!planned && !fs.existsSync(path.resolve(root, `docs/plans/release-${key}.md`))) throw new Error(`--release: «${key}» is not in ${RELEASE_PLAN_PATH} and has no docs/plans/release-${key}.md`);
  const views = releaseViews(root, key);
  const g = path.resolve(root, 'docs/requirements/00-general.md');
  if (!fs.existsSync(g)) throw new Error('--release: docs/requirements/00-general.md not found (glossary of check 5)');
  const sources = viewSources(root, views);
  return { views, errors: [...releaseErrors({ views, sources, general: fs.readFileSync(g, 'utf8') }), ...releaseRuleErrors({ views, sources }), ...laterErrors(root, key, views, sources)] };
}

/**
 * Number of errors of `--release <key>` for the tree at `root` (public entry for tools/pr-rules; new checks count at once).
 * A release with no `*.<key>.md` slice counts one error: `--release <key>` fails for it too, so row 3 cannot say «так».
 */
export const releaseErrorCount = (root, key) => {
  const { views, errors } = releaseCheckErrors(root, key);
  return errors.length + (views.length ? 0 : 1);
};

/** --release <key>: prints `file:line критерій N: …` per error; exit code 1 when there is one. */
export function releaseCheck(root, key, log) {
  const { views, errors } = releaseCheckErrors(root, key);
  for (const e of errors) log(formatError(e));
  log(`req-check: реліз ${key}: ${errors.length} помилок (зрізів: ${views.length}).`);
  if (!views.length) log(`ERROR немає жодного зрізу *.${key}.md: перевіряти нічого, тож перевірка не пройдена.`);
  return errors.length || !views.length ? 1 : 0;
}

/** --release-ready <key|all> (plan-release §4a). */
export function releaseReady(root, which, log, quiet = false) {
  const plans = path.resolve(root, 'docs/plans');
  const register = fs.existsSync(path.join(plans, 'owner-questions-later.md')) ? fs.readFileSync(path.join(plans, 'owner-questions-later.md'), 'utf8') : '';
  const keys = which === 'all' ? fs.readdirSync(plans).flatMap((n) => /^release-([a-z0-9-]+)\.md$/.exec(n)?.[1] ?? []).sort() : [which];
  let failed = false;
  for (const key of keys) {
    if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(key)) throw new Error(`--release-ready: «${key}» is not a release key`);
    const rel = `docs/plans/release-${key}.md`;
    const card = fs.existsSync(path.resolve(root, rel)) ? fs.readFileSync(path.resolve(root, rel), 'utf8') : null;
    if (which === 'all' && !hasStartSection(card)) continue;
    if (card === null) {
      log(`ERROR ${rel}: no release card`);
      failed = true;
      continue;
    }
    const { rows, errors } = parseStartTable(card);
    // ПРЛ-15: row 5 «так» is backed by check 27 (an approved board for every screen of the release).
    const boardProblems = !errors.length && rows.find((r) => r.n === 5)?.state === 'так' ? releaseBoardErrors(root, releaseViews(root, key), { rel, text: card }).map((e) => `${rel}: row 5 says «так», but ${formatError(e)}`) : [];
    const problems = [...boardProblems, ...errors.map((e) => `${rel}: ${e}`), ...(errors.length ? [] : startProblems({ rows, views: releaseViews(root, key), register, key, qualityErrors: rows.find((r) => r.n === 3)?.state === 'так' ? releaseErrorCount(root, key) : 0 }).map((p) => `${rel}: ${p}`))];
    const passed = !problems.length && releasePassed(rows);
    if (!quiet) for (const r of rows) log(`  ${key} ${r.n} ${r.item}: ${r.state === 'не стосується' ? `не стосується — ${r.reason}` : r.state}${r.evidence ? ` (${r.evidence})` : ''}`);
    for (const p of problems) log(`ERROR ${p}`);
    const notPassed = rows.filter((r) => r.state !== 'так' && r.state !== 'не стосується').map((r) => r.n);
    const why = [notPassed.length ? `rows ${notPassed.join(', ')} «ні»` : '', problems.length ? `${problems.length} problems` : ''].filter(Boolean).join('; ');
    log(`req-check: release ${key} ${passed ? 'passed «Перед стартом»' : `has not passed «Перед стартом» (${why})`}.`);
    if (problems.length || (which !== 'all' && !passed)) failed = true;
  }
  return failed ? 1 : 0;
}

export function main(argv = process.argv.slice(2), log = console.log) {
  if (argv.includes('--check-decisions')) {
    const root = argv.includes('--root') ? path.resolve(argv[argv.indexOf('--root') + 1]) : process.cwd();
    const bad = checkDecisions(root, parseDecisionArgs(argv).base);
    bad.forEach((m) => log(`error: ${m}`));
    log(`req-check: decision log of this PR — ${bad.length} owner decisions not carried into requirements.`);
    return bad.length ? 1 : 0;
  }
  if (argv.includes('--check-token-baseline')) return checkTokenBaselineGrowth(argv, log);
  if (argv.includes('--check-test-value-baseline') || argv.includes('--update-test-value-baseline')) return testValuesMain(argv, log);
  const opts = parseArgs(argv);
  if (opts.help) {
    log('usage: node tools/req-check/index.mjs [--report file.md] [--impact ID|S-id|board|П-n|UC-id|module] [--traceability] [--traceability-dir dir] [--views] [--show ID@release] [--coverage] [--coverage-json file.json [--sha commit]] [--check-mentions] [--check-fingerprints [--require-fingerprints]] [--update-fingerprints ID [items…]] [--update-baseline] [--no-baseline] [--migrated-base base-migrated.json] [--releases] [--release <key>] [--changed-since <tag> [--release <key>] [--changed-json file.json]] [--release-map] [--root dir]');
    return 0;
  }
  if (opts.changedSince) {
    const rel = opts.release ?? opts.key ?? null; // `--key`: the same as --release here (the scheduled workflow may not name «release», NFR-11)
    if (rel && !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(rel)) throw new Error(`--release: «${rel}» is not a release key`);
    const views = releaseViews(opts.root, rel);
    if (!views.length) throw new Error(`--changed-since: no release views found${rel ? ` for «${rel}»` : ''}`);
    const r = changedSince(opts.root, opts.changedSince, views);
    renderChanged(r).forEach((l) => log(l));
    if (opts.changedJson) {
      const out = path.resolve(opts.root, opts.changedJson);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, `${JSON.stringify({ schema: 1, tag: r.tag, release: rel, changed: r.changed, total: r.total, pct: r.pct, items: r.items }, null, 2)}\n`);
    }
    return 0;
  }
  if (opts.release) return releaseCheck(opts.root, opts.release, log);
  if (opts.releaseReady) return releaseReady(opts.root, opts.releaseReady, log, opts.quiet);
  if (opts.releases) {
    readReleasePlan(opts.root).forEach((key, i) => log(`${i + 1} ${key}`));
    return 0;
  }
  // The plain check run also checks the release table of docs/plans/releases.md when the file exists (fixture roots
  // have none); the modes below (--show, --impact, --coverage…) do not depend on it.
  const checkRun = !opts.convert && !opts.move && !opts.impact && !opts.show && !opts.releaseMap && !opts.updateFingerprints && !opts.checkFingerprints && !opts.coverageJson && !opts.coverage && !opts.checkMentions;
  if (checkRun && fs.existsSync(path.resolve(opts.root, RELEASE_PLAN_PATH))) readReleasePlan(opts.root);
  if (opts.convert) {
    const { done, exceptions } = convertAll(opts.root, opts.requirements, opts.convert);
    if (done.length) addMigrated(opts.root, done);
    log(`req-check: converted ${done.length} requirements to sources; round trip byte-identical for every view (apart from the view header).`);
    if (exceptions.length) log(`req-check: not converted (kept as card + slice files): ${exceptions.map((e) => `${e.id} (${e.reason})`).join('; ')}`);
    return 0;
  }
  if (opts.move) {
    const corpus0 = loadCorpus(opts.root, opts.requirements);
    const s = corpus0.sources.find((x) => x.id === opts.move);
    if (!s) throw new Error(`--move: ${opts.move} is not a requirement source`);
    const res = moveItems(fs.readFileSync(reqPath(opts.root, s.rel), 'utf8'), s.id, { items: opts.items.split(',').map((x) => x.trim()).filter(Boolean), to: opts.to, from: opts.from ?? undefined });
    write(opts.root, s.rel, res.text);
    const corpus1 = loadCorpus(opts.root, opts.requirements);
    writeViews(opts.root, corpus1, [s.id]);
    log(renderMove(opts, res, loadCorpus(opts.root, opts.requirements)));
    return 0;
  }
  let migratedBase;
  if (opts.migratedBase) {
    migratedBase = readMigratedFile(path.resolve(opts.migratedBase));
    if (!migratedBase) throw new Error(`--migrated-base: file not found: ${opts.migratedBase}`);
  }
  const corpus = loadCorpus(opts.root, opts.requirements, migratedBase ? { migratedBase } : {});
  const factsSpec = JSON.parse(fs.readFileSync(opts.facts, 'utf8'));
  const registries = loadRegistries(opts.root);
  const tokenBaselineFile = path.resolve(opts.root, opts.tokenBaseline ?? TOKEN_BASELINE_PATH);
  if (opts.updateTokenBaseline) {
    fs.writeFileSync(tokenBaselineFile, renderTokenBaseline(collectValues(corpus)));
    log(`req-check: token baseline written to ${path.relative(process.cwd(), tokenBaselineFile)}`);
  }
  const tokenBaseline = { pairs: readTokenBaseline(tokenBaselineFile), file: path.relative(opts.root, tokenBaselineFile).split(path.sep).join('/') };
  const result = runChecks(corpus, factsSpec, registries, { tokenBaseline });

  if (opts.impact) {
    const impact = computeImpact(result.model, registries, opts.impact);
    if (!impact) throw new Error(`--impact: "${opts.impact}" is not a known requirement, slice, screen, board name, П-rule, use case or module`);
    log(renderImpact(impact));
    return 0;
  }

  if (opts.releaseMap) {
    const planKeys = readReleasePlan(opts.root);
    const map = loadReleaseMap(opts.root);
    const problems = map ? validateReleaseMap(map, planKeys, result.model) : [`${'docs/requirements/release-map.json'}: not found`];
    log(renderReleaseMap(map, planKeys, result.model, problems));
    return problems.length ? 1 : 0;
  }

  if (opts.show) {
    const r = resolveSlice(result.model, opts.show);
    if (!r) throw new Error(`--show: "${opts.show}" is not a known requirement or slice (write it as BUD-16@PoC)`);
    const cov = computeCoverage(result.model, findMentions(loadTestFiles(opts.root)));
    log(
      renderShow(result.model, r.slice, {
        note: r.note,
        planRelease: describeKey(keyOfSlice(loadReleaseMap(opts.root), r.slice, planKeysOf(opts.root))),
        viewText: fs.readFileSync(reqPath(opts.root, r.slice.doc.rel), 'utf8'),
        decisions: decisionMentions(loadDecisionFiles(opts.root), r.slice.id),
        coverageRow: cov.rows.find((x) => x.sid === r.slice.sid),
      }),
    );
    return 0;
  }

  if (opts.updateFingerprints) {
    const f = fingerprintable(result.model).get(opts.updateFingerprints);
    if (!f) throw new Error(`--update-fingerprints: ${opts.updateFingerprints} is not a requirement with release views`);
    const rel = `${f.doc.rel.slice(0, f.doc.rel.lastIndexOf('/') + 1)}${fingerprintFileName(f.id)}`;
    const p = reqPath(opts.root, rel);
    let existing = new Map();
    if (fs.existsSync(p)) {
      const parsed = parseFingerprints(fs.readFileSync(p, 'utf8'));
      // A file out of canonical order is rewritten; any other problem needs a look first.
      const bad = parsed.problems.filter((x) => !x.includes('canonical form'));
      if (bad.length) throw new Error(`--update-fingerprints: ${rel}: ${bad.join('; ')}`);
      existing = parsed.entries;
    }
    const cov = computeCoverage(result.model, findMentions(loadTestFiles(opts.root)));
    const { entries, written, removed, changed } = updateFingerprints(f, existing, cov.covered, opts.fingerprintItems);
    write(opts.root, rel, renderFingerprints(entries));
    log(`req-check: ${rel}: ${written.length} fingerprints written${written.length ? ` (${written.join(', ')})` : ''}${removed.length ? `, ${removed.length} removed (${removed.join(', ')})` : ''}.`);
    // Without items every changed item of the requirement is accepted at once: list them, so none goes unnoticed.
    log(changed.length ? `req-check: ${changed.length} items whose text had changed are now marked re-checked: ${changed.join(', ')}. Make sure their tests and code were checked against the new text.` : 'req-check: no item whose text had changed was updated.');
    log('req-check: a PR that changes no test or code naming this requirement says why they still match under «## Why the tests and code still match».');
    return 0;
  }

  let fingerprintExit = 0;
  if (opts.checkFingerprints) {
    const cov = computeCoverage(result.model, findMentions(loadTestFiles(opts.root)));
    const r = checkFingerprints(result.model, loadFingerprintFiles(opts.root, opts.requirements), cov.covered, { require: opts.requireFingerprints });
    for (const f of r.findings) printFinding(log, f, 'error');
    log(`req-check: ${r.checked} fingerprinted items checked, ${r.changed} changed items; ${r.missing} items named by tests have no fingerprint yet${opts.requireFingerprints ? ' (required)' : ' (not required until the initial fingerprints are set)'}; ${r.findings.length} errors.`);
    fingerprintExit = r.findings.length ? 1 : 0;
    if (!opts.coverage && !opts.checkMentions) return fingerprintExit;
  }

  if (opts.coverageJson) {
    const cov = computeCoverage(result.model, findMentions(loadTestFiles(opts.root)));
    const titles = new Map([...result.model.features.values()].map((f) => [f.id, f.title]));
    const fingerprintErrors = new Map();
    for (const f of checkFingerprints(result.model, loadFingerprintFiles(opts.root, opts.requirements), cov.covered).findings) {
      const id = /([A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?)\.[^/]*$/.exec(f.file)?.[1];
      if (id) fingerprintErrors.set(id, (fingerprintErrors.get(id) ?? 0) + 1);
    }
    if (opts.sha !== null && !/^[0-9a-f]{40}$/.test(opts.sha)) throw new Error('--sha needs a full commit hash');
    const out = path.resolve(opts.root, opts.coverageJson);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(coverageSummary(cov, { sha: opts.sha, features: { titles, fingerprintErrors, blocks: loadBlocks() } }), null, 2)}\n`);
    log(`req-check: coverage JSON written to ${opts.coverageJson}`);
    if (!opts.coverage && !opts.checkMentions) return fingerprintExit;
  }

  if (opts.coverage || opts.checkMentions) {
    const cov = computeCoverage(result.model, findMentions(loadTestFiles(opts.root)));
    if (opts.coverage) log(renderCoverage(cov));
    if (!opts.checkMentions) return fingerprintExit;
    // The «no item» summary stays the last line (readers and tests take it from there).
    const contradicting = untestableMentions(cov);
    for (const f of contradicting) printFinding(log, f, 'error');
    log(`req-check: ${contradicting.length} test mentions name an item marked «не тестується»${contradicting.length ? ' (listed above as file:line)' : ''}.`);
    const dangling = danglingMentions(cov);
    for (const f of dangling) printFinding(log, f, 'error');
    log(`req-check: ${dangling.length} test mentions name no item${dangling.length ? ' (listed above as file:line)' : ''}.`);
    return dangling.length || contradicting.length || fingerprintExit ? 1 : 0;
  }

  if (opts.views) {
    const { written, removed } = writeViews(opts.root, corpus);
    addMigrated(opts.root, corpus.sources.map((x) => x.id));
    log(`req-check: views written from ${corpus.sources.length} sources (${written} files changed, ${removed} removed)`);
    // Check what is on disk now.
    return main(argv.filter((a) => a !== '--views'), log);
  }

  if (opts.updateBaseline) {
    const doc = makeBaseline(result.findings);
    fs.writeFileSync(opts.baseline, `${JSON.stringify(doc, null, 2)}\n`);
    log(`req-check: baseline written with ${doc.findings.length} entries to ${path.relative(process.cwd(), opts.baseline)}`);
  }

  const baseline = opts.useBaseline ? readBaseline(opts.baseline) : { findings: [] };
  const { findings, stale } = applyBaseline(result.findings, baseline);
  const errors = findings.filter((f) => f.severity === 'error' && !f.baselined);
  const baselined = findings.filter((f) => f.baselined);
  const warnings = findings.filter((f) => f.severity === 'warning');

  const print = (f, level) => printFinding(log, f, level);
  for (const f of errors) print(f, 'error');
  if (!opts.quiet) for (const f of warnings) print(f, 'warning');

  if (opts.report) {
    const md = renderReport({
      corpus,
      result,
      findings,
      stale,
      baselineSize: baseline.findings.length,
      factsSpec,
      command: `node tools/req-check/index.mjs --report ${opts.report}`,
    });
    const out = path.resolve(opts.root, opts.report);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, md);
    log(`req-check: report written to ${path.relative(process.cwd(), out)}`);
  }

  if (opts.traceability) {
    const dir = traceabilityDir(opts.root, opts.requirements, opts.traceabilityDir);
    const files = renderTraceability(result.model, registries, opts.traceabilityDir.split(path.sep).join('/'));
    for (const name of fs.readdirSync(dir)) {
      if (!GENERATED_RE.test(name) || files.has(name)) continue;
      if (!fs.lstatSync(path.join(dir, name)).isFile()) continue; // never follow or remove links and folders
      fs.rmSync(path.join(dir, name));
    }
    for (const [name, text] of files) {
      const p = path.join(dir, name);
      if (fs.existsSync(p) && !fs.lstatSync(p).isFile()) throw new Error(`--traceability: ${p} is not a regular file; refusing to overwrite it`);
      fs.writeFileSync(p, text);
    }
    log(`req-check: traceability written to ${path.relative(process.cwd(), dir) || '.'} (${files.size} files)`);
  }

  const perCheck = CHECKS.map((c) => `${c} ${findings.filter((f) => f.check === c && f.severity === 'error' && !f.baselined).length}`).join(', ');
  log(`req-check: ${corpus.docs.filter((d) => d.kind === 'requirement').length} requirement files, ${corpus.docs.filter((d) => d.kind === 'slice').length} slice files (${corpus.docs.filter((d) => d.generated).length} generated from ${corpus.sources.length} sources); ${errors.length} new errors (${perCheck}); ${baselined.length} baselined; ${warnings.length} warnings; baseline ${baseline.findings.length} entries${stale.length ? `, ${stale.length} stale` : ''}.`);
  if (stale.length && !opts.quiet) log(`req-check: stale baseline entries (fixed, remove them): ${stale.join(', ')}`);
  return errors.length ? 1 : 0;
}

const TOKEN_BASELINE_PATH = 'tools/req-check/token-baseline.txt';

/**
 * --check-token-baseline [base]: the «file|value» list (check 8) only shrinks. Exit 1 when the working tree's list
 * has a line the list on <base> does not; a base without the file (the PR that brings the rule in) passes.
 */
function checkTokenBaselineGrowth(argv, log) {
  const at = argv.indexOf('--check-token-baseline');
  const base = argv[at + 1] && !argv[at + 1].startsWith('--') ? argv[at + 1] : 'origin/main';
  const root = argv.includes('--root') ? path.resolve(argv[argv.indexOf('--root') + 1]) : process.cwd();
  const head = readTokenBaseline(path.join(root, TOKEN_BASELINE_PATH));
  try {
    execFileSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', `${base}^{commit}`], { stdio: 'ignore' });
  } catch {
    log(`error: ${base} is not a commit here (fetch the base branch: fetch-depth 0); the token baseline cannot be compared.`);
    return 1;
  }
  let baseText;
  try {
    baseText = execFileSync('git', ['-C', root, 'show', `${base}:${TOKEN_BASELINE_PATH}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    log(`req-check: ${TOKEN_BASELINE_PATH} is not on ${base}; nothing to compare (the list starts here with ${head.size} lines).`);
    return 0;
  }
  const grown = grownPairs(parseTokenBaseline(baseText), head);
  grown.forEach((p) => log(`error: ${TOKEN_BASELINE_PATH}: «${p}» is not on ${base}; the list only shrinks — write the value as a token role instead`));
  log(`req-check: token baseline ${head.size} lines, ${grown.length} new against ${base}.`);
  return grown.length ? 1 : 0;
}

/** Report of a --move: what changed, dependents (--impact) and mentions of the moved items' key phrases. */
function renderMove(opts, res, corpus) {
  const registries = loadRegistries(opts.root);
  const model = buildModel(corpus);
  const L = [`# Move ${opts.move}: ${opts.items} → ${opts.to}`, ''];
  for (const m of res.moved) {
    L.push(`- ${m.ref}: source lines ${m.lines.join(', ')}`);
    m.after.forEach((a, i) => L.push(`  - \`${m.before[i].slice(0, 70)}\` → \`${a.slice(0, 70)}\``));
  }
  L.push('', `Views changed: ${res.changed.map((r) => `${opts.move}@${r}`).join(', ') || 'none'} (regenerated).`, '');
  for (const v of res.variants) L.push(`**Check:** in ${opts.move}@${v.release} source line ${v.line} now sits beside line ${v.other}, which starts the same way: probably two wordings of one item; keep one.`, '');
  L.push('Update by hand if needed: the card part (the «Реліз» line and the table of slices), the module README row.', '');
  const num = (n) => (n === null ? 'no longer in that view' : `now ${n}`);
  if (res.shifts.length) {
    L.push('## Item numbers that changed', '');
    L.push(res.shifts.map((s) => `- ${opts.move}@${s.release} ${s.kind}${s.from}: ${num(s.to)}`).join('\n'), '');
  }
  if (res.citations.length) {
    L.push('## Warning: citations of changed numbers in the source', '');
    L.push(res.citations.map((c) => `- source line ${c.line}: «${c.ref}» in ${opts.move}@${c.release} is ${num(c.to)}; reword or renumber it`).join('\n'), '');
  }
  if (res.selfMentions.length) {
    L.push('## Warning: the moved items are still mentioned in the same requirement', '');
    L.push(res.selfMentions.map((m) => `- «${m.phrase}» — source line ${m.line}`).join('\n'), '');
  }
  const refs = staleRefs(opts.root, opts.move, res);
  if (refs.length) {
    L.push('## Warning: tests and docs that cite changed numbers', '');
    L.push(refs.map((r) => `- ${r.file}:${r.line} — ${opts.move}@${r.release} ${r.kind}${r.n} is ${num(r.to)}${r.plain ? ' (plain ID read as its first view)' : ''}`).join('\n'), '');
  }
  const seen = new Set();
  for (const r of res.changed) {
    const imp = computeImpact(model, registries, `${opts.move}@${r}`);
    if (!imp) continue;
    const rows = imp.slices.filter((a) => a.slice.id !== opts.move && !seen.has(a.slice.sid));
    for (const a of rows) seen.add(a.slice.sid);
    L.push(`## Dependents of ${opts.move}@${r} (--impact)`, '');
    L.push(rows.length ? rows.map((a) => `- ${a.slice.sid} — ${a.why}${a.via ? ` (via ${a.via})` : ''}`).join('\n') : 'None.', '');
  }
  L.push('## Key phrases of the moved items elsewhere', '');
  const hits = grepPhrases(opts.root, res.phrases, opts.move);
  L.push(hits.length ? hits.map((h) => `- «${h.phrase}» — ${h.file}:${h.line}`).join('\n') : 'None.', '');
  return L.join('\n');
}

/**
 * Mentions of the moved requirement's items by number («BUD-12 FR 9», «BUD-12@PoC AC3») in test files and in
 * docs outside generated files and the decision log (all of `docs/decisions/`: the archive `state-*.md` and the
 * per-decision files in `log/`; a decision quotes numbers as they were), whose number changed in that view.
 * A plain ID is read as --coverage reads it: the release named for it elsewhere in the file, else its first view.
 */
function staleRefs(root, id, res) {
  if (!res.shifts.length) return [];
  const files = loadTestFiles(root);
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isSymbolicLink() || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (e.isDirectory()) {
        if (!['docs/traceability', 'docs/validation', 'docs/decisions'].includes(rel)) walk(p);
      } else if (e.name.endsWith('.md')) {
        const text = fs.readFileSync(p, 'utf8');
        if (!text.split('\n')[1]?.startsWith('> Згенеровано з ')) files.push({ rel, text });
      }
    }
  };
  walk(path.resolve(root, 'docs'));
  const out = [];
  for (const m of findMentions(files)) {
    if (m.id !== id) continue;
    const release = m.release ?? res.releases[0];
    const s = res.shifts.find((q) => q.release === release && q.kind === m.kind && q.from === m.n);
    if (s) out.push({ file: m.file, line: m.line, release, kind: m.kind, n: m.n, to: s.to, plain: !m.release });
  }
  return out;
}

/** Lines in docs/requirements, docs/ux, apps and packages that contain a phrase (other requirements only). */
function grepPhrases(root, phrases, id, limit = 40) {
  const hits = [];
  if (!phrases.length) return hits;
  const walk = (dir) => {
    if (!fs.existsSync(dir) || hits.length >= limit) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isSymbolicLink() || e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(md|tsx?|mjs|json)$/.test(e.name) && !e.name.startsWith(`${id}.`)) {
        const rel = path.relative(root, p).split(path.sep).join('/');
        const lines = fs.readFileSync(p, 'utf8').split('\n');
        if (lines[1]?.startsWith('> Згенеровано з ')) continue; // a generated view: its source is searched
        lines.forEach((line, i) => {
          for (const ph of phrases) if (hits.length < limit && line.includes(ph)) hits.push({ phrase: ph, file: rel, line: i + 1 });
        });
      }
    }
  };
  for (const top of ['docs/requirements', 'docs/ux', 'apps', 'packages']) walk(path.resolve(root, top));
  return hits;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.error(`req-check: ${e.message}`);
    process.exitCode = 2;
  }
}
