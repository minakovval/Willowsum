#!/usr/bin/env node
// History of the progress page (PRC-02, owner decision 2026-11-28,
// docs/decisions/log/2026-11-28-owner-dashboard-token-efficiency.md): one point per merge to main. The page's «Ціна
// пункту вимоги» takes the items a PR adds from the growth of the distinct count at its merge commit.
//
// Schema 2 (owner decision 2026-12-03, docs/decisions/log/2026-12-03-owner-sp-standard-and-tracking.md, «Сирі дані»):
//   point = [commit, time UTC, PR, distinct covered, PoC covered, PoC total, ext]
//     The first six fields are those of schema 1, so a schema-1 reader still works. ext (absent on points written by
//     schema 1) = { scope: {release: items in scope}, covered: {release: items covered}, untestable: {release:
//     {D1…D4: n}}, keys: [«<ID>:<fingerprint>» first covered at this commit], baseline: true when `keys` lists every
//     covered item because no earlier point had keys }. Scope (items to test, «не тестується» excluded) is kept apart
//     from coverage; the stable item key is the requirement ID and the item's text fingerprint (req-check), so a
//     renumbered or moved item keeps its key and a reworded one gets a new key.
//   scopeChanges = [{commit, at, pr, release, delta, reason}]: every change of a release's scope between two points,
//     apart from the progress; reason: untestable (the «не тестується» count moved by the same number the other way),
//     move (another release changed the other way in the same commit), requirements (otherwise), unknown (a schema-1
//     point, which has no «не тестується» counter and only the PoC release).
// A schema-1 file (the seed, or a published history.json of before) is read as schema 2; the output is always schema 2.
//
//   node tools/progress-dashboard/history.mjs --seed history-seed.json [--prev published-history.json]
//     --coverage coverage.json --subject "<commit subject>" --at <ISO time> --out history.json
//
// The output is the seed's points, then the points of --prev after the seed's last commit, then this commit's point,
// once per commit. A missing or broken --prev is skipped with a warning (the points after the seed are then lost, the
// page still works). Run by .github/workflows/progress-dashboard.yml in the read-only job `build`; no network.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
// Every release req-check --coverage-json may emit (it iterates this list, in build order): the old slice releases, then
// the release keys of docs/plans/releases.md other than `poc` (the model names it «PoC»); #1020 brought `analytics`.
import { MODEL_RELEASES } from '../req-check/lib/config.mjs';
import { UNTESTABLE_TYPES } from '../req-check/lib/items.mjs';

export class UsageError extends Error {}

