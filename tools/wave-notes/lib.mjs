// Створено: 2026-12-03 · Оновлено: 2026-12-03
// Release notes of a tag (owner decisions 2026-12-03; tag scheme of the planning hand-off): the titles of the PRs
// merged since the previous tag of the same family, grouped by the requirement ID at the start of each title; a title
// without an ID goes under «Інше». Two families: `wave-N` (every wave, ordered by N) and `release-<key>` (a release
// close, ordered by the row order of docs/plans/releases.md). There are no `poc-*` tags. Pure functions, no git and
// no network: index.mjs feeds them.

/** A wave tag `wave-N` (N from 1, no leading zero). */
export const WAVE_TAG = /^wave-([1-9]\d{0,2})$/;

/** A release tag `release-<key>`, the key as in docs/plans/releases.md (`poc`, `capital-1`, `web-mobile`). */
export const RELEASE_TAG = /^release-([a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/;

/** The group of PRs whose title starts with no requirement ID. */
export const OTHER = 'Інше';

/** A requirement ID as the repository writes them: `FIN-03`, `GRID-00`, `AST-14a`. */
const ID = /^([A-Z][A-Z0-9]{1,5}-\d{2,3}[a-z]?)\b/;

/** `{ family: 'wave', n }` or `{ family: 'release', key }`, or null when the name is neither. */
export function parseTag(name) {
  const w = WAVE_TAG.exec(name);
  if (w) return { family: 'wave', n: Number(w[1]) };
  const r = RELEASE_TAG.exec(name);
  return r ? { family: 'release', key: r[1] } : null;
}

function keyIndex(key, releaseKeys) {
  const i = releaseKeys.indexOf(key);
  if (i < 0) throw new Error(`release key «${key}» is not in docs/plans/releases.md`);
  return i;
}

/**
 * The tag just before `tag` among `tags`, in the same family only, or null for the first one: for `wave-N` the
 * highest wave number below N; for `release-<key>` the nearest earlier key in `releaseKeys` (the plan order) that has
 * a tag. Other names, and release tags whose key the plan no longer has, are ignored. Throws when `tag` is not a tag
 * of either family, or is a release tag whose key is not in the plan.
 */
export function previousTag(tag, tags, releaseKeys) {
  const current = parseTag(tag);
  if (!current) throw new Error(`not a wave or release tag (wave-N, release-<key>): ${JSON.stringify(tag)}`);
  if (current.family === 'wave') {
    const older = tags.map((name) => ({ name, t: parseTag(name) })).filter(({ t }) => t?.family === 'wave' && t.n < current.n);
    older.sort((a, b) => a.t.n - b.t.n);
    return older.at(-1)?.name ?? null;
  }
  if (!releaseKeys) throw new Error(`${tag}: a release tag needs the release order of docs/plans/releases.md`);
  const own = keyIndex(current.key, releaseKeys);
  const older = tags
    .map((name) => ({ name, t: parseTag(name) }))
    .filter(({ t }) => t?.family === 'release' && releaseKeys.includes(t.key) && releaseKeys.indexOf(t.key) < own);
  older.sort((a, b) => releaseKeys.indexOf(a.t.key) - releaseKeys.indexOf(b.t.key));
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
  const first = parseTag(tag)?.family === 'release' ? 'перший тег релізу' : 'перший тег хвилі';
  const range = previous ? `з ${previous} до ${tag}` : `до ${tag} (${first})`;
  const lines = [`PR, злиті ${range}: ${prs.length}.`, ''];
  if (prs.length === 0) lines.push('Жодного PR.');
  for (const [key, list] of groupByRequirement(prs)) {
    lines.push(`### ${key}`, '');
    for (const pr of list) lines.push(`- ${escapeTitle(pr.title)} (#${pr.number})`);
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** Notes from raw git output: the tag list, the commit subjects of `previous..tag` and, for a release tag, the plan order. */
export function notesFromGit({ tag, tags, subjects, releaseKeys }) {
  const previous = previousTag(tag, tags, releaseKeys);
  const prs = subjects.map(parseSubject).filter(Boolean);
  return { previous, notes: renderNotes({ tag, previous, prs }) };
}
