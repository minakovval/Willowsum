// АН-2, АН-3 (docs/plans/release-dev-analytics.md, рядок A2; owner answer Q-080 «а»: each rule works from the day its PR
// is merged, older PRs are not touched). The PR body carries:
//   «Напрям: <name>» — one of the 17 PR directions of docs/process/directions.json; checked against the PR's files;
//   «Рядок плану: wave-N.md …» or «Рядок плану: поза планом» (a line «Поза планом …» also counts);
//   «PR-продовження: #N[, #M]» — optional (card Б21): each named PR exists (the network part is in index.mjs).
// SP for the group «Продукт» is already required of every PR (sp-line.mjs, owner decision 2026-12-11); the label
// `size-exception` and the owner's quote are checked by merge-ready (`labelTrust`), not here.
// The body is untrusted input: lines outside comments and code fences, anchored bounded regexes, no eval.
import { directionNames, mainDirection, unmappedFolders } from './directions.mjs';
import { bodyLines } from './sp-line.mjs';

/** The day the rules start (Q-080 «а»: the merge day of the PR that introduced them); a PR created before it is not checked. */
export const DIRECTION_RULES_START = '2026-12-19T00:00:00Z';
const MAX_LINE = 300;

/** Do the rules apply to a PR created at `createdAt`? Without a valid date they do not (old PRs are not touched). */
export const rulesApply = (createdAt) => {
  const t = Date.parse(createdAt ?? '');
  return Number.isFinite(t) && t >= Date.parse(DIRECTION_RULES_START);
};

const MARK = String.raw`^[ \t]{0,8}(?:[-*][ \t]{1,4})?(?:\*\*)?`;
const DIRECTION_CANDIDATE = new RegExp(`${MARK}Напрям(?=[ \\t:*]|$)`, 'iu');
const DIRECTION_LINE = new RegExp(`${MARK}Напрям:(?:\\*\\*)?[ \\t]{0,4}(\\S[^\\n]{0,150}?)[ \\t]{0,4}$`, 'u');
const PLAN_ROW = new RegExp(`${MARK}Рядок плану:(?:\\*\\*)?[ \\t]{0,4}(?:docs/plans/)?(?:(?:poc-)?wave-\\d{1,2}\\.md(?:[ \\t]|$)|поза планом(?![\\p{L}]))`, 'iu');
const PLAN_OUT = new RegExp(`${MARK}Поза планом(?![\\p{L}])`, 'iu');
const CONT_CANDIDATE = new RegExp(`${MARK}PR-продовження(?=[ \\t:*]|$)`, 'iu');
const CONT_LINE = new RegExp(`${MARK}PR-продовження:(?:\\*\\*)?[ \\t]{0,4}(#\\d{1,6}(?:[ \\t]{0,3},[ \\t]{0,3}#\\d{1,6}){0,9})[ \\t]{0,4}$`, 'u');
const SHAPE = `«Напрям: <один із ${directionNames().length} напрямів docs/process/directions.json>» (e.g. «Напрям: Перевірки процесу й CI»)`;

/** { value, problem } of the «Напрям:» line: value is a direction name or null. */
export function readDirection(body) {
  const candidates = bodyLines(body).filter((l) => DIRECTION_CANDIDATE.test(l));
  if (candidates.length === 0) return { value: null, problem: `The PR body has no ${SHAPE} line (АН-2).` };
  if (candidates.length > 1) return { value: null, problem: `The PR body has ${candidates.length} «Напрям» lines: keep one, ${SHAPE}.` };
  const line = candidates[0];
  const m = line.length <= MAX_LINE ? DIRECTION_LINE.exec(line) : null;
  if (!m || !directionNames().includes(m[1])) return { value: null, problem: `The line «${line.trim().slice(0, 80)}» is not ${SHAPE}: the name must be exactly one of the PR directions.` };
  return { value: m[1], problem: null };
}

/** Changed files in the shape `mainDirection` reads: `{ path, lines }` from the API's `additions`/`deletions` (or a ready `lines`). */
export const directionFiles = (files) =>
  files.map((f) => ({ path: f.filename, lines: Number.isInteger(f.lines) ? f.lines : (f.additions ?? 0) + (f.deletions ?? 0) }));