export const SCHEMA = 2;
export const REASONS = ['untestable', 'move', 'requirements', 'unknown'];
const SHA = /^[0-9a-f]{8}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const KEY = /^[A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?:[0-9a-f]{16}$/;
const isCount = (v) => Number.isInteger(v) && v >= 0;
const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
/** {release: count}, releases of req-check only (MODEL_RELEASES). */
const isCounts = (o) => isObj(o) && Object.keys(o).every((r) => MODEL_RELEASES.includes(r) && isCount(o[r]));
const isByType = (o) => isObj(o) && Object.keys(o).every((t) => UNTESTABLE_TYPES.includes(t) && isCount(o[t]));
const sum = (o) => Object.values(o || {}).reduce((a, n) => a + n, 0);

/** The schema-2 extension of a point; see the header. */
export function isExt(x) {
  if (!isObj(x) || Object.keys(x).some((k) => !['scope', 'covered', 'untestable', 'keys', 'baseline'].includes(k))) return false;
  if (!isCounts(x.scope) || !isCounts(x.covered) || !isObj(x.untestable)) return false;
  if (Object.keys(x.covered).some((r) => !own(x.scope, r) || x.covered[r] > x.scope[r])) return false;
  if (Object.keys(x.untestable).some((r) => !MODEL_RELEASES.includes(r) || !isByType(x.untestable[r]))) return false;
  if (x.keys !== undefined && !(Array.isArray(x.keys) && x.keys.every((k) => typeof k === 'string' && KEY.test(k)) && new Set(x.keys).size === x.keys.length)) return false;
  if (x.baseline !== undefined && (x.baseline !== true || x.keys === undefined)) return false;
  return true;
}

/** A point is [commit (8 hex), ISO time, PR number or null, distinct covered, PoC covered, PoC total] and, from schema 2, ext. */
export function isPoint(p) {
  return Array.isArray(p) && (p.length === 6 || (p.length === 7 && isExt(p[6]))) && SHA.test(p[0]) && typeof p[1] === 'string' && ISO.test(p[1]) && !Number.isNaN(Date.parse(p[1]))
    && (p[2] === null || isCount(p[2])) && isCount(p[3]) && isCount(p[4]) && isCount(p[5]) && p[4] <= p[5];
}

/** A history file of schema 1 or 2, read as schema 2: a schema-1 point is a schema-2 point without ext. */
export function load(j, what) {
  if (!j || (j.schema !== 1 && j.schema !== SCHEMA) || !Array.isArray(j.points)) throw new UsageError(`${what}: not a history file (schema 1 or 2, points)`);
  const bad = j.points.findIndex((p) => !isPoint(p));
  if (bad >= 0) throw new UsageError(`${what}: point ${bad} is not [commit, time, PR, covered, PoC covered, PoC total, ext?]`);
  return { ...j, schema: SCHEMA };
}

/** The PR number of a squash-merge subject «Title (#123)», else null. */
export function prOf(subject) {
  const m = /\(#(\d+)\)\s*$/.exec(subject || '');
  return m ? Number(m[1]) : null;
}

/**
 * This commit's point from coverage.json (req-check --coverage-json: `distinct`, `releases`, `untestable` and
 * `itemKeys`). `keys` here is every covered key; merge() keeps only the new ones. Without `itemKeys` (an older
 * req-check) the point has no keys: unknown, not none.
 */
export function pointOf(coverage, { subject, at }) {
  const releases = coverage?.releases || [];
  const poc = releases.find((r) => r.release === 'PoC');
  if (!coverage || !SHA.test(String(coverage.sha || '').slice(0, 8)) || !isCount(coverage.distinct?.covered) || !poc) {
    throw new UsageError('coverage: needs sha, distinct.covered and the PoC release');
  }
  const ext = { scope: {}, covered: {}, untestable: {} };
  for (const r of releases) {
    if (!MODEL_RELEASES.includes(r.release) || !isCount(r.items?.total) || !isCount(r.items?.covered)) throw new UsageError(`coverage: bad release ${JSON.stringify(r.release)}`);
    ext.scope[r.release] = r.items.total;
    ext.covered[r.release] = r.items.covered;
  }
  for (const u of coverage.untestable || []) {
    if (!MODEL_RELEASES.includes(u?.release) || !isByType(u.byType)) throw new UsageError(`coverage: bad «не тестується» counter ${JSON.stringify(u?.release)}`);
    if (sum(u.byType) > 0) ext.untestable[u.release] = Object.fromEntries(UNTESTABLE_TYPES.filter((t) => own(u.byType, t)).map((t) => [t, u.byType[t]]));
  }
  if (coverage.itemKeys !== undefined) {
    if (!Array.isArray(coverage.itemKeys)) throw new UsageError('coverage: itemKeys is not a list');
    ext.keys = [...new Set(coverage.itemKeys)].sort();
  }
  const p = [coverage.sha.slice(0, 8), new Date(at).toISOString().replace('.000Z', 'Z'), prOf(subject), coverage.distinct.covered, poc.items.covered, poc.items.total, ext];
  if (!isPoint(p)) throw new UsageError(`coverage: bad point ${JSON.stringify(p.slice(0, 6))}`);
  return p;
}

/** Scope by release of a point: ext.scope, or the PoC total of a schema-1 point. */
const scopeOf = (p) => (p[6] ? p[6].scope : { PoC: p[5] });
/** «Не тестується» total by release, or null for a schema-1 point (no counter then). */
const untestableOf = (p) => (p[6] ? Object.fromEntries(Object.entries(p[6].untestable).map(([r, t]) => [r, sum(t)])) : null);

/** Scope changes between consecutive points, kept apart from the progress (reasons: see the header). */
export function scopeChanges(points) {
  const out = [];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const [sa, sb] = [scopeOf(a), scopeOf(b)];
    const [ua, ub] = [untestableOf(a), untestableOf(b)];
    const deltas = MODEL_RELEASES.filter((r) => own(sa, r) && own(sb, r) && sb[r] !== sa[r]).map((r) => [r, sb[r] - sa[r]]);
    for (const [release, delta] of deltas) {
      let reason;
      if (ua && ub && (ub[release] ?? 0) - (ua[release] ?? 0) === -delta) reason = 'untestable';
      else if (deltas.some(([r, d]) => r !== release && Math.sign(d) === -Math.sign(delta))) reason = 'move';
      else reason = ua && ub ? 'requirements' : 'unknown';
      out.push({ commit: b[0], at: b[1], pr: b[2], release, delta, reason });
    }
  }
  return out;
}

/** True for a well-formed scopeChanges entry (the page reads the published file, which is untrusted). */
export function isScopeChange(c) {
  return isObj(c) && SHA.test(c.commit) && typeof c.at === 'string' && ISO.test(c.at) && (c.pr === null || isCount(c.pr))
    && MODEL_RELEASES.includes(c.release) && Number.isInteger(c.delta) && c.delta !== 0 && REASONS.includes(c.reason);
}

/**
 * Seed points, then --prev points after the seed's last commit, then `point`; each commit once. `point`'s keys become
 * the keys first covered at it: all its keys minus those of the points before; when no point before has keys, all of
 * them, marked `baseline`. The scope changes are derived from the merged points.
 */
export function merge(seed, prev, point) {
  const points = seed.points.slice();
  const seen = new Set(points.map((p) => p[0]));
  if (prev) {
    const i = prev.points.findIndex((p) => p[0] === points[points.length - 1]?.[0]);
    for (const p of i >= 0 ? prev.points.slice(i + 1) : []) if (!seen.has(p[0])) { points.push(p); seen.add(p[0]); }
  }
  if (!seen.has(point[0])) {
    const ext = point[6] ? { ...point[6] } : null;
    if (ext?.keys) {
      const known = new Set();
      let any = false;
      for (const p of points) if (p[6]?.keys) { any = true; for (const k of p[6].keys) known.add(k); }
      if (any) { ext.keys = ext.keys.filter((k) => !known.has(k)); delete ext.baseline; } else ext.baseline = true;
    }
    points.push(ext ? [...point.slice(0, 6), ext] : point.slice(0, 6));
  }
  return { schema: SCHEMA, generatedAt: point[1], umbrella: seed.umbrella || {}, corrections: seed.corrections || [], points, scopeChanges: scopeChanges(points) };
}

export function main(argv, io = { warn: (m) => console.error(m) }) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i].replace(/^--/, '');
    if (!['seed', 'prev', 'coverage', 'subject', 'at', 'out'].includes(k) || argv[i + 1] == null) throw new UsageError(`unknown or empty option ${argv[i]}`);
    opts[k] = argv[i + 1];
  }
  for (const k of ['seed', 'coverage', 'subject', 'at', 'out']) if (!opts[k]) throw new UsageError(`--${k} is required`);
  if (Number.isNaN(Date.parse(opts.at))) throw new UsageError('--at: not a time');
  const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const seed = load(read(opts.seed), 'seed');
  let prev = null;
  if (opts.prev) {
    try { prev = load(read(opts.prev), 'prev'); } catch (e) { io.warn(`history: published history skipped (${e.message})`); }
  }
  const out = merge(seed, prev, pointOf(read(opts.coverage), opts));
  fs.writeFileSync(opts.out, JSON.stringify(out) + '\n');
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const out = main(process.argv.slice(2));
    const last = out.points[out.points.length - 1];
    console.log(`history: schema ${out.schema}, ${out.points.length} points, last ${last.slice(0, 6).join(' ')}, ${last[6]?.keys?.length ?? 0} new keys, ${out.scopeChanges.length} scope changes`);
  } catch (e) {
    console.error(`history: ${e.message}`);
    process.exit(1);
  }
}
