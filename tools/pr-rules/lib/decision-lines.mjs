// Owner decision 2026-12-11 («технічні питання схвалює незалежний рецензент»): the decision lines of a PR body, parsed
// in one place for the description check (CI) and `merge-ready` (pr-pipeline skill, §2).
import { prose } from './daily.mjs';

const MARK = String.raw`^\s*(?:[-*+]\s+)?(?:\*\*)?`;
const DATE = String.raw`\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])`;
/** «Рішення власника (YYYY-MM-DD): <text>» — the date, the colon and some text are required. */
export const OWNER_LINE = new RegExp(`${MARK}Рішення власника\\s*\\((${DATE})\\)\\s*:\\s*(?:\\*\\*)?\\s*(\\S.*)$`, 'u');
/** Any line that starts as a technical decision, well formed or not. */
export const TECH_START = new RegExp(`${MARK}Технічне рішення(?!\\p{L})`, 'u');
/** «Технічне рішення (YYYY-MM-DD; схвалено незалежним рецензентом, review <id>): <text>»; the id is a number. */
export const TECH_LINE = new RegExp(
  `${MARK}Технічне рішення\\s*\\((${DATE});\\s*схвалено незалежним рецензентом,\\s*review\\s+(\\d+)\\s*\\)\\s*:\\s*(?:\\*\\*)?\\s*(\\S.*)$`,
  'u',
);

/** Lines of the body outside code, quotes and comments. */
const lines = (body) => prose(body).split('\n');

/** Does the body hold a well-formed «Рішення власника (YYYY-MM-DD): …» line? */
export const hasOwnerDecisionLine = (body) => lines(body).some((l) => OWNER_LINE.test(l));

/** Does the body hold a well-formed owner-decision line that mentions the exception `label` (the lead put it, AGENTS.md step 1)? */
export const hasExceptionDecisionLine = (body, label) => lines(body).some((l) => OWNER_LINE.test(l) && l.includes(label));
export const hasSizeExceptionDecisionLine = (body) => hasExceptionDecisionLine(body, 'size-exception');
export const hasGateExceptionDecisionLine = (body) => hasExceptionDecisionLine(body, 'gate-exception');

/** The technical-decision lines: `ok` (well formed, with the review id) and `bad` (start the same way, do not parse). */
export function technicalDecisions(body) {
  const ok = [];
  const bad = [];
  for (const l of lines(body)) {
    if (!TECH_START.test(l)) continue;
    const m = TECH_LINE.exec(l);
    if (m) ok.push({ date: m[1], reviewId: m[2], text: m[3] });
    else bad.push(l.trim());
  }
  return { ok, bad };
}

/**
 * Ids of the reviews that may approve a technical decision, as strings: submitted reviews from the repo owner's
 * account, the only account whose reviews count (ADR-0008, as `merge-ready` and the daily check). No known owner →
 * none (fail closed).
 */
export function countedReviewIds(reviews, owner) {
  return new Set(
    (reviews ?? [])
      .filter((r) => owner && r.user?.login === owner && r.state !== 'DISMISSED' && r.state !== 'PENDING')
      .map((r) => String(r.id)),
  );
}

/**
 * Description-check problems of the decision lines. `ownerDecision`: the PR has the label `owner-decision` (or
 * changes the files that give it). `reviewIds`: ids of the reviews on this PR as strings; without them (a local
 * check, no network) only the format of the line is checked.
 */
export function decisionProblems(body, { ownerDecision = false, reviewIds } = {}) {
  const problems = [];
  if (ownerDecision && !hasOwnerDecisionLine(body)) {
    problems.push(
      'The PR has the label `owner-decision` (it changes rules, skills or requirements): its body needs a line «Рішення власника (YYYY-MM-DD): …» with the owner\'s decision (pr-pipeline skill, §2).',
    );
  }
  const { ok, bad } = technicalDecisions(body);
  for (const l of bad) {
    problems.push(`«${l.slice(0, 80)}» is not «Технічне рішення (YYYY-MM-DD; схвалено незалежним рецензентом, review <id>): …»: it needs the number of the review that approved it.`);
  }
  if (reviewIds) {
    for (const d of ok) {
      if (!reviewIds.has(d.reviewId)) problems.push(`«Технічне рішення» cites review ${d.reviewId}, but it is not a review on this PR.`);
    }
  }
  return problems;
}
