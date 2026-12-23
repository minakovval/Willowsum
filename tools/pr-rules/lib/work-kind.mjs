// CICD-01 FR 2, owner decision 2026-12-07 (docs/decisions/log/2026-12-07-owner-work-kind-line.md): every PR body
// carries one «Вид роботи:» line, so the dashboard and token-report split the spending by what the PR says, not by
// guessing from the title and labels. The body is untrusted input: lines outside comments and code fences only
// (`bodyLines`), anchored bounded regexes, the value from a closed list.
import { bodyLines } from './sp-line.mjs';

/** The values, in the order the template lists them. `tools/token-report` and the dashboard read the same words. */
export const WORK_KINDS = ['робота', 'дефект', 'накладні', 'зміна обсягу'];
const MAX_LINE = 200;
// A line that tries to be the work-kind line: «Вид роботи» at its start (after an optional list marker or bold), in
// any letter case, so a wrong-case label gets «is not …», not «no line».
const CANDIDATE = /^[ \t]{0,8}(?:[-*][ \t]{1,4})?(?:\*\*)?Вид роботи(?=[ \t:*]|$)/iu;
const LINE = new RegExp(`^[ \\t]{0,8}(?:[-*][ \\t]{1,4})?(?:\\*\\*)?Вид роботи:(?:\\*\\*)?[ \\t]{0,4}(${WORK_KINDS.join('|')})[ \\t]{0,4}$`, 'u');
const SHAPE = `«Вид роботи: ${WORK_KINDS.join(' | ')}» (one value, lower case, e.g. «Вид роботи: робота»)`;

/** { value, problem }: value is one of WORK_KINDS or null; problem explains a missing, doubled or malformed line. */
export function readWorkKind(body) {
  const candidates = bodyLines(body).filter((l) => CANDIDATE.test(l));
  if (candidates.length === 0) return { value: null, problem: `The PR body has no ${SHAPE} line (owner decision 2026-12-07; template «Size estimate (SP)»).` };
  if (candidates.length > 1) return { value: null, problem: `The PR body has ${candidates.length} «Вид роботи» lines: keep one, ${SHAPE}.` };
  const line = candidates[0];
  const m = line.length <= MAX_LINE ? LINE.exec(line) : null;
  if (!m) return { value: null, problem: `The line «${line.trim().slice(0, 80)}» is not ${SHAPE}.` };
  return { value: m[1], problem: null };
}

/** Does the body try to have the line (valid or not)? */
export const hasWorkKindLine = (body) => bodyLines(body).some((l) => CANDIDATE.test(l));

/** Problems for the description check: empty when the body has exactly one valid line. */
export const workKindProblems = (body) => {
  const { problem } = readWorkKind(body);
  return problem ? [problem] : [];
};
