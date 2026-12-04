// NFR-15 FR 22: a new dependency needs a written justification in the pull request (or an architecture decision it
// links). The new dependencies are read from the PR's diff of the lock file (pnpm-lock.yaml, `importers:`) and of
// every package.json; the body lists each one with its reason under «## New dependencies».
//
// The diff and the body are untrusted input: lines are split and capped, every regex is anchored and bounded, no eval.
// A lock file or package.json whose diff GitHub did not return (too large) fails closed: the section must then exist
// and say what was added (or that nothing was).

export const DEPENDENCY_SECTION = 'New dependencies';

/** Fewest characters of reason a justification line carries besides the package name and list punctuation. */
export const MIN_REASON = 20;

const MAX_LINES = 200000;
const LOCK_FILE = /(^|\/)pnpm-lock\.yaml$/;
const PACKAGE_JSON = /(^|\/)package\.json$/;
const DEP_SECTIONS = new Set(['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']);
// A package name: optional scope, npm's allowed characters, bounded.
const NAME = "(?:@[a-z0-9][a-z0-9._~-]{0,213}\\/)?[a-z0-9._~-][a-z0-9._~-]{0,213}";
const LOCK_NAME_LINE = new RegExp(`^\\+ {6}'?(${NAME})'?:[ \\t]*$`);
const LOCK_SPECIFIER_LINE = /^\+ {8}specifier:[ \t]{0,4}(\S.{0,300})$/;
const LOCK_REMOVED_NAME = new RegExp(`^- {6}'?(${NAME})'?:[ \\t]*$`);
const PKG_ENTRY = new RegExp(`^([+ -]) {4}"(${NAME})":[ \\t]{0,4}"([^"]{0,300})",?[ \\t]*$`);
const PKG_SECTION_OPEN = /^[+ -] {2}"([A-Za-z]{1,40})":[ \t]{0,4}\{[ \t]*$/;
const PKG_SECTION_CLOSE = /^[+ -] {2}\},?[ \t]*$/;
// A version spec of a dependency (not a script or an engine); internal workspace links are not new dependencies.
const SPEC = /^(?:[\^~]|[<>]=?|=)?[ \t]{0,2}v?\d|^(?:npm|catalog|github|git\+|git:|https?|file|jsr):|^\*$|^latest$|^next$/;
const INTERNAL = /^(?:workspace|link):/;

const linesOf = (patch) => (typeof patch === 'string' ? patch.replace(/\r\n?/g, '\n').split('\n', MAX_LINES) : []);

/** New direct dependencies in a pnpm-lock.yaml patch: a name added under an importer together with its `specifier`. */
export function newFromLockPatch(patch) {
  const lines = linesOf(patch);
  const added = new Set();
  const removed = new Set();
  for (let i = 0; i < lines.length; i++) {
    const r = LOCK_REMOVED_NAME.exec(lines[i]);
    if (r && /^- {8}specifier:/.test(lines[i + 1] ?? '')) removed.add(r[1]);
    const m = LOCK_NAME_LINE.exec(lines[i]);
    if (!m) continue;
    const spec = LOCK_SPECIFIER_LINE.exec(lines[i + 1] ?? '');
    if (!spec || INTERNAL.test(spec[1].replace(/^'|'$/g, ''))) continue;
    added.add(m[1]);
  }
  return [...added].filter((n) => !removed.has(n));
}

/**
 * New dependencies in a package.json patch: an entry added under dependencies / devDependencies /
 * optionalDependencies / peerDependencies whose name the patch does not also remove (a version change). When the hunk
 * does not show which section an entry is in, an entry whose value is a version spec counts (fail closed).
 */
export function newFromPackagePatch(patch) {
  const added = new Set();
  const removed = new Set();
  let section = null;
  for (const line of linesOf(patch)) {
    if (line.startsWith('@@')) {
      section = null;
      continue;
    }
    const open = PKG_SECTION_OPEN.exec(line);
    if (open) {
      section = open[1];
      continue;
    }
    if (PKG_SECTION_CLOSE.test(line)) {
      section = '';
      continue;
    }
    const e = PKG_ENTRY.exec(line);
    if (!e) continue;
    const [, sign, name, value] = e;
    if (INTERNAL.test(value)) continue;
    const isDep = section === null ? SPEC.test(value) : DEP_SECTIONS.has(section);
    if (!isDep) continue;
    if (sign === '+') added.add(name);
    else if (sign === '-') removed.add(name);
  }
  return [...added].filter((n) => !removed.has(n));
}

/**
 * The PR's new dependencies from its changed files (as the API lists them, with `patch`).
 * @returns {{ names: string[], unread: string[] }} `unread`: changed lock files and package.json without a patch
 */
export function newDependencies(files) {
  const names = new Set();
  const unread = [];
  for (const f of files ?? []) {
    const name = f.filename ?? '';
    const lock = LOCK_FILE.test(name);
    if (!lock && !PACKAGE_JSON.test(name)) continue;
    if (/(^|\/)node_modules\//.test(name) || f.status === 'removed') continue;
    if (typeof f.patch !== 'string') {
      unread.push(name);
      continue;
    }
    for (const n of lock ? newFromLockPatch(f.patch) : newFromPackagePatch(f.patch)) names.add(n);
  }
  return { names: [...names].sort(), unread };
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** Is `name` justified by a line of the section: the name in backticks and at least MIN_REASON characters of reason. */
function justified(name, sectionText) {
  const re = new RegExp(`\`${escape(name)}\``);
  return sectionText.split('\n').some((line) => {
    if (!re.test(line)) return false;
    const rest = line.replace(re, '').replace(/^[\s>*+-]*(\[[ xX]\])?/, '').replace(/[\s—–:|-]+/g, ' ').trim();
    return rest.length >= MIN_REASON;
  });
}

/**
 * Problems of a PR that adds dependencies without a justification.
 * @param {{ filename: string, status?: string, patch?: string }[] | undefined} files  without them the rule is not applied
 * @param {Map<string, string>} secs  the body's sections (description.mjs `sections`)
 */
export function dependencyProblems(files, secs) {
  if (!files) return [];
  const { names, unread } = newDependencies(files);
  const problems = [];
  const text = secs.get(DEPENDENCY_SECTION) ?? '';
  const missing = names.filter((n) => !justified(n, text));
  if (missing.length) {
    problems.push(
      `The PR adds dependencies without a justification (NFR-15 FR 22): ${missing.map((n) => `\`${n}\``).join(', ')}. Under «## ${DEPENDENCY_SECTION}» write one line per dependency: \`name\` — why it is needed and why not an existing one (at least ${MIN_REASON} characters, or a link to the architecture decision).`,
    );
  }
  if (unread.length && !text.trim()) {
    problems.push(
      `The diff of ${unread.join(', ')} is not available (too large), so the new dependencies cannot be read (NFR-15 FR 22): add «## ${DEPENDENCY_SECTION}» with one justified line per new dependency, or «none» with what changed.`,
    );
  }
  return problems;
}
