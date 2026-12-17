#!/usr/bin/env node
// Створено: 2026-12-03
// Migration of the requirement slices to the plan releases (owner decision 2026-12-03, standard of requirements,
// «Міграція на релізи»; hand-off PR (3)). Runs once, after the PoC closes (hand-off PR (6)); until then only its tests
// run it, on synthetic trees.
//
// Input: a map «slice or rule → release» (JSON):
//   { "slices": { "BUD-16@PoC v2": "accounts", "BUD-16@MVP": "family" },
//     "rules":  { "П-25": "web-mobile", "П-16": { "MVP": "beta", "PoC v2": "accounts" } } }
// Every slice has its own entry (no «MVP → one key»); a PoC slice keeps the key `poc` without an entry. Keys, their
// number, name and order come only from docs/plans/releases.md (release-plan.mjs). A key not in it, a PoC slice mapped
// elsewhere, or a requirement whose slices map to repeated or out-of-order keys: refused, nothing written.
//
// It rewrites, under --root: the «Реліз:» marks, release tags («[лише PoC]» → «[лише poc]», ranges with «…»), slice
// references (BUD-16@PoC v2), slice file names and links (BUD-16.poc-v2.md), the slice table rows of the cards, the
// tags in test files (apps, packages, tools without tools/req-check, whose fixtures model the old format), the keys of
// the *.fingerprints.json files (hashes unchanged), the old release names in the П-rules of 00-general.md (per rule),
// and generates the release table there. A «— MVP» tail of a «Реліз:» value («решта — MVP», «основа … — PoC (…)») gets
// the key too; the release cell of each module README row is rewritten like the file's «Реліз:»; the release mix of
// each module row of docs/requirements/README.md is recounted from the migrated main releases (only when the old mix
// matched the old files; otherwise it is listed for a hand recount). It prints what it did not recognise (a tail
// value without a map entry, a mix it cannot recount). Dry run by default; --write applies. A second run with the
// same map changes nothing. Then every «Залежить від: ID@key» is re-resolved to the slice of that requirement in effect at
// the dependent's release (the latest with a release not later than it; a line whose slices need different ones is split
// into tagged lines); --reresolve-weak also moves a reference to a LATER slice to the earlier slice when there is one.
// The journeys (docs/ux/journeys) get keys in «Реліз етапу:» and in the header row «| Реліз |» from the slices of their
// scenarios; what cannot be mapped is listed. After --write the old labels of docs/requirements/release-map.json no longer
// name slices; `--release-map` accepts an entry «ID@old: key» when the requirement has a slice with that key. After --write, every req-check mode passes on the migrated tree (relkeys-after.test.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ID_FILE_RE, RELEASE_KEY, SLICE_FILE_RE, SLICE_RELEASES } from './lib/config.mjs';
import { parseTag, SOURCE_MARKER } from './lib/source.mjs';
import { FINGERPRINT_FILE_RE } from './lib/fingerprints.mjs';
import { parseReleasePlan, RELEASE_PLAN_PATH } from './lib/release-plan.mjs';
import { parseReleaseLine } from './lib/release.mjs';

const REQ_DIR = 'docs/requirements';
const GENERAL = `${REQ_DIR}/00-general.md`;
const TEST_ROOTS = ['apps', 'packages', 'tools'];
const TEST_SKIP = ['tools/req-check'];
/** Current documents that cite slices outside the requirement files (history — logs, decisions, old plans — stays). */
const DOC_ROOTS = ['docs/ux', 'docs/design'];
const MODULE_CARDS = 'apps/api/src/modules';
const TABLE_BEGIN = '<!-- release-table:begin -->';
const TABLE_END = '<!-- release-table:end -->';
const ONLY = 'лише';
const RANGE = '…';

