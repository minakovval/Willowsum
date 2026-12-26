// Створено: 2026-12-26
// PRC-02 (owner decision 2026-12-26): every piece of work is estimated BEFORE it is done. The first non-merge commit of
// the branch is empty (no file changes) and its message carries the same SP line as the PR body. Commit messages are
// untrusted input: read by the one bounded parser (sp-line.mjs), and nothing of them is printed beyond its warnings.
import { safeName } from './paths.mjs';
import { readSpState } from './sp-line.mjs';

/** PRs created at or after this moment are checked; older ones (and calls without a creation date) are exempt. */
export const SP_FIRST_CUTOFF = '2026-12-27T00:00:00Z';

const HOW = 'before any work run `git commit --allow-empty` with the body\'s «SP:» line in the message; work already committed goes to a new branch from origin/main, after that commit';
const KEYS = ['sp', 'p10', 'p50', 'p90'];

export const spFirstApplies = ({ createdAt, documentsOnly = false }) => !documentsOnly && Date.parse(createdAt ?? '') >= Date.parse(SP_FIRST_CUTOFF);

/** A sync merge of main is not work of the branch: the first commit with fewer than two parents. */
export const firstNonMerge = (commits) => commits?.find((c) => (c.parents?.length ?? 0) < 2);

/**
 * @param {{ commits?: { sha: string, message: string, parents: unknown[], empty?: boolean }[], body: string,
 *   createdAt?: string, documentsOnly?: boolean }} pr  `commits`: oldest first; `empty` is needed only on the first
 *   non-merge one. `documentsOnly`: the SP line itself is not required (isShortDescription).
 * @returns {string[]} problems; empty when the rule holds or does not apply
 */
export function spFirstProblems({ commits, body, createdAt, documentsOnly = false }) {
  if (!spFirstApplies({ createdAt, documentsOnly })) return [];
  const first = firstNonMerge(commits);
  if (!first) return [`SP before work: the branch has no commit of its own to read; ${HOW}.`];
  const at = `SP before work: the first commit of the branch (${safeName(String(first.sha).slice(0, 7))})`;
  if (first.empty === undefined) return [`${at}: cannot tell whether it changes files.`];
  if (!first.empty) return [`${at} changes files, but the estimate comes in an empty commit before the work: ${HOW}.`];
  const committed = readSpState(first.message);
  if (committed.state !== 'ok') return [`${at} has no valid «SP:» line (${safeName(committed.warning)}): ${HOW}.`];
  const written = readSpState(body);
  // A missing or malformed line of the body is reported by the SP-line check.
  if (written.state !== 'ok' || KEYS.every((k) => written.value[k] === committed.value[k])) return [];
  const show = ({ sp, p10, p50, p90 }) => `SP: ${sp} (P10 ${p10} · P50 ${p50} · P90 ${p90})`;
  return [`${at}: its estimate «${show(committed.value)}» differs from the PR body «${show(written.value)}»; the body keeps the estimate made before the work.`];
}
