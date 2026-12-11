// PRC-02 (owner decision 2026-12-03, SP standard, sections 1–3): the SP line of a PR body, read strictly.
//   «SP: 5 (P10 600 · P50 1 000 · P90 1 800 рядків)» — SP and the blind estimate of diff lines (integers).
// The body is untrusted input: the text is split into lines, comments and code fences are dropped, every regex is
// anchored and bounded (no nested quantifier, digits capped), no eval. One parser for the description check and
// `tools/token-report` (records.mjs re-exports it).
export const FIB = [1, 2, 3, 5, 8, 13, 21, 34];
const MAX_LINE = 300;
const MAX_LINES = 20000;
export const MAX_P = 1_000_000;

/** SP of the owner's standard: (lines / 100)^0.72, the nearest Fibonacci number (100 → 1, 1 000 → 5, 3 500 → 13). */
export function spOfLines(lines) {
  const x = (lines / 100) ** 0.72;
  return FIB.reduce((best, f) => (Math.abs(f - x) < Math.abs(best - x) ? f : best), FIB[0]);
}

// An integer: up to 7 digits, or groups of three after a space / no-break space (`1 000`, `1 000 000`).
const NUM = '(\\d{1,3}(?:[ \\u00a0\\u202f]\\d{3}){1,2}|\\d{1,7})';
const SEP = '[ \\t]{0,3}[·,;/][ \\t]{0,3}';
const SP_LINE = new RegExp(
  `^[ \\t]{0,8}(?:[-*][ \\t]{1,4})?(?:\\*\\*)?SP:?(?:\\*\\*)?:?[ \\t]{0,4}(\\d{1,2})[ \\t]{0,4}\\([ \\t]{0,3}P10[ \\t]{1,3}${NUM}${SEP}P50[ \\t]{1,3}${NUM}${SEP}P90[ \\t]{1,3}${NUM}(?:[ \\t]{1,3}рядків)?[ \\t]{0,3}\\)[ \\t]{0,8}$`,
);
// A line that tries to be the SP line (so a typo is an error, not silence): «SP:» or «SP 5» at its start.
const CANDIDATE = /^[ \t]{0,8}(?:[-*][ \t]{1,4})?(?:\*\*)?SP(?::|[ \t]{1,4}\d)/;
/** A plan file name: `poc-wave-N.md` (waves 1–3) or `wave-N.md` (later plans); N in group 1. Shared with tools/token-report. */
export const PLAN_FILE_NAME = /^(?:poc-)?wave-(\d{1,2})\.md$/;
const PLAN_NAME_SRC = '(?:poc-)?wave-(\\d{1,2})\\.md';
const PLAN_LINE = new RegExp(
  `^[ \\t]{0,8}(?:[-*][ \\t]{1,4})?(?:\\*\\*)?Рядок плану:(?:\\*\\*)?[ \\t]{0,4}(?:docs/plans/)?${PLAN_NAME_SRC}(?:[ \\t]|$)`,
);

const toInt = (s) => Number(s.replace(/[ \u00a0\u202f]/g, ''));

/** The text without HTML comments, in one pass (a lazy regex is quadratic on many unclosed `<!--`). */
function stripComments(text) {
  let out = '';
  let at = 0;
  for (;;) {
    const open = text.indexOf('<!--', at);
    if (open < 0) return out + text.slice(at);
    out += text.slice(at, open);
    const close = text.indexOf('-->', open + 4);
    if (close < 0) return out; // an unclosed comment runs to the end, as in Markdown
    at = close + 3;
  }
}

