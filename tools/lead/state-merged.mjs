#!/usr/bin/env node
// Створено: 2026-12-20
// `node tools/lead/state-merged.mjs N [N…]` — after mq.sh: add each merged PR to issue #179 «Стан роботи» under the
// heading that starts with «## Злито» (created when absent), newest first, no duplicates; the title date becomes today;
// the oldest merged lines are dropped to keep the body within the 5 000-character limit. A PR that is not merged is
// skipped. Never fails the merge: mq.sh calls it with `|| echo`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ghApi } from '../pr-rules/lib/merge-ready.mjs';
import { LEAD_STATE_LIMIT } from '../lead-hooks/after-compact.mjs';

export const STATE_ISSUE = 179;
const MERGED_HEADING = /^## Злито/;

/** Pure: the new #179 body with `merged` ({number, title, mergedAt}) added. */
export function addMerged(body, merged, { today, limit = LEAD_STATE_LIMIT } = {}) {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  if (today && /^# .* — \d{4}-\d{2}-\d{2}\s*$/.test(lines[0] ?? '')) lines[0] = lines[0].replace(/\d{4}-\d{2}-\d{2}\s*$/, today);
  let h = lines.findIndex((l) => MERGED_HEADING.test(l));
  if (h < 0) {
    while (lines.length && lines.at(-1) === '') lines.pop();
    lines.push('', '## Злито (останнє)');
    h = lines.length - 1;
  }
  let end = lines.findIndex((l, i) => i > h && /^## /.test(l));
  if (end < 0) end = lines.length;
  const section = lines.slice(h + 1, end);
  const bullets = section.filter((l) => /^- /.test(l));
  const other = section.filter((l) => !/^- /.test(l) && l.trim() !== '');
  const has = (n) => bullets.some((l) => new RegExp(`#${n}(?!\\d)`).test(l));
  const fresh = merged
    .filter((m) => !has(m.number))
    .map((m) => `- #${m.number} ${String(m.title).replace(/\s+/g, ' ').trim().replace(/@/g, '@\u200b')} (${String(m.mergedAt).slice(0, 16).replace('T', ' ')} UTC)`);
  const all = [...fresh, ...bullets];
  const build = (list) => {
    const tail = lines.slice(end);
    const mid = [...other, ...list];
    return [...lines.slice(0, h + 1), ...mid, ...(tail.length ? ['', ...tail] : [])].join('\n').replace(/\n*$/, '\n');
  };
  let keep = all.length;
  let out = build(all);
  while (out.length > limit && keep > fresh.length) out = build(all.slice(0, --keep));
  return { body: out, added: fresh.length, dropped: all.length - keep, length: out.length };
}

/** CLI. Exit 0 updated or nothing to add, 1 over the limit after trimming or a GitHub error, 2 usage. */
export async function run(argv, { gh = ghApi, out = (s) => console.log(s), err = (s) => console.error(s), now = () => new Date().toISOString().slice(0, 10) } = {}) {
  if (!argv.length || !argv.every((a) => /^\d+$/.test(a))) {
    err('usage: node tools/lead/state-merged.mjs N [N…]');
    return 2;
  }
  try {
    const merged = [];
    for (const n of argv) {
      const pr = JSON.parse(await gh([`repos/{owner}/{repo}/pulls/${n}`]));
      if (pr.merged_at) merged.push({ number: pr.number, title: pr.title, mergedAt: pr.merged_at });
    }
    if (!merged.length) {
      out(`#${STATE_ISSUE}: nothing merged, not changed`);
      return 0;
    }
    const issue = JSON.parse(await gh([`repos/{owner}/{repo}/issues/${STATE_ISSUE}`]));
    const r = addMerged(issue.body ?? '', merged, { today: now() });
    if (!r.added) {
      out(`#${STATE_ISSUE}: already lists ${merged.map((m) => `#${m.number}`).join(' ')}`);
      return 0;
    }
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'state-merged-')), 'body.md');
    fs.writeFileSync(file, r.body);
    await gh(['-X', 'PATCH', `repos/{owner}/{repo}/issues/${STATE_ISSUE}`, '-F', `body=@${file}`]);
    out(`#${STATE_ISSUE}: added ${r.added}, dropped ${r.dropped} old, ${r.length} characters`);
    if (r.length > LEAD_STATE_LIMIT) {
      err(`#${STATE_ISSUE} is ${r.length} characters, over ${LEAD_STATE_LIMIT}: shorten it by hand`);
      return 1;
    }
    return 0;
  } catch (e) {
    err(`#${STATE_ISSUE} not updated: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await run(process.argv.slice(2));
