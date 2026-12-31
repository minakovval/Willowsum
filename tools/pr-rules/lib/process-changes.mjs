// АН-11 (docs/plans/release-dev-analytics.md, row A8): the process change log with an expectation.
// `docs/process/change-log.jsonl`, one JSON object per line. An event:
//   {"id":"PC-2026-12-17-1","date":"2026-12-17","change":"what changed","effect":"expected effect",
//    "metric":"how it is measured","checkOn":"2027-01-17","pr":1880}      (`pr` is optional)
// A closing line for an event: {"check":"PC-2026-12-17-1","date":"2027-01-17","result":"what the metric showed"}
// Pure functions: the PR check of the lines a PR adds (`processChangeProblems`, run by the description check and
// `local`) and the daily check of the whole log (`logFindings`). No network. Neither asks for a new event nor
// reminds of a `checkOn` date (owner decision 2026-12-30).

export const LOG_FILE = 'docs/process/change-log.jsonl';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LINE = 4000;
const MAX_LINES = 20000;

const validDate = (s) => typeof s === 'string' && DATE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const text = (v) => typeof v === 'string' && v.trim() !== '';

/** Problems of one parsed line (empty: it is a valid event or closing line). */
export function lineProblems(obj) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return ['the line is not a JSON object'];
  const out = [];
  if ('check' in obj) {
    if (!text(obj.check)) out.push('«check» must name an event id');
    if (!validDate(obj.date)) out.push('«date» must be YYYY-MM-DD');
    if (!text(obj.result)) out.push('«result» is empty: say what the metric showed');
    return out;
  }
  if (!text(obj.id)) out.push('«id» is missing');
  if (!validDate(obj.date)) out.push('«date» must be YYYY-MM-DD');
  if (!text(obj.change)) out.push('«change» is empty: say what changed in the process');
  if (!text(obj.effect)) out.push('«effect» is empty: say the expected effect');
  if (!text(obj.metric)) out.push('«metric» is empty: say how the effect is measured');
  if (!validDate(obj.checkOn)) out.push('«checkOn» must be a date YYYY-MM-DD');
  else if (validDate(obj.date) && obj.checkOn <= obj.date) out.push('«checkOn» must be later than «date»');
  if ('pr' in obj && !(Number.isInteger(obj.pr) && obj.pr > 0)) out.push('«pr» must be a positive integer');
  return out;
}

/** Parse the whole log: `{ events, checks, errors }` (errors: `{ line, message }`). */
export function parseLog(content) {
  const events = [];
  const checks = [];
  const errors = [];
  const lines = String(content ?? '').split('\n').slice(0, MAX_LINES);
  const seen = new Map();
  lines.forEach((raw, i) => {
    if (raw.trim() === '') return;
    let obj;
    try {
      if (raw.length > MAX_LINE) throw new Error('line too long');
      obj = JSON.parse(raw);
    } catch {
      errors.push({ line: i + 1, message: 'not valid JSON' });
      return;
    }
    const bad = lineProblems(obj);
    if (bad.length) errors.push({ line: i + 1, message: bad.join('; ') });
    else if (obj.check === undefined && seen.has(obj.id)) errors.push({ line: i + 1, message: `«id» repeats line ${seen.get(obj.id)}` });
    else {
      if (obj.check === undefined) seen.set(obj.id, i + 1);
      (obj.check !== undefined ? checks : events).push(obj);
    }
  });
  return { events, checks, errors };
}

/** Lines of the log's patch with one prefix: '+' added, '-' removed, ' ' context. */
function patchLines(file, prefix) {
  return String(file.patch ?? '')
    .split('\n')
    .filter((l) => l.startsWith(prefix) && !l.startsWith(`${prefix}${prefix}${prefix} `))
    .map((l) => l.slice(1))
    .filter((l) => l.trim() !== '');
}
const addedLines = (file) => patchLines(file, '+');

/**
 * Problems of a PR's change to the log: it removes, renames or rewrites lines, or a line it adds is invalid.
 * @returns {string[]}
 */
export function processChangeProblems(files, { truncated = false } = {}) {
  const problems = [];
  // The log is append-only: removing or renaming it, or changing or removing a line, would drop or rewrite an event.
  const gone = (files ?? []).some(
    (f) => (f.filename === LOG_FILE && f.status === 'removed') || (f.previous_filename === LOG_FILE && f.filename !== LOG_FILE),
  );
  if (gone) problems.push(`${LOG_FILE} is append-only: the PR removes or renames it.`);
  const logFile = gone ? undefined : (files ?? []).find((f) => f.filename === LOG_FILE);
  if (!logFile) {
    if (truncated && !gone) problems.push(`${LOG_FILE}: the file list is truncated, so the append-only rule cannot be checked.`);
    return problems;
  }
  // GitHub omits the patch of a binary or very large file (`git diff` prints no hunk): a rewrite would be invisible.
  if (!/^@@/m.test(logFile.patch ?? '')) problems.push(`${LOG_FILE}: the patch cannot be read, so the append-only rule cannot be checked.`);
  const removed = patchLines(logFile, '-');
  if (removed.length) problems.push(`${LOG_FILE} is append-only: the PR changes or removes ${removed.length} existing line(s); add new lines instead.`);
  for (const [i, line] of addedLines(logFile).entries()) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      problems.push(`${LOG_FILE}: added line ${i + 1} is not valid JSON.`);
      continue;
    }
    const bad = lineProblems(obj);
    if (bad.length) problems.push(`${LOG_FILE}: added line ${i + 1}: ${bad.join('; ')}.`);
  }
  return problems;
}

/** Daily-check findings for an unreadable or broken log (same shape as `evaluate` findings). */
export function logFindings(content) {
  if (typeof content !== 'string') {
    return [{ severity: 'violation', rule: 'АН-11', subject: LOG_FILE, message: 'журнал не вдалося прочитати: його не перевірено' }];
  }
  return parseLog(content).errors.map((err) => ({ severity: 'violation', rule: 'АН-11', subject: LOG_FILE, message: `рядок ${err.line}: ${err.message}` }));
}

/** The log's text, or null when it cannot be read (the daily check reports that: fail closed). */
export function readLog(root, fs, path) {
  try {
    return fs.readFileSync(path.join(root, LOG_FILE), 'utf8');
  } catch {
    return null;
  }
}
