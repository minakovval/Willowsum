// PRC-02 (owner decision 2026-12-12): every agent commit of a PR ends with exactly the two trailer lines of
// AGENTS.md «Process» item 4:
//   Co-Authored-By: Claude <family>      family only (Opus, Sonnet, Haiku, Fable): no version digits, no e-mail
//   Claude-Session: https://claude.ai/code/session_…
// The commit message is untrusted input: it is split into lines, every regex is anchored and has no nested
// quantifier, nothing is evaluated. git runs with an argument vector (no shell), and a ref that starts with `-` is refused.
import { execFileSync } from 'node:child_process';

export const FAMILIES = ['Opus', 'Sonnet', 'Haiku', 'Fable'];
export const EXPECTED_LINES = ['Co-Authored-By: Claude <family>', 'Claude-Session: https://claude.ai/code/session_<id>'];
const CO_AUTHOR = new RegExp(`^Co-Authored-By: Claude (?:${FAMILIES.join('|')})$`);
const SESSION = /^Claude-Session: https:\/\/claude\.ai\/code\/session_[A-Za-z0-9_-]{1,200}$/;
// Any Claude co-author line, in any form (platform form «Claude Opus 5.5 <noreply@anthropic.com>», other case, spacing).
const ANY_CLAUDE_CO_AUTHOR = /^[ \t]{0,8}co-authored-by:[ \t]{0,8}claude\b/i;
const ANY_SESSION = /^[ \t]{0,8}claude-session:/i;
const GITHUB_MERGE_SUBJECT = /^Merge branch '[^'\n]{1,250}' into \S{1,250}$/;
const GITHUB_COMMITTER_EMAILS = new Set(['noreply@github.com']);

/** Does this commit author count as the owner? Email `<login>@users.noreply.github.com` or `<id>+<login>@…`, or the login as name. */
export function isOwner(commit, ownerLogin) {
  const login = ownerLogin.toLowerCase();
  const email = String(commit.authorEmail ?? '').toLowerCase();
  const m = /^(?:\d{1,20}\+)?([a-z0-9-]{1,39})@users\.noreply\.github\.com$/.exec(email);
  return m !== null && m[1] === login;
}

/** GitHub's own merge from «Update branch»: two or more parents, committer GitHub, subject «Merge branch 'x' into y». */
export function isGithubUpdateMerge(commit) {
  return commit.parents.length > 1
    && GITHUB_COMMITTER_EMAILS.has(String(commit.committerEmail ?? '').toLowerCase())
    && commit.committerName === 'GitHub'
    && GITHUB_MERGE_SUBJECT.test(commit.subject);
}

/**
 * Kind of a commit: `skip-github-merge`, `skip-human` (no Claude co-author line at all and the author is the owner),
 * or `agent` (everything else: it must match exactly).
 */
export function classify(commit, ownerLogin) {
  if (isGithubUpdateMerge(commit)) return 'skip-github-merge';
  const lines = commit.body.split('\n');
  const hasClaude = lines.some((l) => ANY_CLAUDE_CO_AUTHOR.test(l)) || lines.some((l) => ANY_SESSION.test(l));
  if (!hasClaude && isOwner(commit, ownerLogin)) return 'skip-human';
  return 'agent';
}

