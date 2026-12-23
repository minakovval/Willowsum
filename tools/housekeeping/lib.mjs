// Створено: 2026-12-12
// Pure logic of tools/housekeeping (PRC-02, owner decision 2026-12-12): stale-branch
// selection. No I/O here; index.mjs reads GitHub and calls these. Fail closed: anything unclear is kept / fails.

export const DAY = 864e5;
export const MIN_BRANCH_AGE_DAYS = 3; // a fresh branch with no commits yet is not stale

// Branch names that are never touched, whatever the API says.
export function isProtectedName(name, defaultBranch) {
  return !name || name === defaultBranch || name === 'main' || name === 'master' || /^(release|hotfix)[/-]/.test(name) || name === 'gh-pages';
}

// One branch → { stale, reason }. facts: { name, sha, protected, hasOpenPr, aheadBy (number|null), behindOk,
// mergedPrSameHead (bool), committedAt (ISO|null) }. Anything missing → not stale.
export function classifyBranch(f, defaultBranch, nowMs, minAgeDays = MIN_BRANCH_AGE_DAYS) {
  const keep = (reason) => ({ stale: false, reason });
  if (isProtectedName(f.name, defaultBranch)) return keep('protected-name');
  if (f.protected !== false) return keep('protected'); // true or unknown
  if (f.hasOpenPr !== false) return keep('open-pr'); // true or unknown
  const t = f.committedAt ? Date.parse(f.committedAt) : NaN;
  if (!Number.isFinite(t)) return keep('unknown-age');
  if (nowMs - t < minAgeDays * DAY) return keep('too-new');
  if (f.aheadBy === 0) return { stale: true, reason: 'all-commits-in-main' };
  if (f.mergedPrSameHead === true) return { stale: true, reason: 'merged-pr-head' };
  return keep(Number.isInteger(f.aheadBy) ? 'unmerged-commits' : 'unknown-ahead');
}

// Open PRs → Set of branch names of this repo they use: same-repo heads (PRs from forks do not protect a same-named
// branch here) and every base (deleting the base of an open PR closes that PR, e.g. a stacked PR).
export function openPrBranches(prs, repoFullName) {
  const s = new Set();
  for (const p of Array.isArray(prs) ? prs : []) {
    if (p?.head?.repo?.full_name === repoFullName && p.head.ref) s.add(p.head.ref);
    if (p?.base?.ref) s.add(p.base.ref);
  }
  return s;
}

// Does a closed-PR list for one branch contain a PR merged into the default branch at exactly this branch head?
// A PR merged into another feature branch does not put the work in the default branch.
export function mergedPrAtHead(prs, sha, defaultBranch) {
  return (Array.isArray(prs) ? prs : []).some((p) => p?.merged_at && p.head?.sha === sha && !!defaultBranch && p.base?.ref === defaultBranch);
}

export function renderList(rows, { deleted = [], failed = [], mode = 'list' } = {}) {
  const out = [`## Stale branches (${mode}): ${rows.length}`, ''];
  if (!rows.length) out.push('None.');
  for (const r of rows) {
    const mark = deleted.includes(r.name) ? 'deleted' : failed.includes(r.name) ? 'NOT deleted' : 'stale';
    out.push(`- \`${r.name}\` — ${r.reason} (${mark})`);
  }
  return out.join('\n');
}
