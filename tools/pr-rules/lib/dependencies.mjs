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
// A package name: optional scope, npm's allowed characters (capitals too: legacy packages such as JSONStream), bounded.
const NAME = "(?:@[A-Za-z0-9][A-Za-z0-9._~-]{0,213}\\/)?[A-Za-z0-9._~-][A-Za-z0-9._~-]{0,213}";
const LOCK_NAME_LINE = new RegExp(`^\\+ {6}['"]?(${NAME})['"]?:[ \\t]*$`);
// The same entry in YAML flow style (pnpm accepts a hand-written lock file as long as it parses).
const LOCK_FLOW_LINE = new RegExp(`^\\+ {6}['"]?(${NAME})['"]?:[ \\t]*\\{[ \\t]*specifier:[ \\t]*['"]?([^,'"}]{1,300})`);
const LOCK_SPECIFIER_LINE = /^\+ {8}specifier:[ \t]{0,4}(\S.{0,300})$/;
const LOCK_REMOVED_NAME = new RegExp(`^- {6}['"]?(${NAME})['"]?:[ \\t]*$`);
const PKG_ENTRY = new RegExp(`^([+ -]) {4}"(${NAME})":[ \\t]{0,4}"([^"]{0,300})",?[ \\t]*$`);
const PKG_SECTION_OPEN = /^[+ -] {2}"([A-Za-z]{1,40})":[ \t]{0,4}\{[ \t]*$/;
const PKG_SECTION_CLOSE = /^[+ -] {2}\},?[ \t]*$/;
// A version spec of a dependency (not a script or an engine); internal workspace links are not new dependencies.
const SPEC = /^(?:[\^~]|[<>]=?|=)?[ \t]{0,2}v?\d|^(?:npm|catalog|github|git\+|git:|https?|file|jsr):|^\*$|^latest$|^next$/;
const INTERNAL = /^(?:workspace|link):/;
const INTEGRATIONS = 'docs/ops/integrations.md';
const SERVICE_ROW = /^([+-])\|[ \t]{0,4}([^|\n]{1,200}?)[ \t]{0,4}\|/;

const linesOf = (patch) => (typeof patch === 'string' ? patch.replace(/\r\n?/g, '\n').split('\n', MAX_LINES) : []);

/**
 * New direct dependencies in a pnpm-lock.yaml patch: a name added under an importer together with its `specifier`.
 * A name the patch also removes anywhere in the lock (moved between importers) does not count here; the per-file
 * package.json reading still flags it for the repo package that gains it.
 */
export function newFromLockPatch(patch) {
  const lines = linesOf(patch);
  const added = new Set();
  const removed = new Set();
  for (let i = 0; i < lines.length; i++) {
    const r = LOCK_REMOVED_NAME.exec(lines[i]);
    if (r && /^- {8}specifier:/.test(lines[i + 1] ?? '')) removed.add(r[1]);
    const flow = LOCK_FLOW_LINE.exec(lines[i]);
    if (flow) {
      if (!INTERNAL.test(flow[2])) added.add(flow[1]);
      continue;
    }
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
 * New dependencies from the full text of a package.json before (`null`: the file is new) and after the PR: a name in
 * none of the four dependency sections before and in one of them after, unless it is a workspace link. Independent
 * of formatting and of what the patch shows. Throws when a text is not a JSON object (the caller fails closed).
 */
export function newFromManifests(baseText, headText) {
  const names = (text) => {
    const json = text === null ? {} : JSON.parse(text);
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('package.json is not an object');
    const out = new Map();
    for (const kind of DEP_SECTIONS) {
      const deps = json[kind];
      if (deps === undefined) continue;
      if (!deps || typeof deps !== 'object' || Array.isArray(deps)) throw new Error(`${kind} is not an object`);
      for (const [name, spec] of Object.entries(deps)) out.set(name, String(spec));
    }
    return out;
  };
  const before = names(baseText);
  return [...names(headText)].filter(([name, spec]) => !before.has(name) && !INTERNAL.test(spec)).map(([name]) => name);
}

/**
 * The PR's new dependencies from its changed files (as the API lists them, with `patch`).
 * A package.json with `headContent` (and `baseContent`, `null` for a new file) is also read in full (index.mjs and
 * local.mjs attach them; `manifestUnread` when they could not); the patch parsers stay as a second reading.
 * @returns {{ names: string[], unread: string[] }} `unread`: changed lock files and package.json that could not be read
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
    if (lock) continue;
    if (f.manifestUnread || ('headContent' in f && typeof f.headContent !== 'string')) {
      unread.push(name);
      continue;
    }
    if (typeof f.headContent !== 'string') continue;
    try {
      for (const n of newFromManifests(f.baseContent ?? null, f.headContent)) names.add(n);
    } catch {
      unread.push(name);
    }
  }
  return { names: [...names].sort(), unread };
}

/** New external services: a row added to docs/ops/integrations.md whose first cell the patch does not also remove. */
export function newServicesFromPatch(patch) {
  const added = new Set();
  const removed = new Set();
  for (const line of linesOf(patch)) {
    const m = SERVICE_ROW.exec(line);
    if (!m || /^:?-{3,}:?$/.test(m[2])) continue;
    (m[1] === '+' ? added : removed).add(m[2]);
  }
  return [...added].filter((n) => !removed.has(n));
}

// A name read from a manifest is any JSON key: show it with npm's characters only (the job summary is Markdown).
const shown = (n) => n.replace(/[^A-Za-z0-9@/._~-]/g, '?').slice(0, 220);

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
 * @param {{ truncated?: boolean }} [opts]  truncated: the API listed fewer files than the PR has (fails closed)
 */
export function dependencyProblems(files, secs, { truncated = false } = {}) {
  if (!files) return [];
  const { names, unread } = newDependencies(files);
  const problems = [];
  const text = secs.get(DEPENDENCY_SECTION) ?? '';
  const missing = names.filter((n) => !justified(n, text));
  if (missing.length) {
    problems.push(
      `The PR adds dependencies without a justification (NFR-15 FR 22): ${missing.map((n) => `\`${shown(n)}\``).join(', ')}. Under «## ${DEPENDENCY_SECTION}» write one line per dependency: \`name\` — why it is needed and why not an existing one (at least ${MIN_REASON} characters, or a link to the architecture decision).`,
    );
  }
  const integrations = (files ?? []).find((f) => f.filename === INTEGRATIONS && f.status !== 'removed');
  if (integrations && text.replace(/\s+/g, ' ').trim().length < MIN_REASON) {
    const services = typeof integrations.patch === 'string' ? newServicesFromPatch(integrations.patch) : [INTEGRATIONS];
    if (services.length) {
      problems.push(
        `The PR adds an external service without a justification (NFR-15 FR 22): ${services.join(', ')}. Under «## ${DEPENDENCY_SECTION}» say why the service is needed (at least ${MIN_REASON} characters, or a link to the architecture decision).`,
      );
    }
  }
  if (truncated && !text.trim()) {
    problems.push(
      `The PR's file list is truncated (GitHub lists 3000 files at most), so a changed lock file or package.json may be missing (NFR-15 FR 22): add «## ${DEPENDENCY_SECTION}» with one justified line per new dependency, or «none» with what changed.`,
    );
  } else if (unread.length && !text.trim()) {
    problems.push(
      `The diff of ${unread.join(', ')} is not available (too large), so the new dependencies cannot be read (NFR-15 FR 22): add «## ${DEPENDENCY_SECTION}» with one justified line per new dependency, or «none» with what changed.`,
    );
  }
  return problems;
}
