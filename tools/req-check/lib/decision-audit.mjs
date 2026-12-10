// Audit of the decision log (PRC-02): a log file added or changed in a PR that records an owner decision
// and names a requirement must carry the decision into the requirement text in the same PR, or say why not.
// Only the files of the PR diff are read; history is never audited.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ID_LIKE_RE } from './config.mjs';

const LOG_DIR = 'docs/decisions/log/';
const FOLLOW_UP_RE = /(?<![\w&])#\d+\b/;
const NO_CHANGE_RE = /без\s+змін\s+вимоги/i;

/** Split a log file into entries: a «- » bullet starts one, a blank line ends one. */
function entries(text) {
  const out = [];
  let cur = null;
  for (const line of text.split('\n')) {
    if (/^\s*[-*] /.test(line) || /^#/.test(line)) { cur = [line]; out.push(cur); }
    else if (line.trim() === '') cur = null;
    else if (cur) cur.push(line);
    else { cur = [line]; out.push(cur); }
  }
  return out.map((l) => l.join('\n'));
}

/**
 * @param {{logs: {path: string, text: string}[], changed: Set<string>, sources: Record<string,string>}} p
 *   logs — decision-log files added or changed in the PR; changed — all paths changed in the PR;
 *   sources — requirement ID → its source file (repo-relative).
 * @returns {string[]} one message per (log file, requirement) that was lost
 */
export function auditDecisions({ logs, changed, sources }) {
  const out = [];
  for (const log of logs) {
    const seen = new Set();
    for (const entry of entries(log.text)) {
      if (!entry.includes('Рішення власника')) continue;
      if (FOLLOW_UP_RE.test(entry) || NO_CHANGE_RE.test(entry)) continue;
      for (const m of entry.matchAll(ID_LIKE_RE)) {
        const id = `${m[1]}-${m[2]}${m[3] || ''}`;
        const src = sources[id];
        if (!src || seen.has(id) || changed.has(src)) continue;
        seen.add(id);
        out.push(
          `${log.path}: «Рішення власника» names ${id}, but ${src} is not changed in this PR / рішення називає ${id}, а ${src} у цьому PR не змінено: ` +
            'змініть вимогу, додайте посилання на follow-up (#N) або напишіть «без змін вимоги».',
        );
      }
    }
  }
  return out;
}

export function parseDecisionArgs(argv) {
  const i = argv.indexOf('--check-decisions');
  return { base: i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : 'origin/main' };
}

/** Requirement ID → source file under docs/requirements (views and READMEs excluded). */
export function sourceMap(root) {
  const map = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const m = /^([A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?)\.md$/.exec(e.name);
        if (m) map[m[1]] = path.relative(root, p).split(path.sep).join('/');
      }
    }
  };
  walk(path.join(root, 'docs/requirements'));
  return map;
}

/** Run against a git checkout: the diff is `<base>...HEAD`. Returns violation messages. */
export function checkDecisions(root, base) {
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' });
  const changed = git('diff', '--name-only', '--diff-filter=ACMR', `${base}...HEAD`).split('\n').filter(Boolean);
  const logs = changed
    .filter((f) => f.startsWith(LOG_DIR) && f.endsWith('.md'))
    .map((f) => ({ path: f, text: fs.readFileSync(path.join(root, f), 'utf8') }));
  return auditDecisions({ logs, changed: new Set(changed), sources: sourceMap(root) });
}