/** The old field values, longest first («PoC v2» before «PoC», «v1-mobile» before «v1»). «Сейф» is the MVP slice. */
const OLD = ['PoC v2', 'v1-mobile', 'PoC', 'MVP', 'Сейф', 'v1', 'v2'];
const OLD_ALT = OLD.join('|');
const sliceOf = (r) => (r === 'Сейф' ? 'MVP' : r);
const FILE_KEY_TO_SLICE = Object.fromEntries(Object.entries(RELEASE_KEY).map(([r, k]) => [k, r]));
const NOT_WORD = '(?![\\p{L}\\p{N}_-])';
const REF_RE = new RegExp(`(?<![\\p{L}\\p{N}_-])([A-Z][A-Z0-9]{1,4}-\\d{2}[a-z]?)@(${OLD_ALT})${NOT_WORD}`, 'gu');
const LINK_RE = /(?<![\w.-])([A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?)\.(poc-v2|v1-mobile|poc|mvp|v1|v2)\.md(?![\w-])/g;
/** A requirement row of a module README: `| [ID](ID.md) | Title | <release> | <priority> |` (release in group 3). */
const README_ROW_RE = /^(\| \[([A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?)\]\([^)]*\) \|[^|]*\| )([^|]*?)( \|[^|]*\|\s*)$/u;
/** A module row of the index README: `| ACC | [acc/](acc/README.md) | Scope | 12 | <mix> |` (folder 2, mix 3). */
const INDEX_ROW_RE = /^(\| [A-Z0-9]+ \| \[([a-z0-9-]+)\/\]\([^)]*\) \|[^|]*\| \d+ \| )([^|]*?)( \|\s*)$/u;
const ROW_RE = new RegExp(`^\\| (${OLD_ALT}) \\| \\[([A-Z][A-Z0-9]{1,4}-\\d{2}[a-z]?)\\.`, 'u');
/** Release names in the prose of a П-rule; «PoC» stays (it is the release name of key poc), «Сейф» is also a feature. */
const RULE_TOKEN_RE = new RegExp(`(?<![\\p{L}\\p{N}_-])(PoC v2|v1-mobile|MVP|v1|v2)${NOT_WORD}`, 'gu');
/** Journeys: a scenario «1. UC-BUD-53 · Title (MVP)» (group 1 the requirement, 2 the slice), a stage release, the header row. */
const JOURNEY_UC_RE = /^\s*\d+\. (UC-[A-Z][A-Z0-9]{1,4}-\d+[a-z]?) · .*\((PoC v2|v1-mobile|PoC|MVP|Сейф|v1|v2)\)\s*$/u;
/** A row of docs/ux/use-cases/UC-<MOD>.md: `| UC-ACC-15 | Title | Actor | MVP | ACC-03, ACC-08 |` (group 1 the use case, 2 the requirements). */
const USE_CASE_ROW_RE = /^\| (UC-[A-Z][A-Z0-9]{1,4}-\d+[a-z]?) \|[^|]*\|[^|]*\|[^|]*\| ([^|]*?) \|\s*$/u;
const STAGE_RE = /^\*Реліз етапу:\* ([^.]*)\.\s*$/u;
const HEADER_RE = /^\| Реліз \| ([^|]*?) \|\s*$/u;
const JOURNEY_TOKEN_RE = new RegExp(`(?<![\\p{L}\\p{N}_-])(PoC v2|v1-mobile|MVP|v1|v2)${NOT_WORD}`, 'gu');
const RULE_LINE_RE = /^- \*\*(П-\d+)\.\*\*/u;
const PREFIX_RE = /^(\s*(?:(?:\d+\.|#\.|[-*+]) |\| )?)/u;
const TAG_RE = /^\[([^\][]*)\](?: |$)/u;
const OLD_OR_ONLY_RE = new RegExp(`(?<![\\p{L}\\p{N}_-])(${OLD_ALT}|${ONLY})${NOT_WORD}`, 'u');
const SLICE_KEY_RE = new RegExp(`^([A-Z][A-Z0-9]{1,4}-\\d{2}[a-z]?)@(${OLD_ALT})$`, 'u');
const ITEM_KEY_RE = new RegExp(`^([A-Z][A-Z0-9]{1,4}-\\d{2}[a-z]?)@(${OLD_ALT}) (?:FR|AC|EC) \\d+$`, 'u');
const FP_KEY_RE = /^([^/]+)\/(FR|AC|EC) (\d+)$/;
/** An old release value other than «PoC» (the release name of key poc) in prose; not global, safe for .test(). */
const OLD_PROSE_RE = new RegExp(`(?<![\\p{L}\\p{N}_-])(PoC v2|v1-mobile|MVP|v1|v2)${NOT_WORD}`, 'u');

/** «… — MVP» at the end of a «Реліз:» part: the dash with spaces and quote, the old value, the closing quote and dot. */
const TAIL_OLD_RE = new RegExp(`(—\\s*«?)(${OLD_ALT})(»?\\.?\\s*)$`, 'u');
/** The «;»-separated part of a «Реліз:» value that starts at `i` (brackets respected), without the «;». */
function partAt(value, i) {
  let depth = 0;
  let j = i;
  for (; j < value.length; j++) {
    const c = value[j];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ';' && depth === 0) break;
  }
  return value.slice(i, j);
}

/** A refusal: the map or the tree does not allow a safe run; nothing is written. */
export class Refusal extends Error {}

const rel = (root, p) => path.relative(root, p).split(path.sep).join('/');

/** Cells of a Markdown table row (as release-plan.mjs reads them). */
const cells = (line) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());

/** The plan: keys in order and the name of each, from docs/plans/releases.md. */
export function readPlan(root) {
  const p = path.join(root, RELEASE_PLAN_PATH);
  if (!fs.existsSync(p)) throw new Refusal(`${RELEASE_PLAN_PATH}: not found`);
  const md = fs.readFileSync(p, 'utf8');
  let keys;
  try {
    keys = parseReleasePlan(md);
  } catch (e) {
    throw new Refusal(`${RELEASE_PLAN_PATH}: ${e.message}`);
  }
  const names = new Map();
  const lines = md.split('\n');
  const h = lines.findIndex((l) => l.trimStart().startsWith('|') && cells(l)[0] === '№' && cells(l).includes('Ключ'));
  const head = cells(lines[h]);
  const k = head.indexOf('Ключ');
  const n = head.indexOf('Реліз');
  for (let i = h + 2; i < lines.length && lines[i].trimStart().startsWith('|'); i++) {
    const row = cells(lines[i]);
    if (keys.includes(row[k])) names.set(row[k], n >= 0 ? row[n] : row[k]);
  }
  return { keys, names, index: (key) => keys.indexOf(key) };
}

/** Validate the map against the plan. Throws Refusal; returns {slices: Map<"ID@Rel", key>, rules: Map<"П-N", string|object>}. */
export function readMap(doc, plan) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Refusal('the map must be a JSON object { "slices": {…}, "rules": {…} }');
  for (const f of Object.keys(doc)) if (!['slices', 'rules', 'items', 'open', '$comment'].includes(f)) throw new Refusal(`the map has an unknown field «${f}» (only «slices», «rules», «items», «open»)`);
  const known = (key, what) => {
    if (typeof key !== 'string' || !plan.keys.includes(key)) throw new Refusal(`${what}: key «${key}» is not in ${RELEASE_PLAN_PATH}`);
  };
  const slices = new Map();
  for (const [s, key] of Object.entries(doc.slices ?? {})) {
    const m = SLICE_KEY_RE.exec(s);
    if (!m) throw new Refusal(`map slice «${s}» is not «<ID>@<${OLD.join('|')}>»`);
    known(key, `map «${s} → ${key}»`);
    const id = `${m[1]}@${sliceOf(m[2])}`;
    if (m[2] === 'PoC' && key !== 'poc') throw new Refusal(`map «${s} → ${key}»: a PoC slice keeps the key poc`);
    if (slices.has(id) && slices.get(id) !== key) throw new Refusal(`map «${s}»: MVP and Сейф name one slice, with two keys`);
    slices.set(id, key);
  }
  // Fail closed: the script renames whole slices and does not read `items`; an item split of a slice it renames would be lost.
  for (const i of Object.keys(doc.items ?? {})) {
    const m = ITEM_KEY_RE.exec(i);
    if (m && slices.has(`${m[1]}@${sliceOf(m[2])}`)) {
      throw new Refusal(`map «${i}»: the slice ${m[1]}@${sliceOf(m[2])} is in «slices», but it has an item that goes to another key; run --move for the item first (docs/requirements/README.md), then map the slice`);
    }
  }
  const rules = new Map();
  for (const [r, v] of Object.entries(doc.rules ?? {})) {
    if (!/^П-\d+$/u.test(r)) throw new Refusal(`map rule «${r}» is not «П-N»`);
    if (typeof v === 'string') known(v, `map «${r} → ${v}»`);
    else if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [old, key] of Object.entries(v)) {
        if (!OLD.includes(old)) throw new Refusal(`map rule «${r}»: «${old}» is not an old release value`);
        known(key, `map «${r}: ${old} → ${key}»`);
      }
    } else throw new Refusal(`map rule «${r}»: the value is a key or an object «old value → key»`);
    rules.set(r, v);
  }
  return { slices, rules };
}

