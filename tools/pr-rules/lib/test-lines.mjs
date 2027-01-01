// How a test is recognised in a diff: shared by the reviewer-patch check (`review-pr` §7, lib/reviewer-patches.mjs)
// and the warning on weakened tests (CICD-02@PoC item 2, lib/weakened-tests.mjs).
export const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?(?:\.snap)?$/;
const OFF = 'skip|only|todo|fails|fixme|skipIf|runIf';
export const DISABLED_TEST = new RegExp(
  `(?:\\.\\s*|\\[\\s*['"\`])(?:${OFF})\\b|\\b(?:it|test|describe)\\s*\\.\\s*fail\\b|\\b[xf](?:it|test|describe)\\s*\\(`,
);
export const REMOVED_TEST = /^\s*(?:it|test|describe)\b[\w.\s]*[(`]/;
export const REMOVED_ASSERTION = /\bexpect(?:\.\w+)*\s*\(|\bassert(?:\.\w+)*\s*\(/;
const FILE_HEADER = /^(?:diff --git |index |--- |\+\+\+ |new file mode |deleted file mode |old mode |new mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to |Binary files |GIT binary patch)/;

/** Added and removed lines of a unified diff, by hunk line counts (a line of content can start with `++` or `--`). */
export function changedLines(diff) {
  const lines = [];
  const unparsed = [];
  let file = '';
  let oldLeft = 0;
  let newLeft = 0;
  for (const raw of String(diff).split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (oldLeft <= 0 && newLeft <= 0) {
      const m = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (line.startsWith('diff --git ') || line.startsWith('+++ ')) file = line;
      if (m) {
        oldLeft = m[1] === undefined ? 1 : Number(m[1]);
        newLeft = m[2] === undefined ? 1 : Number(m[2]);
      } else if (line !== '' && !line.startsWith('\\') && !FILE_HEADER.test(line)) unparsed.push(line);
      continue;
    }
    if (line.startsWith('\\')) continue;
    if (line.startsWith('+')) {
      newLeft -= 1;
      lines.push(['+', line.slice(1), file]);
    } else if (line.startsWith('-')) {
      oldLeft -= 1;
      lines.push(['-', line.slice(1), file]);
    } else {
      oldLeft -= 1;
      newLeft -= 1;
    }
  }
  return { lines, unparsed };
}

/**
 * A test call whose title changed (same line, another literal title without `${…}`) is a text patch, not a
 * removal. One added line pairs with one removed line of the same file (a test moved to another file is a removal).
 * `lines` as `changedLines` returns them; the result answers for one removed line and uses up its pair.
 */
export function retitlePairs(lines) {
  const TITLE = /^(\s*(?:it|test|describe)\b[\w.]*\s*\(\s*)(['"`])(?:\\.|(?!\2)[^$\\]|\$(?!\{))*\2/;
  const untitled = (b, file) => (TITLE.test(b) ? `${file}\0${b.replace(TITLE, '$1""').trim()}` : null);
  const spare = new Map();
  for (const [sign, body, file] of lines) {
    const key = sign === '+' ? untitled(body, file) : null;
    if (key !== null) spare.set(key, (spare.get(key) ?? 0) + 1);
  }
  return (body, file) => {
    const key = untitled(body, file);
    if (key === null || !spare.get(key)) return false;
    spare.set(key, spare.get(key) - 1);
    return true;
  };
}