/** What is wrong with the trailer of an agent commit: a list of sentences, empty when it is right. */
export function problems(body) {
  const lines = body.replace(/\s+$/, '').split('\n').map((l) => l.replace(/\r$/, ''));
  const out = [];
  const coIdx = lines.map((l, i) => (ANY_CLAUDE_CO_AUTHOR.test(l) ? i : -1)).filter((i) => i >= 0);
  const sessIdx = lines.map((l, i) => (ANY_SESSION.test(l) ? i : -1)).filter((i) => i >= 0);
  const last = lines.length - 1;
  if (coIdx.length === 0) out.push('no «Co-Authored-By: Claude <family>» line');
  if (sessIdx.length === 0) out.push('no «Claude-Session: <session URL>» line');
  if (coIdx.length > 1) out.push(`${coIdx.length} Claude co-author lines (exactly one is allowed)`);
  if (sessIdx.length > 1) out.push(`${sessIdx.length} Claude-Session lines (exactly one is allowed)`);
  for (const i of coIdx) {
    const l = lines[i];
    if (CO_AUTHOR.test(l)) continue;
    if (/<[^>]*>/.test(l) || /@/.test(l)) out.push(`the co-author line has an e-mail address: «${l}»`);
    if (/\d/.test(l)) out.push(`the co-author line has a version number: «${l}»`);
    const fam = /^[ \t]{0,8}co-authored-by:[ \t]{0,8}claude[ \t]{1,4}([A-Za-z]{1,30})/i.exec(l);
    if (fam && !FAMILIES.includes(fam[1])) out.push(`unknown model family «${fam[1]}» (allowed: ${FAMILIES.join(', ')})`);
    if (!out.some((p) => p.endsWith(`«${l}»`) || p.startsWith('unknown model family'))) out.push(`the co-author line is not «Co-Authored-By: Claude <family>»: «${l}»`);
  }
  for (const i of sessIdx) {
    if (!SESSION.test(lines[i])) out.push(`the session line is not «Claude-Session: https://claude.ai/code/session_…»: «${lines[i]}»`);
  }
  if (out.length === 0) {
    if (coIdx[0] !== last - 1 || sessIdx[0] !== last) {
      out.push('the two lines must be the last two lines of the message, the co-author line first and the session line last');
    } else if (last >= 2 && lines[last - 2].trim() !== '') {
      out.push('the two trailer lines must follow a blank line (git reads them as trailers only then)');
    }
  }
  return out;
}

/** Check commits; returns {checked, skipped:[{sha,kind}], failures:[{sha,subject,problems}]}. */
export function checkCommits(commits, ownerLogin) {
  const skipped = [];
  const failures = [];
  let checked = 0;
  for (const c of commits) {
    const kind = classify(c, ownerLogin);
    if (kind !== 'agent') { skipped.push({ sha: c.sha, kind }); continue; }
    checked += 1;
    const p = problems(c.body);
    if (p.length > 0) failures.push({ sha: c.sha, subject: c.subject, problems: p });
  }
  return { checked, skipped, failures };
}

/** The failure text: which commit, what is wrong, the expected two lines. */
export function formatFailures(failures) {
  const out = [];
  for (const f of failures) {
    out.push(`Commit ${f.sha.slice(0, 12)} «${f.subject}»:`);
    for (const p of f.problems) out.push(`  - ${p}`);
  }
  out.push('Every agent commit must end with exactly these two lines (AGENTS.md «Process» item 4), after a blank line:');
  for (const l of EXPECTED_LINES) out.push(`  ${l}`);
  out.push('<family> is one of Opus, Sonnet, Haiku, Fable: no version digits, no e-mail (not «Claude Opus 5.5 <noreply@anthropic.com>»).');
  out.push('A pushed commit is not fixed by a new commit, and AGENTS.md forbids a force-push: report the commit to the lead, who decides how its message is corrected.');
  return out.join('\n');
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** Commits reachable from `head` and not from `base` (base..head), oldest first. */
export function readCommits(base, head, cwd = process.cwd()) {
  for (const r of [base, head]) if (typeof r !== 'string' || r === '' || r.startsWith('-')) throw new Error(`bad ref «${r}»`);
  const raw = git(['log', '--reverse', '--format=%H%x00%P%x00%an%x00%ae%x00%cn%x00%ce%x00%s%x00%B%x1e', `${base}..${head}`, '--'], cwd);
  return raw.split('\x1e').map((s) => s.replace(/^\n/, '')).filter((s) => s !== '').map((rec) => {
    const [sha, parents, authorName, authorEmail, committerName, committerEmail, subject, body] = rec.split('\0');
    return { sha, parents: parents.split(' ').filter(Boolean), authorName, authorEmail, committerName, committerEmail, subject, body: body ?? '' };
  });
}
