// `pnpm local:week` (CICD-04@PoC, wave-4 row 7, plan line 195 в): the owner's weekly note «що не спрацювало».
// Local files only; no Docker, no database, no network. Names, addresses and numbers here are synthetic.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import {
  MAX_NOTE_CHARS,
  NONE_TEXT,
  WEEKLY_DIR_ENV,
  formatEntry,
  isoWeek,
  noteProblem,
  parseWeekArgs,
  readNote,
  saveNote,
  savedMessage,
  weeklyDir,
  weeklyFile,
  weeklyReminder,
} from '../lib/weekly.mjs';

const index = new URL('../index.mjs', import.meta.url).pathname;
const root = new URL('../../..', import.meta.url).pathname;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ws-week-'));
const run = (args, dir, input = '') =>
  spawnSync(process.execPath, [index, 'week', ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: os.tmpdir(), [WEEKLY_DIR_ENV]: dir },
    input,
  });

test('CICD-04@PoC (plan 195 в): one command for the owner: `pnpm local:week` is wired and `pnpm local:dev` reminds of it', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['local:week'], 'node tools/local-env/index.mjs week');
  assert.equal(pkg.scripts['local:dev'], 'node tools/local-env/index.mjs dev');
  const src = fs.readFileSync(index, 'utf8');
  assert.match(src, /weeklyReminder\(/);
  assert.match(fs.readFileSync(path.join(root, 'infra/local/README.md'), 'utf8'), /pnpm local:week/);
});

test('CICD-04@PoC (plan 195 в): the week is the ISO week, also across the new year', () => {
  assert.equal(isoWeek(new Date(2026, 11, 4)), '2026-W49');
  assert.equal(isoWeek(new Date(2026, 11, 31)), '2026-W53');
  assert.equal(isoWeek(new Date(2027, 0, 3)), '2026-W53');
  assert.equal(isoWeek(new Date(2027, 0, 4)), '2027-W01');
});

test('CICD-04@PoC (plan 195 в): arguments: none, --none, --text <t>; anything else is an error', () => {
  assert.deepEqual(parseWeekArgs([]), { mode: 'ask' });
  assert.deepEqual(parseWeekArgs(['--none']), { mode: 'none' });
  assert.deepEqual(parseWeekArgs(['--text', ' broke ']), { mode: 'text', text: 'broke' });
  assert.match(parseWeekArgs(['--text', '  ']).error, /empty/);
  assert.match(parseWeekArgs(['--text']).error, /unexpected argument/);
  assert.match(parseWeekArgs(['x']).error, /usage: pnpm local:week/);
});

test('CICD-04@PoC (plan 195 в): a note with an email, a long number or an IBAN is refused, and the message never repeats it', () => {
  for (const text of ['mail to anna@example.test failed', 'card 4111 1111 1111 1111 declined', 'iban UA213223130000026007233566001 not found']) {
    const problem = noteProblem(text);
    assert.match(problem, /looks like it contains/);
    assert.ok(!problem.includes('anna') && !problem.includes('4111') && !problem.includes('UA21'));
  }
  assert.equal(noteProblem('The budget page showed 3 rows instead of 4'), null);
  assert.equal(noteProblem('On 2026-12-04 10:30 the import page crashed'), null);
  assert.match(noteProblem('On 2026-12-04 card 4111 1111 1111 1111 failed'), /long number/);
  assert.match(noteProblem('x'.repeat(MAX_NOTE_CHARS + 1)), /longer than/);
});

