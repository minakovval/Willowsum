#!/usr/bin/env node
// Usage: node tools/pr-rules/commit-trailers.mjs <base> <head> [--owner <login>]
// Checks the commits base..head of a PR: every agent commit ends with the two trailer lines of AGENTS.md «Process»
// item 4. Skipped: GitHub's own «Merge branch 'main' into …» commits and human commits (no Claude co-author line at all,
// author is the owner). Exit 0 ok, 1 a commit is wrong, 2 wrong usage or git failure. Rule: lib/commit-trailers.mjs.
import { checkCommits, formatFailures, readCommits } from './lib/commit-trailers.mjs';

const argv = process.argv.slice(2);
const oi = argv.indexOf('--owner');
const owner = oi >= 0 ? argv.splice(oi, 2)[1] : (process.env.OWNER_LOGIN || 'minakovval');
const [base, head] = argv;
if (!base || !head || argv.length !== 2 || !/^[A-Za-z0-9-]{1,39}$/.test(owner ?? '')) {
  console.error('usage: node tools/pr-rules/commit-trailers.mjs <base> <head> [--owner <login>]');
  process.exit(2);
}
try {
  const { checked, skipped, failures } = checkCommits(readCommits(base, head), owner);
  console.log(`commit-trailers: ${checked} agent commit(s) checked, ${skipped.length} skipped (${[...new Set(skipped.map((s) => s.kind))].join(', ') || 'none'})`);
  if (failures.length > 0) {
    // Workflow-command data is escaped (GitHub docs: %, CR, LF), so a commit line cannot start a command of its own.
    const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
    for (const f of failures) console.log(`::error title=Commit trailers::${esc(`${f.sha.slice(0, 12)} ${f.problems[0]}`)}`);
    console.error(formatFailures(failures));
    process.exit(1);
  }
} catch (e) {
  console.error(`commit-trailers: ${e.message}`);
  process.exit(2);
}