/** Requirement files of the tree, by ID: source, slice files (old or new key) and fingerprints. */
function scanRequirements(root, plan) {
  const ids = new Map();
  const get = (id) => ids.get(id) ?? ids.set(id, { id, source: null, views: [], newViews: [], fingerprints: null }).get(id);
  const abs = path.join(root, REQ_DIR);
  if (!fs.existsSync(abs)) return ids;
  for (const dir of fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isDirectory()).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    for (const ent of fs.readdirSync(path.join(abs, dir.name), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (ent.isSymbolicLink()) continue;
      const name = ent.name;
      const p = `${REQ_DIR}/${dir.name}/${name}`;
      let m;
      if ((m = SLICE_FILE_RE.exec(name))) get(m[1]).views.push({ release: FILE_KEY_TO_SLICE[m[2]], path: p });
      else if ((m = /^([A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?)\.([a-z][a-z0-9-]*)\.md$/.exec(name)) && plan.keys.includes(m[2])) get(m[1]).newViews.push({ key: m[2], path: p });
      else if ((m = FINGERPRINT_FILE_RE.exec(name))) get(m[1]).fingerprints = p;
      else if (ID_FILE_RE.test(name)) get(name.slice(0, -3)).source = p;
    }
  }
  for (const r of ids.values()) r.views.sort((a, b) => SLICE_RELEASES.indexOf(a.release) - SLICE_RELEASES.indexOf(b.release));
  return ids;
}

/** Test files (as req-check's coverage reads them), without tools/req-check. */
function scanTests(root) {
  const out = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isSymbolicLink() || e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (TEST_SKIP.includes(rel(root, p))) continue;
      if (e.isDirectory()) walk(p);
      else if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(e.name)) out.push(rel(root, p));
    }
  };
  for (const top of TEST_ROOTS) walk(path.join(root, top));
  return out;
}

/** Markdown files of DOC_ROOTS and the module cards (apps/api/src/modules/<m>/README.md). */
function scanDocs(root) {
  const out = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isSymbolicLink() || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.md')) out.push(rel(root, p));
    }
  };
  for (const top of DOC_ROOTS) walk(path.join(root, top));
  const cards = path.join(root, MODULE_CARDS);
  if (fs.existsSync(cards))
    for (const e of fs.readdirSync(cards, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)))
      if (e.isDirectory() && fs.existsSync(path.join(cards, e.name, 'README.md'))) out.push(`${MODULE_CARDS}/${e.name}/README.md`);
  return out;
}

/**
 * Plan the migration of the tree under `root` with the map document `mapDoc`. Pure with respect to the tree.
 * @returns {{changes: {from: string, to: string, text: string|null, edits: number}[], unrecognised: string[]}}
 *   `text` null = a rename only; from ≠ to = a rename (with its new text).
 */
