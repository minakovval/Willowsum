// Builds the level files for the new «Дашборд розробки» page (D1). Input: the published state.json only (Д-1: no session
// logs). Usage: node tools/progress-dashboard/levels.mjs --state state.json --prev-dir <published dir> --out-dir <dir>
//   [--thresholds thresholds.json] [--now <iso>] [--journal token-report.jsonl] [--facts github-facts.jsonl] [--directions directions.json] [--prices prices.json]
//   [--changed changed.json] [--change-log change-log.jsonl] [--main-check main-check.jsonl] [--snapshots limit-snapshots.jsonl] (D5)
// A failed build keeps the previous files with ok:false (Д-4); the files are checked for the public place (Д-57) before they are written.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyCorrections, costOf, leadView } from '../token-report/records.mjs';
import { parseLog } from '../pr-rules/lib/process-changes.mjs';
import { cloudBlock, reviewBlocks } from './levels-d7.mjs';
import { processTrustBlocks, loadProcessThresholds } from './levels-d5.mjs';
import { FILES, breakdownData, loadBreakdownThresholds, weeklyData, buildLevels, buildOrFallback, sourceAges, todayBlocks, loadTodayThresholds, loadThresholds, loadWeekThresholds, assertPublic } from './levels-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const outDir = arg('out-dir'), prevDir = arg('prev-dir');
if (!outDir) { console.error('usage: levels.mjs --state <state.json> --out-dir <dir> [--prev-dir <dir>]'); process.exit(2); }
const th = loadThresholds(readFileSync(arg('thresholds') ?? join(HERE, 'thresholds.json'), 'utf8'));
const now = new Date(arg('now') ?? Date.now());
const REPO = join(HERE, '..', '..');
const journalPath = arg('journal') ?? join(REPO, 'docs', 'metrics', 'token-report.jsonl');
// D4: JSON lines of the journal and of the A6 facts; a missing file is an empty list (the blocks then say «немає даних»), a broken line is skipped.
const lines = (p) => (p && existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }) : []);
// A missing file is null here (D3: no resources block) and an empty list for D4; a broken or null line is skipped.
const readLines = (p) => (existsSync(p) ? lines(p).filter((r) => r && typeof r === 'object') : null);
const snapPath = arg('snapshots') ?? join(REPO, 'docs', 'metrics', 'limit-snapshots.jsonl');
const read = (p) => (p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : undefined);
const prev = prevDir ? Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, read(join(prevDir, f))]).filter(([, v]) => v)) : {};

const r = buildOrFallback(() => {
  const state = JSON.parse(readFileSync(arg('state'), 'utf8'));
  // D3: the resource data come from the public journal and the directory of directions (numbers only, never a session log)
  const journal = readLines(journalPath);
  const dirsFile = JSON.parse(readFileSync(arg('directions') ?? join(REPO, 'docs', 'process', 'directions.json'), 'utf8'));
  const { resources, week } = weeklyData({ now, th, wth: loadWeekThresholds(readFileSync(arg('thresholds') ?? join(HERE, 'thresholds.json'), 'utf8')),
    records: journal ? leadView(applyCorrections(journal)) : null, journal: lines(arg('journal')), facts: lines(arg('facts')), dirsFile,
    prices: JSON.parse(readFileSync(arg('prices') ?? join(REPO, 'tools', 'token-report', 'prices.json'), 'utf8')), costOf });
  // D5: process changes (A8 log), the daily-check lines, the limit snapshots and the volume of the rule files; a missing file is «немає даних».
  const raw = readFileSync(arg('thresholds') ?? join(HERE, 'thresholds.json'), 'utf8'), at = { github: state.asOf, limit: state.limit?.snapshot?.at };
  const logPath = arg('change-log') ?? join(REPO, 'docs', 'process', 'change-log.jsonl');
  const cfg = JSON.parse(readFileSync(join(REPO, 'tools', 'token-report', 'completeness.config.json'), 'utf8'));
  const rulesChars = cfg.rulesFiles.reduce((s, f) => s + (existsSync(join(REPO, f)) ? [...readFileSync(join(REPO, f), 'utf8')].length : 0), 0);
  // ПРЛ-18: the JSON of `req-check --changed-since`; a missing or broken file is «немає даних» for this block only.
  let changed;
  try { changed = read(arg('changed') ?? join(dirname(arg('state')), 'changed.json')); } catch { changed = undefined; }
  const d5 = processTrustBlocks({ now, changed, th: loadWeekThresholds(raw), pth: loadProcessThresholds(raw), changeLog: existsSync(logPath) ? parseLog(readFileSync(logPath, 'utf8')) : null,
    journal: [...(journal ?? []), ...lines(arg('main-check'))], facts: lines(arg('facts')), state, snapshots: existsSync(snapPath) ? lines(snapPath) : null, rulesChars,
    sources: sourceAges(at, now, th), weekBlocks: week });
  // D6: the «Розбір» breakdown from the same records, the A6 facts and the thresholds file; `--history` is an optional list of indicator values.
  const breakdown = breakdownData({ now, th, bth: loadBreakdownThresholds(raw), records: journal ? leadView(applyCorrections(journal)) : null, facts: lines(arg('facts')), dirsFile, history: lines(arg('history')) });
  // D2: the five blocks of «Сьогодні» come from state.json and the A7 daily lines of the journal (a missing journal: «немає даних»)
  const today = todayBlocks({ now, state, journal, ages: sourceAges(at, now, th), tth: loadTodayThresholds(raw) });
  // D7 (В3): «Хмара» is one line among the releases: right after the last d28 row, at the end only when there is none.
  const wk = [...week, ...d5], last = wk.findLastIndex((b) => /^d28-/u.test(b?.id ?? ''));
  wk.splice(last < 0 ? wk.length : last + 1, 0, cloudBlock(state));
  return buildLevels({ now, th, resources, breakdown, at, blocks: { week: wk, today, review: reviewBlocks(state) } });
}, prev, now, th);
if (!r.files.meta) { console.error('no previous files and the build failed'); process.exit(1); }
assertPublic(r.files);
mkdirSync(outDir, { recursive: true });
for (const [k, f] of Object.entries(FILES)) if (r.files[k]) writeFileSync(join(outDir, f), `${JSON.stringify(r.files[k], null, 2)}\n`);
console.log(r.ok ? 'level files built' : 'build failed: the previous files kept, marked ok:false');