/**
 * АН-2: «Напрям:» line present, valid, equal to the direction the files give (≥ 60 % of the counted lines), and no
 * folder without a direction. `files`: the changed files; without them only the line is read. `truncated`: the list is incomplete,
 * the comparison is skipped.
 */
export function directionProblems(body, files, { truncated = false, notice = console.log } = {}) {
  const problems = [];
  const { value, problem } = readDirection(body);
  if (problem) problems.push(problem);
  if (!files) return problems;
  const names = files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
  const unmapped = unmappedFolders(names);
  if (unmapped.length) {
    problems.push(`The PR touches folders that no direction has: ${unmapped.slice(0, 10).join(', ')}. Add them to docs/process/directions.json (АН-1 rule 7) in this PR.`);
  }
  if (value && truncated) notice('::notice::File list truncated: the «Напрям:» line was not compared with the files.');
  if (value && !truncated) {
    const main = mainDirection(directionFiles(files), { authorLine: value });
    if (main.by === 'files' && main.direction !== value) {
      problems.push(`«Напрям: ${value}» does not match the files: ${Math.round(main.share * 100)} % of the counted lines are in «${main.direction}». Write «Напрям: ${main.direction}» or split the PR.`);
    }
  }
  return problems;
}

/** АН-3: the PR names its plan row («Рядок плану: wave-N.md …») or says «поза планом». */
export function planProblems(body) {
  const lines = bodyLines(body);
  if (lines.some((l) => l.length <= MAX_LINE && (PLAN_ROW.test(l) || PLAN_OUT.test(l)))) return [];
  return ['The PR body has no plan line: «Рядок плану: wave-N.md №R» or «Рядок плану: поза планом» (АН-3).'];
}

/** The optional «PR-продовження:» line: { numbers, problem }; `numbers` are PR numbers to look up. */
export function readContinuation(body) {
  const candidates = bodyLines(body).filter((l) => CONT_CANDIDATE.test(l));
  if (candidates.length === 0) return { numbers: [], problem: null };
  if (candidates.length > 1) return { numbers: [], problem: `The PR body has ${candidates.length} «PR-продовження» lines: keep one.` };
  const line = candidates[0];
  const m = line.length <= MAX_LINE ? CONT_LINE.exec(line) : null;
  if (!m) return { numbers: [], problem: `The line «${line.trim().slice(0, 80)}» is not «PR-продовження: #N» (one or more PR numbers, comma-separated).` };
  return { numbers: [...new Set(m[1].match(/\d+/g).map(Number))], problem: null };
}

const PLAN_CANDIDATE = new RegExp(`${MARK}Рядок плану(?=[ \\t:*]|$)`, 'iu');

/**
 * Description-check problems of the rules above; `createdAt` is the PR's creation time (a PR created before the start
 * day is not checked). `optional` (documents-only PR): a line is checked only when the body has it.
 */
export function lineProblems(body, { files, truncated = false, createdAt, notice, optional = false } = {}) {
  if (!rulesApply(createdAt)) return [];
  const has = (re) => !optional || bodyLines(body).some((l) => re.test(l));
  const { problem } = readContinuation(body);
  return [
    ...(has(DIRECTION_CANDIDATE) ? directionProblems(body, files, { truncated, ...(notice && { notice }) }) : []),
    ...(has(PLAN_CANDIDATE) ? planProblems(body) : []),
    ...(problem ? [problem] : []),
  ];
}

/** Problems for the named continuation PRs that do not exist (`exists(n)` → boolean); `self` is this PR's number. */
export async function continuationProblems(body, exists, { self, createdAt } = {}) {
  if (!rulesApply(createdAt)) return [];
  const out = [];
  for (const n of readContinuation(body).numbers) {
    if (n === self) out.push(`«PR-продовження: #${n}» names this PR itself.`);
    else if (!(await exists(n))) out.push(`«PR-продовження: #${n}»: no such PR.`);
  }
  return out;
}