export function planMigration(root, mapDoc, { modules = null, reresolve = 'stale' } = {}) {
  const plan = readPlan(root);
  const map = readMap(mapDoc, plan);
  // --modules: only requirements whose ID prefix is listed are migrated; every other file, reference and rule stays as it is.
  const scope = modules?.length ? new Set(modules.map((m) => m.toUpperCase())) : null;
  const scoped = (id) => !scope || scope.has(id.split('-')[0]);
  if (scope) for (const s of [...map.slices.keys()]) if (!scoped(s)) map.slices.delete(s);
  const ids = scanRequirements(root, plan);
  const unrecognised = [];
  const miss = (where, what) => unrecognised.push(`${where}: ${what}`);
  const keyOf = (id, release) => (!scoped(id) ? null : sliceOf(release) === 'PoC' ? 'poc' : map.slices.get(`${id}@${sliceOf(release)}`));

  // Per requirement: its slices in build order must map to distinct keys in plan order.
  for (const r of ids.values()) {
    if (!scoped(r.id)) continue;
    const mapped = r.views.map((v) => ({ v, key: keyOf(r.id, v.release) })).filter((x) => x.key);
    for (let i = 1; i < mapped.length; i++) {
      const a = mapped[i - 1];
      const b = mapped[i];
      if (plan.index(a.key) >= plan.index(b.key))
        throw new Refusal(`${r.id}: slice ${a.v.release} → ${a.key} and slice ${b.v.release} → ${b.key}: the keys of one requirement must be distinct and in the order of ${RELEASE_PLAN_PATH}`);
    }
    for (const v of r.views) if (!keyOf(r.id, v.release)) miss(v.path, `slice ${r.id}@${v.release} has no map entry`);
  }
  for (const [s, key] of map.slices) {
    const [id, release] = s.split('@');
    const r = ids.get(id);
    if (!r || !(r.views.some((v) => v.release === release) || r.newViews.some((v) => v.key === key))) miss('map', `«${s} → ${key}» names no slice file`);
  }


  /**
   * «Залежить від» names the slice of a requirement that is in effect at the dependent's release (the same rule as the
   * checker's depends-stale-slice). The old order put `v1-mobile` before `v1` and all of `MVP` in one release, so a
   * reference written as «in effect» then can name another slice in the plan order. `own` = the release keys the line
   * holds for (one slice file, or the slices a tag of a source line covers). mode 'stale': only a reference to a slice
   * that is not later than `own` is moved to the slice in effect; 'weak': also a reference to a LATER slice when an
   * earlier slice of that requirement is in effect (the dependent does not use what the later slice adds; a decision, not a rule).
   * A line whose slices disagree is left and listed.
   */
  const sliceKeys = new Map();
  const keysOfId = (id) => {
    if (!sliceKeys.has(id)) {
      const r = ids.get(id);
      const ks = r && scoped(id) ? [...r.views.map((v) => keyOf(id, v.release)), ...r.newViews.map((v) => v.key)].filter(Boolean) : null;
      sliceKeys.set(id, ks && ks.sort((a, b) => plan.index(a) - plan.index(b)));
    }
    return sliceKeys.get(id);
  };
  const DEP_RE = /^(\s*(?:[-*+] )?)(?:\[([^\][]*)\] )?(Залежить від: )(.*)$/u;
  const resolveRef = (v, o) => {
    const rm = /^([A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?)@([a-z][a-z0-9-]*)$/u.exec(v);
    const ks = rm && plan.keys.includes(rm[2]) ? keysOfId(rm[1]) : null;
    if (!ks) return v;
    const eff = ks.filter((k) => plan.index(k) <= plan.index(o)).pop();
    if (!eff || eff === rm[2]) return v;
    if (plan.index(rm[2]) > plan.index(o) && reresolve !== 'weak') return v;
    return `${rm[1]}@${eff}`;
  };
  /** The tag of the slices `set` (keys) among the requirement's slices `all`: runs as retag() writes them. */
  const tagOf = (all, set) => {
    const idx = all.map((k, i) => (set.includes(k) ? i : -1)).filter((i) => i >= 0);
    const runs = [];
    for (const i of idx) {
      const last = runs[runs.length - 1];
      if (last && last.end === i - 1) last.end = i;
      else runs.push({ start: i, end: i });
    }
    return runs.map(({ start, end }) => (end === all.length - 1 ? all[start] : start === end ? `${ONLY} ${all[start]}` : `${all[start]}${RANGE}${all[end]}`)).join(', ');
  };
  const resolveDepends = (text, id, ownKeys, file) =>
    text.split('\n').flatMap((line, i) => {
      const m = DEP_RE.exec(line);
      if (!m) return [line];
      const all = keysOfId(id) ?? [];
      let own = ownKeys.length ? ownKeys : all;
      if (m[2]) {
        const present = parseTag(m[2]);
        own = present ? all.filter((k) => present.includes(k)) : [];
      }
      if (!own.length) return [line];
      const refsOf = m[4].split(',').map((x) => x.trim());
      const per = own.map((o) => refsOf.map((v) => resolveRef(v, o)).join(', '));
      if (per.every((x) => x === per[0])) return [per[0] === m[4].trim() ? line : `${m[1]}${m[2] ? `[${m[2]}] ` : ''}${m[3]}${per[0]}`];
      // The slices of one line need different slices in effect: one tagged line per distinct list (an untagged line gets tags).
      const groups = [...new Set(per)].map((list) => ({ list, set: own.filter((_, j) => per[j] === list) }));
      return groups.map((g) => `${m[1]}[${tagOf(all, g.set)}] ${m[3]}${g.list}`);
    }).join('\n');

  const changes = [];
  const lineNo = (text, i) => text.slice(0, i).split('\n').length;

  /** `ID@Old` references → `ID@key`. */
  const refs = (file, text) => {
    let n = 0;
    const out = text.replace(REF_RE, (all, id, release, at) => {
      const key = keyOf(id, release);
      if (!scoped(id)) return all;
      if (!key) {
        miss(`${file}:${lineNo(text, at)}`, `${all} has no map entry`);
        return all;
      }
      n++;
      return `${id}@${key}`;
    });
    return { out, n };
  };

  /** One requirement file (source or view) of requirement `id`, with the view releases `views` (build order). */
  const requirementText = (file, id, text, views, newViews) => {
    let n = 0;
    const isSource = ID_FILE_RE.test(path.basename(file));
    let inSource = false;
    const lines = text.split('\n').map((line, i) => {
      const where = `${file}:${i + 1}`;
      if (isSource && line.startsWith(SOURCE_MARKER)) inSource = true;
      let l = line;
      if (inSource) {
        const t = retag(l, id, views, newViews, where);
        if (t !== l) n++;
        l = t;
      }
      const row = ROW_RE.exec(l);
      if (row && scoped(row[2])) {
        const key = keyOf(row[2], row[1]);
        if (key) {
          l = `| ${key}${l.slice(row[1].length + 2)}`;
          n++;
        } else miss(where, `slice table row ${row[2]}@${row[1]} has no map entry`);
      }
      const f = refield(l, id, where);
      if (f !== l) n++;
      return f;
    });
    let out = lines.join('\n');
    const r = refs(file, out);
    n += r.n;
    out = r.out.replace(LINK_RE, (all, lid, fileKey) => {
      const key = keyOf(lid, FILE_KEY_TO_SLICE[fileKey]);
      if (!key) return all; // reported with its slice (or out of scope)
      if (key === fileKey) return all;
      n++;
      return `${lid}.${key}.md`;
    });
    return { out, n };
  };

  /** The value of a «**Реліз:**» field: each «;»-separated part at bracket depth 0 starts with an old value → its key. */
  const refield = (line, id, where) => {
    const at = line.indexOf('**Реліз:**');
    if (at < 0) return line;
    const start = at + '**Реліз:**'.length;
    let end = line.indexOf(' · **', start);
    if (end < 0) end = line.length;
    const value = line.slice(start, end);
    let out = '';
    let depth = 0;
    let atPart = true;
    for (let i = 0; i < value.length; ) {
      const c = value[i];
      if (atPart && c !== ' ') {
        atPart = false;
        const m = new RegExp(`^(${OLD_ALT})${NOT_WORD}`, 'u').exec(value.slice(i));
        const k = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?![\p{L}\p{N}_-])/u.exec(value.slice(i));
        if (m) {
          const key = keyOf(id, m[1]);
          if (key) {
            out += key;
            i += m[1].length;
            continue;
          }
          miss(where, `«Реліз:» value ${m[1]} of ${id} has no map entry`);
        } else if (!(k && plan.keys.includes(k[1]))) {
          // A part that ends with a release at depth 0 («решта — MVP», «основа в архітектурі й моделі даних — PoC»):
          // the tail value → its key, as the checker reads it (links.mjs releasesOf).
          // The part's head is the text before its first bracket (a note in brackets may follow the value).
          const part = partAt(value, i);
          const head = part.split('(')[0];
          const t = TAIL_OLD_RE.exec(head);
          const key = t ? keyOf(id, t[2]) : null;
          if (key) {
            out += head.slice(0, t.index) + t[1] + key + t[3] + part.slice(head.length);
            i += part.length;
            continue;
          }
          if (t) miss(where, `«Реліз:» value ${t[2]} of ${id} has no map entry`);
          else miss(where, `«Реліз:» value «${value.slice(i).split(/[;(]/)[0].trim()}» is not recognised`);
        }
      }
      if (c === '(') depth++;
      else if (c === ')') depth = Math.max(0, depth - 1);
      else if (c === ';' && depth === 0) atPart = true;
      out += c;
      i++;
    }
    // Old values inside parentheses are prose: kept, listed (like 00-general.md) for a hand edit.
    const inParens = [...out.matchAll(/\([^()]*\)/gu)].map((x) => x[0]).filter((x) => OLD_PROSE_RE.test(x));
    for (const x of inParens) miss(where, `«Реліз:» of ${id} names an old release value inside ${x.length > 60 ? `${x.slice(0, 57)}…` : x}; edit it by hand`);
    return line.slice(0, start) + out + line.slice(end);
  };

  /** A tagged source line: an old tag → a key tag over the requirement's views; a key tag stays. */
  const retag = (line, id, views, newViews, where) => {
    const prefix = PREFIX_RE.exec(line)[1];
    const m = TAG_RE.exec(line.slice(prefix.length));
    if (!m) return line;
    const expr = m[1];
    const present = parseTag(expr);
    if (!present) {
      const keyTag = isKeyTag(expr, plan);
      if (keyTag === false || (keyTag === null && OLD_OR_ONLY_RE.test(expr))) miss(where, `tag [${expr}] is not recognised`);
      return line;
    }
    // The slices of the requirement in build order: the old-value ones (to be renamed) and the ones that already carry
    // a key (main-flows) between them. A tag reads over the old family or the key family, so its set is matched by name.
    const all = [...views.map((v) => ({ name: v.release, key: keyOf(id, v.release) })), ...newViews.map((v) => ({ name: v.key, key: v.key }))]
      .sort((a, b) => (a.key && b.key ? plan.index(a.key) - plan.index(b.key) : 0));
    const keys = all.map((v) => v.key);
    const idx = all.map((v, i) => (present.includes(v.name) || (v.key === 'poc' && present.includes('poc')) ? i : -1)).filter((i) => i >= 0);
    if (!idx.length || idx.some((i) => !keys[i])) {
      miss(where, `tag [${expr}] of ${id}: ${idx.length ? 'a slice it names has no map entry' : 'names no slice file of the requirement'}`);
      return line;
    }
    const runs = [];
    for (const i of idx) {
      const last = runs[runs.length - 1];
      if (last && last.end === i - 1) last.end = i;
      else runs.push({ start: i, end: i });
    }
    const tag = runs
      .map(({ start, end }) => (end === all.length - 1 ? keys[start] : start === end ? `${ONLY} ${keys[start]}` : `${keys[start]}${RANGE}${keys[end]}`))
      .join(', ');
    return `${prefix}[${tag}]${line.slice(prefix.length + m[0].length - (m[0].endsWith(' ') ? 1 : 0))}`;
  };

  // Requirement sources and slice files.
  const counts = new Map(plan.keys.map((k) => [k, 0]));
  for (const r of ids.values()) {
    if (!scoped(r.id)) {
      // another module's file: only its references and links to migrated slices follow them
      for (const f of [r.source, ...r.views.map((v) => v.path), ...r.newViews.map((v) => v.path)].filter(Boolean)) {
        const text = fs.readFileSync(path.join(root, f), 'utf8');
        const res = refs(f, text);
        let out = res.out.replace(LINK_RE, (all, lid, fileKey) => {
          const key = keyOf(lid, FILE_KEY_TO_SLICE[fileKey]);
          return key && key !== fileKey ? `${lid}.${key}.md` : all;
        });
        if (out !== text) changes.push({ from: f, to: f, text: out, edits: res.n });
      }
      continue;
    }
    for (const v of r.newViews) counts.set(v.key, counts.get(v.key) + 1);
    // a slice file already named by a key (ANL-01.analytics.md) keeps its name; its references to old slices are rewritten
    const files = [
      ...(r.source ? [{ path: r.source, view: null }] : []),
      ...r.views.map((v) => ({ path: v.path, view: v })),
      ...r.newViews.map((v) => ({ path: v.path, view: null })),
    ];
    for (const f of files) {
      const text = fs.readFileSync(path.join(root, f.path), 'utf8');
      const res = requirementText(f.path, r.id, text, r.views, r.newViews);
      const ownKey = f.view ? keyOf(r.id, f.view.release) : r.newViews.find((v) => v.path === f.path)?.key;
      const own = f.path === r.source ? [] : ownKey ? [ownKey] : [];
      const resolved = f.path === r.source || own.length ? resolveDepends(res.out, r.id, own, f.path) : res.out;
      if (resolved !== res.out) {
        res.n += resolved.split('\n').filter((l, i) => l !== res.out.split('\n')[i]).length;
        res.out = resolved;
      }
      let to = f.path;
      if (f.view) {
        const key = keyOf(r.id, f.view.release);
        if (key) {
          if (f.view.release !== 'PoC') counts.set(key, counts.get(key) + 1);
          to = path.posix.join(path.posix.dirname(f.path), `${r.id}.${key}.md`);
          if (to !== f.path && fs.existsSync(path.join(root, to))) {
            miss(f.path, `${to} already exists; not renamed`);
            to = f.path;
          }
        }
      }
      if (to !== f.path || res.out !== text) changes.push({ from: f.path, to, text: res.out, edits: res.n });
    }
    if (r.fingerprints) {
      const ch = refingerprint(root, r, keyOf, plan, miss);
      if (ch) changes.push(ch);
    }
  }
  for (const r of ids.values()) for (const v of r.views) if (v.release === 'PoC') counts.set('poc', counts.get('poc') + 1);

  // Tests.
  for (const file of scanTests(root)) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const res = refs(file, text);
    if (res.out !== text) changes.push({ from: file, to: file, text: res.out, edits: res.n });
  }

  // Module READMEs: the release cell of a requirement row is the file's «Реліз:» value (structure.mjs readme-release),
  // so it is rewritten the same way. The index README: the release mix of a module is recounted from the migrated
  // main releases, only when the old mix matches the old files (a mix that was already wrong is listed, not fixed).
  const reqAbs = path.join(root, REQ_DIR);
  const folders = fs.existsSync(reqAbs) ? fs.readdirSync(reqAbs, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.isSymbolicLink()).map((e) => e.name).sort() : [];
  /** Main release of a requirement file before and after the migration, by folder. */
  const mains = new Map();
  for (const r of ids.values()) {
    if (!r.source || !scoped(r.id)) continue;
    const folder = r.source.split('/')[2];
    const old = parseReleaseLine(fs.readFileSync(path.join(root, r.source), 'utf8').split('\n'));
    const before = !old ? 'n/a' : old.release ?? 'other';
    const after = !old || !old.release ? before : SLICE_RELEASES.includes(sliceOf(old.release)) ? keyOf(r.id, old.release) ?? null : old.release;
    if (!mains.has(folder)) mains.set(folder, []);
    mains.get(folder).push({ id: r.id, before, after });
  }
  for (const folder of folders) {
    const file = `${REQ_DIR}/${folder}/README.md`;
    const p = path.join(root, file);
    if (!fs.existsSync(p) || fs.lstatSync(p).isSymbolicLink()) continue;
    const text = fs.readFileSync(p, 'utf8');
    let n = 0;
    const out = text
      .split('\n')
      .map((line, i) => {
        const m = README_ROW_RE.exec(line);
        if (!m || !scoped(m[2])) return line;
        const cell = refield(`**Реліз:** ${m[3]}`, m[2], `${file}:${i + 1}`).slice('**Реліз:** '.length);
        if (cell === m[3]) return line;
        n++;
        return `${m[1]}${cell}${m[4]}`;
      })
      .join('\n');
    if (out !== text) changes.push({ from: file, to: file, text: out, edits: n });
  }
  const indexFile = `${REQ_DIR}/README.md`;
  const ip = path.join(root, indexFile);
  if (fs.existsSync(ip) && !fs.lstatSync(ip).isSymbolicLink()) {
    const text = fs.readFileSync(ip, 'utf8');
    let n = 0;
    const out = text
      .split('\n')
      .map((line, i) => {
        const m = INDEX_ROW_RE.exec(line);
        if (!m) return line;
        const files = mains.get(m[2]) ?? [];
        if (scope && !files.length) return line;
        const declared = new Map(m[3].split(',').map((x) => /^\s*(.+?)\s+(\d+)\s*$/.exec(x)).filter(Boolean).map((x) => [x[1], Number(x[2])]));
        const count = (k) => files.reduce((acc, f) => acc.set(f[k], (acc.get(f[k]) ?? 0) + 1), new Map());
        const before = count('before');
        const same = declared.size === before.size && [...before].every(([k, v]) => declared.get(k) === v);
        if (!same) {
          miss(`${indexFile}:${i + 1}`, `release mix of ${m[2]}/ «${m[3]}» does not match its files; recount it by hand`);
          return line;
        }
        if (files.some((f) => f.after === null)) {
          miss(`${indexFile}:${i + 1}`, `release mix of ${m[2]}/: a main release has no map entry; recount it by hand`);
          return line;
        }
        const order = (k) => (plan.keys.includes(k) ? plan.index(k) : plan.keys.length);
        const mix = [...count('after')].sort((a, b) => order(a[0]) - order(b[0])).map(([k, v]) => `${k} ${v}`).join(', ');
        if (mix === m[3]) return line;
        n++;
        return `${m[1]}${mix}${m[4]}`;
      })
      .join('\n');
    if (out !== text) changes.push({ from: indexFile, to: indexFile, text: out, edits: n });
  }

  /**
   * Journeys (docs/ux/journeys): a stage's «*Реліз етапу:* MVP, v1.» and the header row «| Реліз | MVP (…); v1 (…) (сценарії
   * шляху: MVP, v1) |». The key of an old value V = the latest plan key among the V slices of the requirements behind the
   * scenarios «UC-<MOD>-NN · … (V)» (the last column of docs/ux/use-cases/UC-<MOD>.md) of the stage (of the whole journey for the header row): a stage or a journey is whole when
   * its last scenario ships. A value with no scenario of that release (or no map entry) is listed, the line stays.
   */
  const useCaseReqs = new Map();
  const ucDir = path.join(root, 'docs/ux/use-cases');
  if (fs.existsSync(ucDir))
    for (const e of fs.readdirSync(ucDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!e.isFile() || e.isSymbolicLink() || !/^UC-[A-Z0-9]+\.md$/u.test(e.name)) continue;
      for (const l of fs.readFileSync(path.join(ucDir, e.name), 'utf8').split('\n')) {
        const m = USE_CASE_ROW_RE.exec(l);
        if (m) useCaseReqs.set(m[1], m[2].match(/[A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?/gu) ?? []);
      }
    }
  const journeys = (file, text) => {
    const lines = text.split('\n');
    const sections = [];
    let cur = { ucs: [] };
    sections.push(cur);
    const secOf = lines.map((l) => {
      if (/^#{1,6} /u.test(l)) sections.push((cur = { ucs: [] }));
      const m = JOURNEY_UC_RE.exec(l);
      if (m) cur.ucs.push({ id: m[1], old: m[2] });
      return cur;
    });
    const all = sections.flatMap((x) => x.ucs);
    const keyFor = (ucs, old) => {
      const ks = ucs.filter((u) => sliceOf(u.old) === sliceOf(old)).flatMap((u) => (useCaseReqs.get(u.id) ?? []).map((r) => keyOf(r, u.old))).filter((k) => k && plan.keys.includes(k));
      return ks.length ? ks.reduce((a, b) => (plan.index(b) > plan.index(a) ? b : a)) : null;
    };
    const byPlan = (ks) => [...new Set(ks)].sort((a, b) => plan.index(a) - plan.index(b));
    let n = 0;
    const out = lines.map((l, i) => {
      const at = `${file}:${i + 1}`;
      let res = l;
      const st = STAGE_RE.exec(l);
      const hd = HEADER_RE.exec(l);
      if (st) {
        const tokens = st[1].split(',').map((t) => t.trim());
        if (!tokens.some((t) => OLD_PROSE_RE.test(t))) return l;
        const keys = tokens.map((t) => (OLD.includes(t) ? keyFor(secOf[i].ucs, t) : null));
        const bad = tokens.filter((_, j) => !keys[j]);
        if (bad.length) {
          miss(at, `«Реліз етапу:» «${bad.join(', ')}» has no scenario of that release with a map entry in this stage; give it a key by hand`);
          return l;
        }
        res = `*Реліз етапу:* ${byPlan(keys).join(', ')}.`;
      } else if (hd && OLD_PROSE_RE.test(hd[1])) {
        const bad = new Set();
        let value = hd[1].replace(JOURNEY_TOKEN_RE, (t) => {
          const k = keyFor(all, t);
          if (!k) bad.add(t);
          return k ?? t;
        });
        if (bad.size) {
          miss(at, `«| Реліз |» of the journey names ${[...bad].join(', ')}: no scenario of that release with a map entry; give it a key by hand`);
          return l;
        }
        value = value.replace(/\(сценарії шляху: ([^)]*)\)/u, (all2, list) => `(сценарії шляху: ${byPlan(list.split(',').map((x) => x.trim())).join(', ')})`);
        res = `| Реліз | ${value} |`;
      } else if (l.includes('Реліз етапу:') && OLD_PROSE_RE.test(l)) {
        miss(at, '«Реліз етапу:» names an old release value in a form the script does not know; give it a key by hand');
        return l;
      }
      if (res !== l) n++;
      return res;
    });
    return { out: out.join('\n'), n };
  };

  // Current documents outside the requirement files: slice references and links follow the renamed slices; a journey
  // stage's «Реліз етапу:» and the journey header row «| Реліз |» are mapped through the slices of their scenarios (journeys).
  for (const file of scanDocs(root)) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const res = refs(file, text);
    let n = res.n;
    let out = res.out.replace(LINK_RE, (all, lid, fileKey) => {
      const key = keyOf(lid, FILE_KEY_TO_SLICE[fileKey]);
      if (!key && !scoped(lid)) return all;
      if (!key) {
        miss(file, `link ${all} has no map entry`);
        return all;
      }
      if (key === fileKey) return all;
      n++;
      return `${lid}.${key}.md`;
    });
    const jr = scope ? { out, n: 0 } : journeys(file, out);
    n += jr.n;
    out = jr.out;
    if (out !== text) changes.push({ from: file, to: file, text: out, edits: n });
  }

  // 00-general.md: П-rules and the generated release table.
  const gp = path.join(root, GENERAL);
  if (scope) {
    // a scoped run leaves the П-rules and the generated release table to the full run
  } else if (fs.existsSync(gp) && fs.lstatSync(gp).isSymbolicLink()) miss(GENERAL, 'is a symbolic link; skipped');
  else if (fs.existsSync(gp)) {
    const text = fs.readFileSync(gp, 'utf8');
    const res = general(text, map, plan, counts, miss);
    if (res.out !== text) changes.push({ from: GENERAL, to: GENERAL, text: res.out, edits: res.n });
  } else miss(GENERAL, 'not found; the release table is not generated');

  return { changes, unrecognised };
}

