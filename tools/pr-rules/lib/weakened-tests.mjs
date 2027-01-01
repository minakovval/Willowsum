// CICD-02@PoC item 2: a light PR gets no review, so CI says when it weakens an existing test without saying why.
// Owner decision 2026-12-28: for the first week it only warns — nothing here may change an exit code.
// The patches and the body are untrusted text: read line by line, never run; the caller escapes what it prints.
import { bodyLines } from './sp-line.mjs';
import { REMOVED_ASSERTION, REMOVED_TEST, TEST_FILE, changedLines, retitlePairs } from './test-lines.mjs';

export const EXPLAIN_LINE = 'Змінені тести: <ID вимоги> — <причина, щонайменше 20 символів>';
const MAX_WARNINGS = 10;
const MAX_EXAMPLES = 3;
const MAX_EXAMPLE = 80;
const MAX_MATCHED = 2000; // a diff line is untrusted: the patterns read its start only
// Narrower than the reviewer patches' DISABLED_TEST, which fails closed: here the marker stands on a test call, so a
// property (`x.skip`), a spread (`...only`), a comment and `fit(` of the product code are not noise on a light PR.
const OFF = '(?:skip|only|todo|fails|fixme|skipIf|runIf)\\b';
const ADDED_SKIP = new RegExp(
  [
    `\\b(?:it|test|describe|suite|context|ctx|t)(?:\\.\\w+)*\\s*(?:\\.\\s*|\\[\\s*['"\`])${OFF}`,
    `^\\s*\\.\\s*${OFF}\\s*\\(`, // the marker on its own line of a chain
    '\\b(?:it|test|describe)\\s*\\.\\s*fail\\b',
    '\\b[xf](?:it|test|describe)\\s*\\(\\s*[\'"`]',
  ].join('|'),
);
const COMMENT = /^\s*(?:\/\/|\*)/;
const CANDIDATE = /^ {0,3}(?:[-*] {1,4})?(?:\*\*)?Змінені тести(?=[ \t:*]|$)/iu;
const LINE = /^ {0,3}(?:[-*] {1,4})?(?:\*\*)?Змінені тести:(?:\*\*)?[ \t]{0,4}([A-Z][A-Z0-9]*-\d{2}[a-z]?)(?:@[A-Za-z0-9.-]{1,20}(?: v\d)?)?[ \t]{1,4}[—–-][ \t]{1,4}(\S.*)$/u;

const isTest = (name) => TEST_FILE.test(String(name ?? '').toLowerCase()) && !String(name).startsWith('evaluator/');

/** `explained`: one valid line; `malformed`: a line that tries to be it and none that is. */
function explanation(body, ids) {
  const candidates = bodyLines(body).filter((l) => CANDIDATE.test(l));
  const explained = candidates.some((l) => {
    const m = l.length <= 1000 ? LINE.exec(l) : null;
    return m !== null && (!ids || ids.has(m[1])) && m[2].trim().length >= 20;
  });
  return { explained, malformed: !explained && candidates.length > 0 };
}

/**
 * Warnings for the test files of a PR: `files` as the API lists them (`patch` holds the hunks only), `body` of the PR,
 * `truncated`: the list is incomplete, `ids`: the existing requirement IDs.
 * A removed line that some test file of the PR adds again (trimmed, one to one) only moved; neither side counts.
 * @returns {string[]} empty when nothing is weakened or the body explains it
 */
