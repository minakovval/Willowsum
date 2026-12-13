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
// Any Claude co-author line, in any form (platform form with a version and an e-mail in angle brackets, other case, spacing).
const ANY_CLAUDE_CO_AUTHOR = /^[ \t]{0,8}co-authored-by:[ \t]{0,8}claude\b/i;
const ANY_SESSION = /^[ \t]{0,8}claude-session:/i;
const GITHUB_MERGE_SUBJECT = /^Merge branch '[^'\n]{1,250}' into \S{1,250}$/;
// Rollout: commits whose committer date is before this instant are not checked (they were pushed before the rule existed and
// cannot be reworded: no force-push). The lead sets it to the merge time of PRC-02.
export const ROLLOUT_CUTOFF = '2026-12-13T06:00:00Z';
// A later, valid agent commit may waive an older bad one of the same PR: a line `Trailer-Fix: <7-40 hex sha>` in its body.
const TRAILER_FIX = /^Trailer-Fix: ([0-9a-f]{7,40})$/;
// Service identities the rule recognises: the domains live here once; the addresses are built from them (tests use the same).
export const ANTHROPIC_NOREPLY_DOMAIN = 'anthropic.com';
export const GITHUB_NOREPLY_DOMAIN = 'github.com';
export const GITHUB_USER_NOREPLY_DOMAIN = 'users.noreply.github.com';
/** `<local>@<domain>` for a service identity above (default local part `noreply`). */
export const serviceEmail = (domain, local = 'noreply') => `${local}@${domain}`;
const GITHUB_COMMITTER_EMAILS = new Set([serviceEmail(GITHUB_NOREPLY_DOMAIN)]);
const OWNER_EMAIL = new RegExp(`^(?:\\d{1,20}\\+)?([a-z0-9-]{1,39})@${GITHUB_USER_NOREPLY_DOMAIN.replaceAll('.', '\\.')}$`);

/** Does this commit author count as the owner? Email `<login>@<GITHUB_USER_NOREPLY_DOMAIN>` or `<id>+<login>@…`, or the login as name. */
export function isOwner(commit, ownerLogin) {
  const login = ownerLogin.toLowerCase();
  const email = String(commit.authorEmail ?? '').toLowerCase();
  const m = OWNER_EMAIL.exec(email);
  return m !== null && m[1] === login;
}

/** GitHub's own merge from «Update branch»: two or more parents, committer GitHub, subject «Merge branch 'x' into y». */
export function isGithubUpdateMerge(commit) {
  // Git identities are free text, so this skip is a convention check, not an access boundary.
  return commit.parents.length > 1
    && GITHUB_COMMITTER_EMAILS.has(String(commit.committerEmail ?? '').toLowerCase())
    && commit.committerName === 'GitHub'
    && GITHUB_MERGE_SUBJECT.test(commit.subject);
}

/** The commit of the workflow bot (.github/workflows/owner-answers-pr.yml, branch bot/owner-answers): author and committer are
 * the github-actions[bot] noreply identity and the message has no Claude line at all. Not an agent: nothing to sign. */
const BOT_EMAIL = '41898282+github-actions[bot]@users.noreply.github.com';
export function isWorkflowBot(commit) {
  return commit.parents.length === 1
    && String(commit.authorEmail ?? '').toLowerCase() === BOT_EMAIL
    && String(commit.committerEmail ?? '').toLowerCase() === BOT_EMAIL;
}

/**
 * Kind of a commit: `skip-github-merge`, `skip-bot`, `skip-human` (no Claude co-author line at all and the author is the owner),
 * or `agent` (everything else: it must match exactly).
 */
export function classify(commit, ownerLogin) {
  if (isGithubUpdateMerge(commit)) return 'skip-github-merge';
  const lines = commit.body.split('\n');
  const hasClaude = lines.some((l) => ANY_CLAUDE_CO_AUTHOR.test(l)) || lines.some((l) => ANY_SESSION.test(l));
  if (!hasClaude && isWorkflowBot(commit)) return 'skip-bot';
  if (!hasClaude && isOwner(commit, ownerLogin)) return 'skip-human';
  return 'agent';
}

