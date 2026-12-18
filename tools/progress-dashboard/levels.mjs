// Builds the level files for the new «Дашборд розробки» page (D1). Input: the published state.json only (Д-1: no session
// logs). Usage: node tools/progress-dashboard/levels.mjs --state state.json --prev-dir <published dir> --out-dir <dir>
//   [--thresholds thresholds.json] [--now <iso>] [--journal token-report.jsonl] [--facts github-facts.jsonl]
// A failed build keeps the previous files with ok:false (Д-4); the files are checked for the public place (Д-57) before they are written.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILES, buildLevels, buildOrFallback, loadThresholds, loadWeekThresholds, weekQualityBlocks, assertPublic } from './levels-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const outDir = arg('out-dir'), prevDir = arg('prev-dir');
if (!outDir) { console.error('usage: levels.mjs --state <state.json> --out-dir <dir> [--prev-dir <dir>]'); process.exit(2); }
const th = loadThresholds(readFileSync(arg('thresholds') ?? join(HERE, 'thresholds.json'), 'utf8'));
const now = new Date(arg('now') ?? Date.now());
const read = (p) => (p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : undefined);
// D4: JSON lines of the journal and of the A6 facts; a missing file is an empty list (the blocks then say «немає даних»), a broken line is skipped.
const lines = (p) => (p && existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }) : []);
const prev = prevDir ? Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, read(join(prevDir, f))]).filter(([, v]) => v)) : {};

const r = buildOrFallback(() => {
  const state = JSON.parse(readFileSync(arg('state'), 'utf8'));
  const dirs = JSON.parse(readFileSync(join(HERE, '..', '..', 'docs', 'process', 'directions.json'), 'utf8'));
  const week = weekQualityBlocks({ now, th: loadWeekThresholds(readFileSync(arg('thresholds') ?? join(HERE, 'thresholds.json'), 'utf8')),
    journal: lines(arg('journal')), facts: lines(arg('facts')), directions: Object.fromEntries(dirs.directions.map((d) => [d.name, d.group])) });
  return buildLevels({ now, th, at: { github: state.asOf, limit: state.limit?.snapshot?.at }, blocks: { week } });
}, prev, now, th);
if (!r.files.meta) { console.error('no previous files and the build failed'); process.exit(1); }
assertPublic(r.files);
mkdirSync(outDir, { recursive: true });
for (const [k, f] of Object.entries(FILES)) if (r.files[k]) writeFileSync(join(outDir, f), `${JSON.stringify(r.files[k], null, 2)}\n`);
console.log(r.ok ? 'level files built' : 'build failed: the previous files kept, marked ok:false');