export function weakenedTests({ files = [], body, truncated = false, ids }) {
  const { explained, malformed } = explanation(body, ids);
  if (explained) return [];
  const found = new Map(); // file → { kind → count, examples } or a ready note
  const notes = [];
  const parsed = [];
  for (const f of files) {
    const { filename, previous_filename: previous, status } = f;
    if (!isTest(filename)) {
      if (status === 'renamed' && isTest(previous)) notes.push(`${previous}: renamed to a non-test name (${filename}), its tests no longer run`);
      continue;
    }
    if (status === 'removed') {
      notes.push(`${filename}: the test file was removed`);
      continue;
    }
    const changes = f.changes ?? (f.additions ?? 0) + (f.deletions ?? 0);
    if (!f.patch) {
      if (changes > 0) notes.push(`${filename}: could not be checked (no diff for it, too large or binary)`);
      continue;
    }
    const { lines, unparsed } = changedLines(f.patch);
    if (unparsed.length) notes.push(`${filename}: could not be checked (a diff line outside a hunk)`);
    parsed.push({ filename, lines });
  }

  const count = (map, key, by) => map.set(key, (map.get(key) ?? 0) + by);
  const added = new Map();
  const removed = new Map();
  for (const { lines } of parsed) {
    for (const [sign, text] of lines) count(sign === '+' ? added : removed, text.trim(), 1);
  }
  // How many lines of each text moved: a pair takes one removed and one added line.
  const moved = (side) => new Map([...side].map(([text]) => [text, Math.min(added.get(text) ?? 0, removed.get(text) ?? 0)]));
  const movedFrom = moved(removed);
  const movedTo = moved(added);
  const take = (map, text) => {
    if (!map.get(text)) return false;
    count(map, text, -1);
    return true;
  };

  for (const { filename, lines } of parsed) {
    const left = lines.filter(([sign, text]) => !take(sign === '+' ? movedTo : movedFrom, text.trim()));
    const retitled = retitlePairs(left);
    const kinds = new Map();
    const examples = [];
    for (const [sign, line, file] of left) {
      const text = line.slice(0, MAX_MATCHED);
      let kind;
      if (sign === '+') kind = !COMMENT.test(text) && ADDED_SKIP.test(text) ? 'added skip/only/todo' : null;
      else if (REMOVED_TEST.test(text)) kind = retitled(text, file) ? null : 'removed or changed test';
      else kind = REMOVED_ASSERTION.test(text) ? 'removed or changed assertion' : null;
      if (!kind) continue;
      count(kinds, kind, 1);
      const example = text.trim();
      if (examples.length < MAX_EXAMPLES) examples.push(`«${example.length > MAX_EXAMPLE ? `${example.slice(0, MAX_EXAMPLE)}…` : example}»`);
    }
    if (kinds.size) found.set(filename, `${filename}: ${[...kinds].map(([k, n]) => `${n} ${k}`).join(', ')}; e.g. ${examples.join(', ')}`);
  }

  const out = [
    ...(malformed ? [`The «Змінені тести» line is not «${EXPLAIN_LINE}» with an existing requirement ID.`] : []),
    ...(truncated ? ['Test weakened? The file list is truncated: the other test files could not be checked.'] : []),
    ...[...notes, ...found.values()].map((w) => `Test weakened? ${w}`),
  ];
  if (out.length <= MAX_WARNINGS) return out;
  return [...out.slice(0, MAX_WARNINGS - 1), `Test weakened? ${out.length - MAX_WARNINGS + 1} more warnings not shown.`];
}

/**
 * Print the warnings and, when there are any, write the summary block. It never throws and never sets an exit code:
 * `input` may be a function, so that its own errors are caught here too.
 */
export function warnWeakenedTests(input, { print, write, check = weakenedTests }) {
  try {
    const value = typeof input === 'function' ? input() : input;
    if (!value) return;
    const warnings = check(value);
    for (const w of warnings) print(w);
    if (warnings.length) {
      write?.(
        [
          '**Послаблені тести без пояснення** (CICD-02 п. 2): це лише попередження, перевірка від нього не червоніє.',
          '',
          `Попереджень: ${warnings.length}, деталі — в анотаціях задачі. Якщо тест змінено разом із вимогою, додайте в опис PR рядок (не в коментарі й не в коді):`,
          '',
          `\`${EXPLAIN_LINE}\``,
        ].join('\n'),
      );
    }
  } catch {
    try {
      print('The check of weakened tests failed; it only warns, so nothing else changes.');
    } catch {
      // nothing left to say
    }
  }
}