test('CICD-04@PoC (plan 195 в): a note is appended to the file of its week, folder 0700, file 0600', () => {
  const dir = path.join(tmp(), 'weekly');
  const now = new Date(2026, 11, 4);
  const first = saveNote({ dir, now, text: 'The import button did nothing' });
  saveNote({ dir, now: new Date(2026, 11, 5), text: 'Second thing' });
  assert.equal(first.file, weeklyFile(dir, '2026-W49'));
  const body = fs.readFileSync(first.file, 'utf8');
  assert.match(body, /^# Що не спрацювало — 2026-W49\n/);
  assert.equal(body.match(/^# /gm).length, 1);
  assert.ok(body.includes(formatEntry(now, 'The import button did nothing')));
  assert.ok(body.includes('## 2026-12-05\n\nSecond thing'));
  assert.equal(fs.statSync(first.file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.match(savedMessage(first, (p) => p), /plan row with a priority above the reviewers' follow-ups/);
  assert.ok(!savedMessage(first, (p) => p).includes('import button'));
});

test('CICD-04@PoC (plan 195 в): the reminder shows only while this week has no note', () => {
  const dir = path.join(tmp(), 'weekly');
  const now = new Date(2026, 11, 4);
  assert.match(weeklyReminder({ dir, now }), /2026-W49: none yet.*pnpm local:week/);
  saveNote({ dir, now, text: NONE_TEXT });
  assert.equal(weeklyReminder({ dir, now }), null);
  assert.match(weeklyReminder({ dir, now: new Date(2026, 11, 8) }), /2026-W50/);
  assert.equal(weeklyDir('/x', {}), path.join('/x', 'weekly'));
  assert.equal(weeklyDir('/x', { [WEEKLY_DIR_ENV]: '/y' }), '/y');
});

test('CICD-04@PoC (plan 195 в): typed lines end at an empty line or the end of input', async () => {
  assert.equal(await readNote(Readable.from(['\n', 'one', 'two', '', 'three'])), 'one\ntwo');
  assert.equal(await readNote(Readable.from(['only'])), 'only');
  assert.equal(await readNote(Readable.from([])), '');
});

test('CICD-04@PoC (plan 195 в): the command saves --text and --none and exits 0', () => {
  const dir = path.join(tmp(), 'weekly');
  const a = run(['--text', 'The goal page stayed empty'], dir);
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stdout, /Saved the note for \d{4}-W\d\d/);
  const b = run(['--none'], dir);
  assert.equal(b.status, 0, b.stderr);
  const [file] = fs.readdirSync(dir);
  const body = fs.readFileSync(path.join(dir, file), 'utf8');
  assert.ok(body.includes('The goal page stayed empty') && body.includes(NONE_TEXT));
});

test('CICD-04@PoC (plan 195 в): a failing command exits 1, says what failed and saves nothing', () => {
  const dir = path.join(tmp(), 'weekly');
  const cases = [
    [['--text', 'write to anna@example.test'], /looks like it contains an email address/],
    [['--bogus'], /usage: pnpm local:week/],
    [[], /no terminal to type in/],
  ];
  for (const [args, message] of cases) {
    const res = run(args, dir);
    assert.equal(res.status, 1, `${args}: ${res.stdout}`);
    assert.match(res.stderr, /^local-env: /);
    assert.match(res.stderr, message);
    assert.ok(!res.stderr.includes('anna@'));
  }
  assert.equal(fs.existsSync(dir), false);
});

test('CICD-04@PoC (plan 195 в): when the file cannot be written the command exits 1 with the reason (catch of the save)', () => {
  const base = tmp();
  const blocker = path.join(base, 'file');
  fs.writeFileSync(blocker, 'x');
  const res = run(['--none'], path.join(blocker, 'weekly'));
  assert.equal(res.status, 1);
  assert.match(res.stderr, /Could not save the weekly note: /);
  assert.equal(res.stdout, '');
});

test('CICD-04@PoC (plan 195 в): an existing wider folder and file are narrowed to 0700 / 0600', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-week-'));
  fs.chmodSync(dir, 0o755);
  const now = new Date(2026, 11, 4);
  const file = path.join(dir, `${isoWeek(now)}.md`);
  fs.writeFileSync(file, 'old\n');
  fs.chmodSync(file, 0o644);
  saveNote({ dir, now, text: 'broke' });
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('CICD-04@PoC (plan 195 в): a week file that is a symlink is not followed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-week-'));
  const target = path.join(dir, 'elsewhere.txt');
  fs.writeFileSync(target, '');
  const now = new Date(2026, 11, 4);
  fs.symlinkSync(target, path.join(dir, `${isoWeek(now)}.md`));
  assert.throws(() => saveNote({ dir, now, text: 'broke' }));
  assert.equal(fs.readFileSync(target, 'utf8'), '');
});
