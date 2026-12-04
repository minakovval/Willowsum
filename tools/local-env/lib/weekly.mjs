// `pnpm local:week` (CICD-04@PoC; wave-4 row 7, plan line «195 в»): the owner's weekly note «що не спрацювало».
// The owner uses the app of `pnpm local:dev` and once a week writes down what did not work. The note is a local file
// (infra/local/.state/weekly/<year>-W<week>.md, git-ignored, 0600); nothing is sent anywhere. The owner gives the
// text to the lead, who turns every answer into a plan row with a priority above the reviewers' follow-ups.
import fs from 'node:fs';
import path from 'node:path';

export const WEEKLY_DIR_ENV = 'WS_LOCAL_WEEKLY_DIR';
export const MAX_NOTE_CHARS = 4000;
export const WEEK_USAGE = 'usage: pnpm local:week [--none | --text "<what did not work>"]   (no flag: type it, finish with an empty line)';

/** ISO 8601 week of a date, `2026-W49` (the date's own calendar day, in the computer's time zone). */
export function isoWeek(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day); // the Thursday of this week decides the year
  const year = d.getUTCFullYear();
  const week = Math.ceil(((d - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

export const weeklyDir = (stateDir, env = process.env) => env[WEEKLY_DIR_ENV] || path.join(stateDir, 'weekly');
export const weeklyFile = (dir, week) => path.join(dir, `${week}.md`);

/** `--none`, `--text <t>` or nothing; anything else is an error. */
export function parseWeekArgs(args) {
  if (args.length === 0) return { mode: 'ask' };
  if (args.length === 1 && args[0] === '--none') return { mode: 'none' };
  if (args.length === 2 && args[0] === '--text') return args[1].trim() ? { mode: 'text', text: args[1].trim() } : { error: `${WEEK_USAGE}\nthe text is empty` };
  return { error: `${WEEK_USAGE}\nunexpected argument(s): ${args.length}` };
}

// Real personal data never goes into a note (synthetic data only): an email address, a card/IBAN-like run of digits.
const PERSONAL = [
  ['an email address', /[^\s@]+@[^\s@]+\.[^\s@]+/],
  ['a long number (card, account or phone)', /(?:\d[ -]?){9,}\d/],
  ['an IBAN', /\b[A-Z]{2}\d{2}[A-Z0-9]{10,}\b/],
];

/** What a note must not contain, as a message without the value; `null` when it is fine. */
export function noteProblem(text) {
  if (text.length > MAX_NOTE_CHARS) return `the note is longer than ${MAX_NOTE_CHARS} characters; shorten it`;
  // Dates and times (`2026-12-04 10:30`) are not personal data; drop them before the digit-run check.
  const plain = text.replace(/\b\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?\b/g, ' ');
  const hit = PERSONAL.find(([, re]) => re.test(plain));
  return hit ? `the note looks like it contains ${hit[0]}; describe what happened without real data and run the command again` : null;
}

/** The text of one entry in the weekly file. */
export function formatEntry(now, text) {
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return `## ${day}\n\n${text}\n\n`;
}

export const NONE_TEXT = 'Nothing failed this week.';

/**
 * Appends one entry for the week of `now`. Throws on a file problem (the caller prints it and exits 1); returns the
 * file path. The folder is 0700 and the file 0600.
 */
export function saveNote({ dir, now, text }) {
  const week = isoWeek(now);
  const file = weeklyFile(dir, week);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700); // a folder made earlier with a wider mode is narrowed too
  const fresh = !fs.existsSync(file);
  if (!fresh && !fs.lstatSync(file).isFile()) throw new Error(`${path.basename(file)} is not a regular file`);
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeSync(fd, (fresh ? `# Що не спрацювало — ${week}\n\n` : '') + formatEntry(now, text));
  } finally {
    fs.closeSync(fd);
  }
  return { file, week };
}

/** One line for `pnpm local:dev` when this week has no note yet; `null` when it has one. */
export function weeklyReminder({ dir, now }) {
  const week = isoWeek(now);
  if (fs.existsSync(weeklyFile(dir, week))) return null;
  return `Weekly note for ${week}: none yet. When you have used the app, run \`pnpm local:week\` and say what did not work (or \`pnpm local:week --none\`).`;
}

/** The message after saving: where the note is and what happens to it. Never echoes the text. */
export function savedMessage({ file, week }, rel) {
  return `Saved the note for ${week} in ${rel(file)}.\nGive its text to the lead: every answer becomes a plan row with a priority above the reviewers' follow-ups.`;
}

/** Reads lines until an empty line or the end of input. */
export async function readNote(lines) {
  const out = [];
  for await (const line of lines) {
    if (line.trim() === '') {
      if (out.length) break;
      continue;
    }
    out.push(line);
  }
  return out.join('\n').trim();
}
