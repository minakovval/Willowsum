// Створено: 2026-12-23 · Оновлено: 2026-12-23
// Light process until the first server launch (owner, 2026-12-23): a PR that is not sensitive needs no review verdict,
// unless it changes a document about merge rules, security or access rights (REVIEWED_DOC_PATHS) or someone set the
// `owner-decision` label by hand. The label a script sets for other requirements does not ask for a review.
import { classifyFiles, ownerDecisionFiles, reviewedDocFiles, unionClassification } from './paths.mjs';

/** Light by the CURRENT files at the head and by the labels. `baseMap`: the daily check's map from before the PR. */
export function isLightPr({ labels = [], files, truncated = false, baseMap } = {}) {
  if (truncated || !files?.length) return false;
  if (labels.some((l) => l === 'sensitive' || l.startsWith('sensitive:'))) return false;
  if (reviewedDocFiles(files).length) return false;
  if (labels.includes('owner-decision') && !ownerDecisionFiles(files).length) return false;
  return !unionClassification(classifyFiles(files), baseMap).sensitive;
}
