// АН-11 (docs/plans/release-dev-analytics.md, row A8): the process change log with an expectation.
// `docs/process/change-log.jsonl`, one JSON object per line. An event:
//   {"id":"PC-2026-12-17-1","date":"2026-12-17","change":"what changed","effect":"expected effect",
//    "metric":"how it is measured","checkOn":"2027-01-17","pr":1880}      (`pr` is optional)
// A closing line for an event once its date has come:
//   {"check":"PC-2026-12-17-1","date":"2027-01-17","result":"what the metric showed"}
// Pure functions: the PR check (`processChangeProblems`, run by the description check and `local`) and the
// reminder (`dueEvents`, run by the daily check). No network, no clock (the caller passes `today`).

export const LOG_FILE = 'docs/process/change-log.jsonl';
/** Files whose change is a process change: a PR that changes one needs a new event. The log itself does not count. */
const PROCESS_FILE = /^(?:AGENTS\.md|\.claude\/|docs\/process\/)/;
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
    else (obj.check !== undefined ? checks : events).push(obj);
  });
  return { events, checks, errors };
}

/** Does this PR change the process? Files as the API lists them; the log file alone does not count. */
export function processFiles(files) {
  return (files ?? [])
    .flatMap((f) => [f.filename, f.previous_filename])
    .filter((n) => typeof n === 'string' && n !== LOG_FILE && PROCESS_FILE.test(n));
}

/** Lines the PR adds to the log, read from its patch. */
function addedLines(file) {
  return String(file.patch ?? '')
    .split('\n')
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .map((l) => l.slice(1))
    .filter((l) => l.trim() !== '');
}

/**
 * Problems of a PR: it changes `AGENTS.md`, `.claude/` or `docs/process/` but adds no valid new event to the
 * log, or the lines it adds to the log are invalid. A PR that does not change the process is not asked.
 * @returns {string[]}
 */
export function processChangeProblems(files, { truncated = false } = {}) {
  const changed = processFiles(files);
  const logFile = (files ?? []).find((f) => f.filename === LOG_FILE && f.status !== 'removed');
  const problems = [];
  if (logFile) {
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
  }
  if (changed.length === 0) return problems;
  const hasEvent = logFile && addedLines(logFile).some((l) => {
    try {
      const o = JSON.parse(l);
      return o && o.check === undefined && lineProblems(o).length === 0;
    } catch {
      return false;
    }
  });
  if (!hasEvent) {
    const what = truncated || (logFile && !logFile.patch) ? ' (the file list or the log patch is incomplete: it cannot be read)' : '';
    problems.push(
      `The PR changes the process (${[...new Set(changed)].slice(0, 3).join(', ')}) but adds no new event to ${LOG_FILE}: ` +
        `record the change, its expected effect, the metric and the date to check${what}.`,
    );
  }
  return problems;
}

/** Events whose check date has come (`checkOn <= today`) and that have no closing line yet, oldest first. */
export function dueEvents(content, today) {
  const { events, checks } = parseLog(content);
  const closed = new Set(checks.map((c) => c.check));
  return events.filter((e) => e.checkOn <= today && !closed.has(e.id)).sort((a, b) => (a.checkOn < b.checkOn ? -1 : 1));
}

/** Daily-check findings for the reminders and for a broken log (same shape as `evaluate` findings). */
export function reminderFindings(content, today) {
  const findings = [];
  for (const e of dueEvents(content, today)) {
    findings.push({
      severity: 'stale',
      rule: 'АН-11',
      subject: `зміна процесу ${e.id}`,
      message: `настала дата перевірки ${e.checkOn}: «${e.change.slice(0, 80)}»; очікування «${e.effect.slice(0, 80)}», показник «${e.metric.slice(0, 80)}» — додайте рядок {"check":"${e.id}",…} з результатом`,
    });
  }
  for (const err of parseLog(content).errors) {
    findings.push({ severity: 'violation', rule: 'АН-11', subject: LOG_FILE, message: `рядок ${err.line}: ${err.message}` });
  }
  return findings;
}

export function readLog(root, fs, path) {
  try {
    return fs.readFileSync(path.join(root, LOG_FILE), 'utf8');
  } catch {
    return '';
  }
}
