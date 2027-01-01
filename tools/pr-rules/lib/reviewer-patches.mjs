// Owner decision 2026-11-19 (log: docs/decisions/log/2026-11-19-owner-reviewer-patch-paths.md): what a reviewer
// patch must not touch or add. The rule text is `review-pr` §7; this helper checks what can be checked from the
// files and the unified diff of the reviewer's commit. It fails closed: what it cannot read is a violation.
import path from 'node:path';
import { categoriesOf } from './paths.mjs';
import { DISABLED_TEST, REMOVED_ASSERTION, REMOVED_TEST, TEST_FILE, changedLines, retitlePairs } from './test-lines.mjs';

// Lead decision 2026-11-19 (#595): the name starts with `isolation` or has a `security` / `sec<N>…` part.
// A bare `sec` part counts too (`calc.sec.test.ts`, `bud14-rules-sec.it.test.ts`).
const SECURITY_NAME = /^isolation|(?:^|[-._])(?:security|sec(?:\d+[a-z0-9]*)?)[-._]/;
// Owner decision 2026-11-19, item 3а: security tests by content whose name has no such word, listed by name
// (each read and confirmed): the guards of the isolation event trigger, the telemetry redaction of personal data,
// and the leak-check helper with its guard, the migration bypass, no-network and append-only checks. A new one is added here.
const SECURITY_BY_CONTENT = new Set([
  'adr0013-append-only.it.test.ts',
  'bypass.it.test.ts',
  'guard.it.test.ts',
  'guard-coverage.it.test.ts',
  'guard-gates.it.test.ts',
  'leak-check-guard.test.ts',
  'leak-text.test.ts',
  'no-network-loaded.test.ts',
  'no-network.test.ts',
  'redaction.test.ts',
]);
const E2E = /^apps\/web\/e2e\//; // owner, item 1а: e2e tests stay open
// Any folder: Claude Code also loads a nested CLAUDE.md, CLAUDE.local.md and `.claude/`.
const RULE_FILE = /(?:^|\/)(?:agents|claude)(?:\.local)?\.md$|(?:^|\/)\.claude(?:\/|$)/;
// security-review §0 «Light confirmation», the directive list.
const DIRECTIVE =
  /eslint-(?:disable|enable)|\/\*\s*(?:eslint|globals?)\s|@ts-(?:ignore|expect-error|nocheck)|@(?:vitest|jest)-environment|gitleaks:allow|prettier-ignore|(?:istanbul|c8|v8)\s+ignore|@type(?:def)?\b|^#!/i;
// Removing these changes what a test file runs under (#597); removing `eslint-disable` or `@ts-ignore` only tightens.
const REMOVED_DIRECTIVE = /eslint-enable|@(?:vitest|jest)-environment/i;
const DOC_FILE = /\.mdx?\s*$/i; // prose may mention `.skip` or `@type`; a document runs nothing

/** The path as git stores it: no `./`, no `a/../`, `\` as `/`. */
const normalize = (p) => path.posix.normalize(String(p).replace(/\\/g, '/')).replace(/^\.\//, '');

/** Why a path is closed to reviewer patches, or `null`. Names are compared without case (macOS, Windows checkouts). */
export function forbiddenPathReason(rawPath) {
  const p = normalize(rawPath);
  if (p === '..' || p.startsWith('../') || p.startsWith('/')) return 'path outside the repository';
  const lower = p.toLowerCase();
  if (categoriesOf(p).length > 0 || categoriesOf(lower).length > 0) return 'sensitive path';
  if (RULE_FILE.test(lower)) return 'rule file';
  const name = lower.slice(lower.lastIndexOf('/') + 1);
  if (TEST_FILE.test(name) && !E2E.test(lower) && (SECURITY_NAME.test(name) || SECURITY_BY_CONTENT.has(name.replace(/\.snap$/, '')))) {
    return 'security test';
  }
  return null;
}

/**
 * Violations of `review-pr` §7 in a reviewer commit: `files` = [{ filename, previous_filename?, status? }],
 * `diff` = unified diff with its `@@` hunk headers (`git show`, or the `patch` fields of the API joined).
 */
export function reviewerPatchViolations(files, diff = '') {
  const out = [];
  for (const f of files) {
    for (const p of [f.filename, f.previous_filename].filter(Boolean)) {
      const why = forbiddenPathReason(p);
      if (why) out.push(`${p}: ${why}`);
    }
    if (f.status === 'removed' && TEST_FILE.test(String(f.filename).toLowerCase())) out.push(`removed test file: ${f.filename}`);
    // A rename to a name the runner does not collect (`a.test.ts` → `a.md`) removes the test without a hunk.
    if (f.previous_filename && TEST_FILE.test(String(f.previous_filename).toLowerCase()) && !TEST_FILE.test(String(f.filename).toLowerCase())) {
      out.push(`test file renamed to a non-test name: ${f.previous_filename} -> ${f.filename}`);
    }
  }
  const { lines, unparsed } = changedLines(diff ?? '');
  if (unparsed.length > 0) out.push(`diff line outside a hunk, cannot check: ${unparsed[0].trim()}`);
  const retitled = retitlePairs(lines);
  for (const [sign, body, file] of lines) {
    if (sign === '-' && REMOVED_TEST.test(body) && retitled(body, file)) continue;
    const prose = DOC_FILE.test(file);
    if (sign === '+' && !prose && DISABLED_TEST.test(body)) out.push(`added skip/only/todo: ${body.trim()}`);
    if (sign === '+' && !prose && DIRECTIVE.test(body)) out.push(`added directive comment: ${body.trim()}`);
    if (sign === '-' && !prose && REMOVED_DIRECTIVE.test(body)) out.push(`removed directive comment: ${body.trim()}`);
    if (sign === '-' && REMOVED_TEST.test(body)) out.push(`removed or changed test: ${body.trim()}`);
    else if (sign === '-' && REMOVED_ASSERTION.test(body)) out.push(`removed or changed assertion: ${body.trim()}`);
  }
  return out;
}