/** The body's lines outside HTML comments and code fences (bounded). */
export function bodyLines(body) {
  const text = typeof body === 'string' ? body.replace(/\r\n?/g, '\n') : '';
  const lines = stripComments(text).split('\n', MAX_LINES);
  const out = [];
  let fence = false;
  for (const line of lines) {
    if (/^[ \t]{0,3}(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (!fence) out.push(line);
  }
  return out;
}

/**
 * Read the SP line (`readSp` is the same without `state`). Returns { value: {sp, p10, p50, p90} | null, state, warning? } with state
 * `ok` | `missing` | `malformed` (a line that tries to be the SP line but is not, or two of them).
 * Valid: SP ∈ Fibonacci {1…34}, 0 < P10 ≤ P50 ≤ P90 ≤ 1 000 000, all integers. An SP that differs from the standard
 * for P50 is kept as written, with a warning.
 */
export function readSpState(body) {
  const candidates = bodyLines(body).filter((l) => CANDIDATE.test(l));
  if (candidates.length === 0) {
    return { value: null, state: 'missing', warning: 'no line «SP: N (P10 a · P50 b · P90 c рядків)» in the PR body' };
  }
  if (candidates.length > 1) {
    return { value: null, state: 'malformed', warning: `more than one «SP:» line in the PR body (${candidates.length}): keep one` };
  }
  const line = candidates[0];
  const m = line.length <= MAX_LINE ? SP_LINE.exec(line) : null;
  if (!m) {
    return { value: null, state: 'malformed', warning: `the SP line «${line.trim().slice(0, 80)}» is not «SP: N (P10 a · P50 b · P90 c рядків)» with whole numbers` };
  }
  const [sp, p10, p50, p90] = [Number(m[1]), toInt(m[2]), toInt(m[3]), toInt(m[4])];
  if (!FIB.includes(sp) || !(p10 > 0 && p10 <= p50 && p50 <= p90 && p90 <= MAX_P)) {
    return { value: null, state: 'malformed', warning: `the SP line «${line.trim()}» is not SP ∈ {${FIB.join(', ')}} with 0 < P10 ≤ P50 ≤ P90 ≤ ${MAX_P}` };
  }
  const value = { sp, p10, p50, p90 };
  const want = spOfLines(p50);
  return want === sp
    ? { value, state: 'ok' }
    : { value, state: 'ok', warning: `SP ${sp} differs from the standard for P50 ${p50} lines (${want}); kept as written` };
}

/** The shape token-report reads: { value, warning? } without the state. */
export function readSp(body) {
  const { value, warning } = readSpState(body);
  return warning ? { value, warning } : { value };
}

/**
 * Wave 3 and later (owner decision 2026-12-03): a PR whose «Рядок плану: wave-N.md …» line has N ≥ 3. Since the owner
 * decision of 2026-12-11 every PR must carry SP, so the description check no longer uses this (kept for its tests).
 * (plans of waves 1–3 are named poc-wave-N.md, later ones wave-N.md; both names count).
 */
export function requiredFor(body) {
  // Any plan row of wave 3 or later counts: an older row placed first must not lift the rule.
  return bodyLines(body).some((line) => {
    const m = PLAN_LINE.exec(line);
    return m !== null && Number(m[1]) >= 3;
  });
}

/**
 * Problems and warnings of a body for the description check. Error: a malformed or doubled SP line; a missing line
 * in any PR (owner decision 2026-12-11: every piece of work is estimated — process, defect and scope-change PRs
 * too, with or without a plan row; before it, only PRs of wave 3 or later). Warning: SP off the standard.
 */
export function spProblems(body) {
  const sp = readSpState(body);
  const problems = [];
  const warnings = [];
  if (sp.state === 'malformed') problems.push(sp.warning);
  else if (sp.state === 'missing') {
    problems.push(
      `Every PR is estimated (owner decision 2026-12-11): add «SP: N (P10 a · P50 b · P90 c рядків)» under «Size estimate (SP)» — your own blind estimate of the diff lines when the PR has no plan row. No «SP: N (P10 …)» line found.`,
    );
  } else if (sp.warning && sp.state === 'ok') warnings.push(sp.warning);
  return { problems, warnings };
}