// A message line as shown in the log: control characters (a lone CR could start a workflow command) as \\uXXXX.
const show = (l) => l.replace(/[\u0000-\u001f\u007f]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);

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
    const raw = lines[i];
    const l = show(raw); // shown in the messages; the tests read the raw line
    if (CO_AUTHOR.test(raw)) continue;
    if (/<[^>]*>/.test(raw) || /@/.test(raw)) out.push(`the co-author line has an e-mail address: «${l}»`);
    if (/\d/.test(raw)) out.push(`the co-author line has a version number: «${l}»`);
    const fam = /^[ \t]{0,8}co-authored-by:[ \t]{0,8}claude[ \t]{1,4}([A-Za-z]{1,30})/i.exec(raw);
    if (fam && !FAMILIES.includes(fam[1])) out.push(`unknown model family «${fam[1]}» (allowed: ${FAMILIES.join(', ')})`);
    if (!out.some((p) => p.endsWith(`«${l}»`) || p.startsWith('unknown model family'))) out.push(`the co-author line is not «Co-Authored-By: Claude <family>»: «${l}»`);
  }
  for (const i of sessIdx) {
    if (!SESSION.test(lines[i])) out.push(`the session line is not «Claude-Session: https://claude.ai/code/session_…»: «${show(lines[i])}»`);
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
export function checkCommits(commits, ownerLogin, cutoff = ROLLOUT_CUTOFF) {
  const skipped = [];
  let failures = [];
  const waived = new Set(); // sha prefixes named by a valid LATER commit
  let checked = 0;
  const cut = Date.parse(cutoff);
  const failedAt = new Map();
  commits.forEach((c, idx) => {
    const kind = classify(c, ownerLogin);
    if (kind !== 'agent') { skipped.push({ sha: c.sha, kind }); return; }
    if (c.committerDate && Date.parse(c.committerDate) < cut) { skipped.push({ sha: c.sha, kind: 'skip-before-rollout' }); return; }
    checked += 1;
    const p = problems(c.body);
    if (p.length > 0) { failures.push({ sha: c.sha, subject: c.subject, problems: p }); failedAt.set(c.sha, idx); return; }
    for (const l of c.body.split('\n')) {
      const m = TRAILER_FIX.exec(l.replace(/\r$/, ''));
      if (m) waived.add(`${idx}:${m[1]}`);
    }
  });
  // a Trailer-Fix of a valid commit waives only an earlier failing commit (never itself, never a later one)
  failures = failures.filter((f) => ![...waived].some((w) => { const [i, pre] = w.split(':'); return Number(i) > failedAt.get(f.sha) && f.sha.startsWith(pre); }));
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
  out.push('<family> is one of Opus, Sonnet, Haiku, Fable: no version digits, no e-mail address in angle brackets (not the platform form «Claude Opus 5.5 <…>»).');
  out.push('A pushed commit cannot be reworded (no force-push): add a later commit with a valid trailer whose body has the line «Trailer-Fix: <sha of the bad commit>».');
  return out.join('\n');
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** Commits reachable from `head` and not from `base` (base..head), oldest first. Each commit is read on its own, so no
 * byte of an untrusted message can split or forge a record (security review of #1672). */
export function readCommits(base, head, cwd = process.cwd()) {
  for (const r of [base, head]) if (typeof r !== 'string' || r === '' || r.startsWith('-')) throw new Error(`bad ref «${r}»`);
  const shas = git(['rev-list', '--reverse', `${base}..${head}`, '--'], cwd).split('\n').filter(Boolean);
  return shas.map((sha) => {
    if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new Error(`bad commit id «${sha}»`);
    const [parents, authorName, authorEmail, committerName, committerEmail, committerDate, subject] = git(['show', '-s', '--format=%P%n%an%n%ae%n%cn%n%ce%n%cI%n%s', sha, '--'], cwd).split('\n');
    const body = git(['show', '-s', '--format=%B', sha, '--'], cwd).replace(/\n$/, '');
    return { sha, parents: parents.split(' ').filter(Boolean), authorName, authorEmail, committerName, committerEmail, committerDate, subject, body };
  });
}
