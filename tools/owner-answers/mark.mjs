#!/usr/bin/env node
// Створено: 2026-12-10
// `node tools/owner-answers/mark.mjs Q-NNN [--pick а --text "<текст варіанта>"] [--comment "…"] [--title "…"] [--dry-run]`
// The lead marks an answer the owner gave in chat at once: one `owner-answer` issue with the dashboard's key, so the
// page stops asking (it rebuilds on such an issue) and `index.mjs` lists it. Skips a question that already has an open
// marked answer (an open one only: after the lead closes it the register row answers). REST via `gh api`. README.md.
import { execFileSync } from 'node:child_process';
import { chatMark, keysOf } from './lib.mjs';

const args = process.argv.slice(2);
// a flag given without a value (last, or followed by another flag) is an error, not a silent bare mark (review #1412)
const opt = (k) => {
  if (!args.includes(k)) return undefined;
  const v = args[args.indexOf(k) + 1];
  if (v === undefined || v.startsWith('--')) { console.error(`${k} needs a value`); process.exit(2); }
  return v;
};
const q = args[0];
const m = chatMark(q, { pick: opt('--pick'), text: opt('--text') ?? '', comment: opt('--comment') ?? '', title: opt('--title') ?? '', day: new Date().toISOString().slice(0, 10) });
if (args.includes('--dry-run')) { console.log(JSON.stringify(m, null, 2)); process.exit(0); }
const gh = (a, input) => execFileSync('gh', ['api', ...a], { encoding: 'utf8', input });
const open = JSON.parse(gh(['--paginate', '--slurp', 'repos/{owner}/{repo}/issues?labels=owner-answer&state=open&per_page=100'])).flat();
const dup = open.find((i) => keysOf(i.body).includes(`q:${q}`));
if (dup) { console.log(`${q}: вже є відкрита відповідь #${dup.number}, нову не створено`); process.exit(0); }
const n = JSON.parse(gh(['repos/{owner}/{repo}/issues', '--input', '-'], JSON.stringify(m))).number;
console.log(`${q}: позначено #${n}`);
