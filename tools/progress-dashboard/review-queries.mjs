// АН-14 (A12): one command prints the five weekly tables of the reviewer (directions, quality, time, violations, completeness)
// and a sample of records for the manual check. Same functions as the dashboard (Д-6); public numbers only.
// Usage: node tools/progress-dashboard/review-queries.mjs [--week <YYYY-MM-DD start>] [--now <iso>]  (run from the repository root)
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyCorrections, costOf, leadView, parseRecords } from '../token-report/records.mjs';
import { mergedFromLog, rulesVolume, completenessThresholds } from '../token-report/completeness.mjs';
import { loadThresholds, loadWeekThresholds } from './levels-lib.mjs';
import { reviewTables, sampleRecords, renderReview, loadSampleSize, weekNow } from './review-queries-lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), REPO = join(HERE, '..', '..');
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const text = (rel) => (existsSync(join(REPO, rel)) ? readFileSync(join(REPO, rel), 'utf8') : null);

try {
  const raw = readFileSync(join(HERE, 'thresholds.json'), 'utf8');
  const th = loadThresholds(raw), wth = loadWeekThresholds(raw), size = loadSampleSize(raw);
  const now = arg('week') ? weekNow(arg('week'), wth) : new Date(arg('now') ?? Date.now());
  const journalText = text('docs/metrics/token-report.jsonl') ?? '';
  const journal = parseRecords(journalText, 'token-report.jsonl', { raw: true });
  const facts = (text('docs/metrics/github-facts.jsonl') ?? '').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } });
  const prices = JSON.parse(text('tools/token-report/prices.json'));
  // АН-12 (A10): the thresholds of the check come from thresholds.json, the rule start PRs and lists from the config.
  const config = { ...JSON.parse(text('tools/token-report/completeness.config.json')), ...completenessThresholds(raw) };
  const input = { now, th, wth, records: leadView(applyCorrections(journal)), journal, facts, costOf, prices,
    dirsFile: JSON.parse(text('docs/process/directions.json')),
    completeness: { today: now.toISOString().slice(0, 10), config, prices, registerText: text('docs/plans/owner-questions-later.md') ?? '',
      merged: mergedFromLog(execFileSync('git', ['log', '--format=%ct%x09%s'], { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 28 })),
      rulesChars: rulesVolume(config, text) } };
  process.stdout.write(`${renderReview(reviewTables(input), sampleRecords({ now, wth, journal, facts, n: size }), size)}\n`);
} catch (e) {
  console.error(`review-queries: ${e.message}`);
  process.exit(1);
}
