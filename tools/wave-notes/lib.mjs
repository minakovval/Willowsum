// Створено: 2026-12-03
// Release notes of a wave tag (owner decision 2026-12-03, docs/decisions/log/2026-12-03-owner-versioning-and-waves.md):
// the titles of the PRs merged since the previous `poc-*` tag, grouped by the requirement ID at the start of each
// title; a title without an ID goes under «Інше». Pure functions, no git and no network: index.mjs feeds them.

/** A wave tag: `poc-0.N` at the end of each wave, `poc-1.0` at the PoC exit. */
export const TAG_PATTERN = /^poc-(\d{1,3})\.(\d{1,3})$/;

/** The group of PRs whose title starts with no requirement ID. */
export const OTHER = 'Інше';

/** A requirement ID as the repository writes them: `FIN-03`, `GRID-00`, `AST-14a`. */
const ID = /^([A-Z][A-Z0-9]{1,5}-\d{2,3}[a-z]?)\b/;

/** The `[major, minor]` of a wave tag, or null when the name is not one. */
export function parseTag(name) {
  const m = TAG_PATTERN.exec(name);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/**
 * The wave tag just before `tag` among `tags` (by version, not by date), or null for the first one.
 * Names that are not wave tags are ignored. Throws when `tag` itself is not a wave tag.
 */
export function previousTag(tag, tags) {
  const current = parseTag(tag);
  if (!current) throw new Error(`not a wave tag (poc-<major>.<minor>): ${JSON.stringify(tag)}`);
  const older = tags
    .map((name) => ({ name, v: parseTag(name) }))
    .filter(({ v }) => v && (v[0] < current[0] || (v[0] === current[0] && v[1] < current[1])))
    .sort((a, b) => a.v[0] - b.v[0] || a.v[1] - b.v[1]);
  return older.at(-1)?.name ?? null;
}

/**
 * A squash-merge commit subject `<PR title> (#<number>)` → `{ number, title }`; null for a commit that is not a
 * merged PR (no `(#N)` at the end).
 */
export function parseSubject(subject) {
  const m = /^(.*\S)\s+\(#(\d+)\)$/.exec(subject.trim());
  return m ? { number: Number(m[2]), title: m[1] } : null;
}

/** The requirement ID a PR title starts with (`FIN-03: …`, `FLW-10, UX-09: …` → the first), or null. */
export function requirementIdOf(title) {
  return ID.exec(title.trim())?.[1] ?? null;
}

/** Natural order of IDs: prefix, then number, then letter suffix (`AST-02` < `AST-14` < `AST-14a` < `BUD-01`). */
function compareIds(a, b) {
  const [pa, na] = a.split('-');
  const [pb, nb] = b.split('-');
  if (pa !== pb) return pa < pb ? -1 : 1;
  const d = parseInt(na, 10) - parseInt(nb, 10);
  if (d) return d;
  return na < nb ? -1 : na > nb ? 1 : 0;
}

/**
 * PRs grouped by requirement ID: `[[id, prs], …]` in ID order, «Інше» last; within a group by PR number.
 * A PR appears once, under the first ID of its title.
 */
export function groupByRequirement(prs) {
  const groups = new Map();
  for (const pr of prs) {
    const key = requirementIdOf(pr.title) ?? OTHER;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(pr);
  }
  for (const list of groups.values()) list.sort((a, b) => a.number - b.number);
  const ids = [...groups.keys()].filter((k) => k !== OTHER).sort(compareIds);
  if (groups.has(OTHER)) ids.push(OTHER);
  return ids.map((k) => [k, groups.get(k)]);
}

/** Markdown has no say in a title: `<`, `>` and backticks stay text, a title never opens HTML or a code span. */
function escapeTitle(title) {
  // A zero-width space after «@» keeps a title from mentioning (and notifying) a user in the published release.
  return title.replace(/[\\`*_<>[\]]/g, (c) => `\\${c}`).replace(/@/g, "@\u200b");
}

/** The release notes of `tag`: a header line, then one `### <ID>` section per group with `- <title> (#N)` lines. */
export function renderNotes({ tag, previous, prs }) {
  const range = previous ? `з ${previous} до ${tag}` : `до ${tag} (перший тег хвилі)`;
  const lines = [`PR, злиті ${range}: ${prs.length}.`, ''];
  if (prs.length === 0) lines.push('Жодного PR.');
  for (const [key, list] of groupByRequirement(prs)) {
    lines.push(`### ${key}`, '');
    for (const pr of list) lines.push(`- ${escapeTitle(pr.title)} (#${pr.number})`);
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** Notes from raw git output: the tag list and the commit subjects of `previous..tag`. */
export function notesFromGit({ tag, tags, subjects }) {
  const previous = previousTag(tag, tags);
  const prs = subjects.map(parseSubject).filter(Boolean);
  return { previous, notes: renderNotes({ tag, previous, prs }) };
}
