// Створено: 2026-12-23 · Оновлено: 2026-12-23
// Light process until the first server launch (owner, 2026-12-23, docs/decisions/log/2026-12-23-owner-light-process.md):
// a PR that is neither sensitive nor owner-decision needs no confirmation after fixes or a sync. One rule, used by
// merge-ready, merge-gate and the daily check. Fail closed: anything unknown is the full process (the exact head).
import { classifyFiles, ownerDecisionFiles, unionClassification } from './paths.mjs';

/** The API lists at most this many commits of a PR. */
const COMMITS_LIMIT = 250;

/** Light by the CURRENT files at the head and by the labels. `baseMap`: the daily check's map from before the PR. */
export function isLightPr({ labels = [], files, truncated = false, baseMap } = {}) {
  if (truncated || !files?.length) return false;
  if (labels.some((l) => l === 'sensitive' || l.startsWith('sensitive:') || l === 'owner-decision')) return false;
  if (ownerDecisionFiles(files).length) return false;
  return !unionClassification(classifyFiles(files), baseMap).sensitive;
}

/** The SHAs of the PR's commits, or null when the list is unreadable or not complete (`count`: the PR's `commits`). */
export function commitShas(list, count) {
  if (!Array.isArray(list) || !Number.isInteger(count) || list.length !== count || list.length >= COMMITS_LIMIT) return null;
  return list.every((c) => typeof c?.sha === 'string') ? list.map((c) => c.sha) : null;
}

/**
 * Whether a Ready given on `commit` counts for `head`: the same commit, or (a light PR: `commits` not null) an earlier
 * commit that is still one of the PR's own commits (a rewritten history drops it). `changesOn`: the commits of the
 * «Changes requested» reviews of the same kind; one on a later commit, or on a commit not in the list, refuses.
 */
export function readyStands(commit, head, commits, changesOn = []) {
  if (commit === head) return true;
  if (!Array.isArray(commits) || !commits.includes(head) || !commits.includes(commit)) return false;
  return changesOn.every((c) => commits.includes(c) && commits.indexOf(c) <= commits.indexOf(commit));
}