/** True when `expr` is a tag of plan keys (`poc`, `лише poc`, `budget…web-mobile`, comma-joined); null when it is not tag-shaped. */
function isKeyTag(expr, plan) {
  const terms = expr.split(',').map((t) => t.trim());
  let shaped = true;
  const ok = terms.every((t) => {
    const m = new RegExp(`^(?:${ONLY} ([a-z][a-z0-9-]*)|([a-z][a-z0-9-]*)(?:${RANGE}([a-z][a-z0-9-]*))?)$`, 'u').exec(t);
    if (!m) {
      shaped = false;
      return false;
    }
    const ks = [m[1], m[2], m[3]].filter(Boolean);
    return ks.every((k) => plan.keys.includes(k)) && (!m[3] || plan.keys.indexOf(m[2]) < plan.keys.indexOf(m[3]));
  });
  return ok ? true : shaped ? false : null;
}

/** A requirement's fingerprints file with its release keys mapped; null when nothing changes. Hashes never change. */
function refingerprint(root, r, keyOf, plan, miss) {
  const text = fs.readFileSync(path.join(root, r.fingerprints), 'utf8');
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    miss(r.fingerprints, `not valid JSON (${e.message})`);
    return null;
  }
  const entries = new Map();
  let n = 0;
  for (const [k, hash] of Object.entries(doc)) {
    const m = FP_KEY_RE.exec(k);
    let nk = k;
    if (!m) miss(r.fingerprints, `key «${k}» is not «<release>/<FR|AC|EC> <n>»`);
    else if (OLD.includes(m[1])) {
      const key = keyOf(r.id, m[1]);
      if (key) nk = `${key}/${m[2]} ${m[3]}`;
      else miss(r.fingerprints, `key «${k}» has no map entry`);
    } else if (!plan.keys.includes(m[1])) miss(r.fingerprints, `key «${k}» names neither an old value nor a plan key`);
    if (entries.has(nk)) throw new Refusal(`${r.fingerprints}: «${k}» and another key both become «${nk}»`);
    if (nk !== k) n++;
    entries.set(nk, hash);
  }
  if (!n) return null;
  const order = (k) => {
    const m = FP_KEY_RE.exec(k);
    if (!m) return [Infinity, 0, 0, k];
    const ri = plan.keys.includes(m[1]) ? plan.index(m[1]) : plan.keys.length + SLICE_RELEASES.indexOf(m[1]);
    return [ri, ['FR', 'AC', 'EC'].indexOf(m[2]), Number(m[3]), k];
  };
  const keys = [...entries.keys()].sort((a, b) => {
    const x = order(a);
    const y = order(b);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || (x[3] < y[3] ? -1 : x[3] > y[3] ? 1 : 0);
  });
  const out = keys.length ? `{\n${keys.map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(entries.get(k))}`).join(',\n')}\n}\n` : '{}\n';
  return { from: r.fingerprints, to: r.fingerprints, text: out, edits: n };
}

/** 00-general.md: old release names in the П-rules (per rule, from the map) and the generated release table. */
function general(text, map, plan, counts, miss) {
  let n = 0;
  const lines = text.split('\n');
  let rule = null;
  for (let i = 0; i < lines.length; i++) {
    const m = RULE_LINE_RE.exec(lines[i]);
    if (m) rule = m[1];
    else if (lines[i].trim() === '' || /^(#|- |<!--)/u.test(lines[i])) rule = null;
    if (!rule) {
      // Old release values outside the П-rules (the old table rows are listed below): listed, not rewritten.
      if (OLD_PROSE_RE.test(lines[i]) && !new RegExp(`^\\| (${OLD_ALT})${NOT_WORD}`, 'u').test(lines[i]))
        miss(`${GENERAL}:${i + 1}`, `names the old release value «${OLD_PROSE_RE.exec(lines[i])[1]}» outside the П-rules; edit it by hand`);
      continue;
    }
    const v = map.rules.get(rule);
    lines[i] = lines[i].replace(RULE_TOKEN_RE, (all) => {
      const key = typeof v === 'string' ? v : v?.[all];
      if (!key) {
        miss(`${GENERAL}:${i + 1}`, `${rule} names ${all}, which ${v ? 'its map entry does not map' : 'has no map entry for the rule'}`);
        return all;
      }
      n++;
      return key;
    });
  }
  let out = lines.join('\n');
  const table = [
    TABLE_BEGIN,
    `Згенеровано скриптом \`node tools/req-check/migrate-releases.mjs\` з \`${RELEASE_PLAN_PATH}\` (номер, ключ, назва, порядок) і карти міграції (зрізів у релізі). Не редагувати.`,
    '',
    '| № | Ключ | Реліз | Зрізів |',
    '| --- | --- | --- | --- |',
    ...plan.keys.map((k, i) => `| ${i + 1} | ${k} | ${plan.names.get(k)} | ${counts.get(k)} |`),
    TABLE_END,
  ].join('\n');
  const b = out.indexOf(TABLE_BEGIN);
  const e = out.indexOf(TABLE_END);
  if (b >= 0 && e > b) out = out.slice(0, b) + table + out.slice(e + TABLE_END.length);
  else {
    const h = out.search(/^### Релізи[ \t]*$/mu);
    if (h < 0) {
      miss(GENERAL, 'no heading «### Релізи» and no release-table markers; the release table is not generated');
      return { out, n };
    }
    const eol = out.indexOf('\n', h);
    out = `${out.slice(0, eol + 1)}\n${table}\n${out.slice(eol + 1)}`;
  }
  // The hand-written table of the old releases under «### Релізи» is the owner's text: listed, not rewritten.
  text.split('\n').forEach((l, i) => {
    if (new RegExp(`^\\| (${OLD_ALT})${NOT_WORD}`, 'u').test(l)) miss(`${GENERAL}:${i + 1}`, `a table row names the old release «${cells(l)[0]}»; edit it by hand`);
  });
  if (out !== text) n++;
  return { out, n };
}

