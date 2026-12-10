#!/usr/bin/env node
// Створено: 2026-12-10 · Оновлено: 2026-12-10
// `node tools/pipeline-status/lead-state.mjs [--ledger <tsv>] [--notes <file>]` — the body of issue #179 «Lead state»
// (review 57, item 15): at most 10 lead lines (open PRs with CI, verdicts and agents from the GitHub state), then the
// optional notes file. Prints the body; exit 1 when it is over 5 000 characters (the after-compact hook warns on the
// same limit). Writes nothing to GitHub: the lead pastes it with `gh api -X PATCH .../issues/179 -F body=@<file>`.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ghApi } from '../pr-rules/lib/merge-ready.mjs';
import { parseLedger } from '../token-report/lib.mjs';
import { LEAD_STATE_LIMIT } from '../lead-hooks/after-compact.mjs';
import { formatLine, openPrs, status } from './lib.mjs';

export const MAX_LEAD_LINES = 10;
export { LEAD_STATE_LIMIT }; // defined once, in the after-compact hook

/** The body: header, `## Відкриті PR` with at most MAX_LEAD_LINES lines (the rest counted), optional notes. */
export function leadStateBody({ date, lines, notes }) {
  const shown = lines.slice(0, MAX_LEAD_LINES).map((l) => `- ${l}`);
  if (lines.length > MAX_LEAD_LINES) shown.push(`- … ще ${lines.length - MAX_LEAD_LINES} PR (node tools/pipeline-status/index.mjs)`);
  const body = [`# Lead state — ${date}`, '', '## Відкриті PR', ...(shown.length ? shown : ['Відкритих PR немає.'])];
  if (notes?.trim()) body.push('', notes.trim());
  return body.join('\n') + '\n';
}

/** Characters (as GitHub counts the body in the hook: UTF-16 length) against the limit. */
export function checkBody(body) {
  return { ok: body.length <= LEAD_STATE_LIMIT, length: body.length };
}

const USAGE = 'usage: node tools/pipeline-status/lead-state.mjs [--ledger <ledger.tsv>] [--notes <file>]';

/** CLI body. Exit 0 body within the limit, 1 over the limit or a PR unreadable, 2 usage or unreadable file. */
export async function run(argv, { gh = ghApi, readFile = (p) => fs.readFileSync(p, 'utf8'), out = (s) => console.log(s), err = (s) => console.error(s), now = () => new Date().toISOString().slice(0, 10) } = {}) {
  const files = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--ledger', '--notes'].includes(argv[i]) || argv[i + 1] === undefined) {
      err(USAGE);
      return 2;
    }
    files[argv[i].slice(2)] = argv[i + 1];
  }
  let ledger;
  let notes;
  let lines;
  let failed = false;
  try {
    if (files.ledger) ledger = parseLedger(readFile(files.ledger), files.ledger);
    if (files.notes) notes = readFile(files.notes);
    lines = await Promise.all(
      (await openPrs(gh)).map(async (n) => {
        try {
          return formatLine(await status(n, { gh, ledger }));
        } catch (e) {
          failed = true;
          return `#${n} → ERROR ${String(e.message).slice(0, 200)}`;
        }
      }),
    );
  } catch (e) {
    err(`error: ${e.message}`);
    return 2;
  }
  const body = leadStateBody({ date: now(), lines, notes });
  out(body.trimEnd());
  const c = checkBody(body);
  if (!c.ok) err(`#179 body is ${c.length} characters, over the ${LEAD_STATE_LIMIT} limit: shorten the notes.`);
  return c.ok && !failed ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await run(process.argv.slice(2));