/** Apply a plan: write each changed text, then remove each renamed file's old path. */
export function applyMigration(root, changes) {
  for (const c of changes)
    for (const f of new Set([c.from, c.to])) {
      const p = path.join(root, f);
      if (fs.existsSync(p) && fs.lstatSync(p).isSymbolicLink()) throw new Refusal(`${f} is a symbolic link`);
    }
  for (const c of changes) fs.writeFileSync(path.join(root, c.to), c.text);
  for (const c of changes) if (c.to !== c.from) fs.rmSync(path.join(root, c.from));
}

/** The CLI. Exit 0: planned (dry run) or applied; 2: refused or bad arguments (nothing written). */
export function main(argv, { log = console.log, err = console.error } = {}) {
  const args = { root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'), map: null, write: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--write') args.write = true;
    else if (a === '--modules') args.modules = (argv[++i] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    else if (a === '--reresolve-weak') args.reresolve = 'weak';
    else if (a === '--map' || a === '--root') args[a.slice(2)] = argv[++i];
    else {
      err(`migrate-releases: unknown argument «${a}» (usage: --map <map.json> [--root <dir>] [--modules ACC,BUD] [--reresolve-weak] [--write])`);
      return 2;
    }
  }
  if (args.modules && !args.modules.length) {
    err('migrate-releases: --modules needs module prefixes, e.g. --modules ACC,BUD');
    return 2;
  }
  if (!args.map) {
    err('migrate-releases: --map <map.json> is required');
    return 2;
  }
  if (!args.root) {
    err('migrate-releases: --root needs a directory (usage: --map <map.json> [--root <dir>] [--write])');
    return 2;
  }
  try {
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(args.map, 'utf8'));
    } catch (e) {
      throw new Refusal(`the map ${args.map}: ${e.message}`);
    }
    const root = path.resolve(args.root);
    const { changes, unrecognised } = planMigration(root, doc, { modules: args.modules, reresolve: args.reresolve });
    log(args.write ? 'Release migration (applied):' : 'Release migration (dry run; --write applies it):');
    for (const c of changes) log(c.to !== c.from ? `- rename ${c.from} → ${path.posix.basename(c.to)}${c.edits ? ` (${c.edits} edits)` : ''}` : `- edit ${c.from} (${c.edits} edits)`);
    log(`${changes.length} files${changes.length ? '' : ': nothing to change'}.`);
    log(`Not recognised: ${unrecognised.length}`);
    for (const u of unrecognised) log(`- ${u}`);
    if (args.write) applyMigration(root, changes);
    return 0;
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    err(`migrate-releases: refused, nothing written: ${e.message}`);
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
