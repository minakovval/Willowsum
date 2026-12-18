// АН-1, АН-15 (docs/plans/release-dev-analytics.md, рядок A1): reads the one directory «тека → напрям → група»
// (docs/process/directions.json) for every tool: pr-rules, token-report and the dashboard. This file keeps no list of
// folders or categories — only the rules over the directory (rules 2–7 of the section «Е» of data-cards.md).
// Pure functions, zero dependencies, Node 22.
import fs from 'node:fs';
import { globToRegExp } from './paths.mjs';

export const DIRECTIONS = JSON.parse(fs.readFileSync(new URL('../../../docs/process/directions.json', import.meta.url), 'utf8'));

const SHARE = 0.6; // rule 6: the main direction needs this share of the counted lines
const globs = (list) => list.map(globToRegExp);
const NOT_COUNTED = globs(DIRECTIONS.notCounted);
const COMPANION_FILES = globs(DIRECTIONS.companionFiles);
const all = [...DIRECTIONS.directions, ...DIRECTIONS.sessionDirections];
const byName = new Map(all.map((d) => [d.name, d]));
// every folder or file of the directory, longest first: the longest match wins (rule 2)
const entries = all.flatMap((d) => (d.dirs ?? []).map((dir) => ({ dir, direction: d }))).sort((a, b) => b.dir.length - a.dir.length);

export const directionNames = () => DIRECTIONS.directions.map((d) => d.name);
export const sessionDirectionNames = () => DIRECTIONS.sessionDirections.map((d) => d.name);
export const groupNames = () => DIRECTIONS.groups.map((g) => g.name);
/** The group of a direction, or null (a direction only for sessions and lead steps has none, except «Огляди й ретроспективи»). */
export const groupOf = (name) => byName.get(name)?.group ?? null;
/** The dashboard column (`dev`, `req`, `proc`, `lead`) of a direction: its group's; a session-only direction without a group is `lead`. Null for an unknown name. */
export function columnOf(name) {
  const d = byName.get(name);
  if (!d) return null;
  return DIRECTIONS.groups.find((g) => g.name === d.group)?.column ?? 'lead';
}

/** A path from the repository root, `/`-separated; an absolute path is cut after its last «Willowsum…» folder. */
export function repoPath(file) {
  if (typeof file !== 'string' || !file) return '';
  const parts = file.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.');
  const root = parts.map((p) => /^willowsum/i.test(p)).lastIndexOf(true);
  return parts.slice(root + 1).join('/');
}

/** The direction of one path (longest folder match) or null. */
export function directionOfPath(file) {
  const p = repoPath(file);
  const hit = entries.find((e) => p === e.dir || p.startsWith(`${e.dir}/`));
  if (hit) return hit.direction;
  return p && !p.includes('/') ? byName.get(DIRECTIONS.rootFilesDirection) : null;
}

/** The folder a path is mapped by: two segments under apps, packages, docs, tools, else the first one; null for a root file or a file directly in those. */
export function folderOf(file) {
  const parts = repoPath(file).split('/');
  if (parts.length < 2) return null;
  if (!DIRECTIONS.folderRoots.includes(parts[0])) return parts[0];
  return parts.length > 2 ? `${parts[0]}/${parts[1]}` : null;
}

/** Rule 7: the folders of `paths` that no direction has (sorted, unique). */
export function unmappedFolders(paths) {
  const out = new Set();
  for (const p of paths) {
    const folder = folderOf(p);
    if (folder && !directionOfPath(`${folder}/x`)) out.add(folder);
  }
  return [...out].sort();
}

// a root file is companion only when no direction names it (AGENTS.md is «Правила й навички агентів», not a companion)
const isCompanion = (p, d) => d.companion === true || COMPANION_FILES.some((re) => re.test(p)) || (!p.includes('/') && d.name === DIRECTIONS.rootFilesDirection);

/**
 * Rules 3, 4 and 6: the main direction of a PR from its files `[{ path, lines }]`. Tests and generated files are not
 * counted; companion files count only when nothing else is left. A direction with ≥ 60 % of the counted lines wins
 * (`by: 'files'`); else the author's line (`by: 'author'`) when it names a direction; else none.
 * @returns {{ direction: string | null, group: string | null, share: number, by: 'files' | 'author' | 'none' }}
 */
export function mainDirection(files, { authorLine } = {}) {
  const counted = countedLines(files);
  const total = [...counted.values()].reduce((a, b) => a + b, 0);
  const [top, topLines] = [...counted].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  const share = total ? topLines / total : 0;
  if (top && share >= SHARE) return { direction: top, group: groupOf(top), share, by: 'files' };
  const named = directionNames().includes(authorLine) ? authorLine : null;
  if (named) return { direction: named, group: groupOf(named), share, by: 'author' };
  return { direction: null, group: null, share, by: 'none' };
}

/**
 * Rules 3 and 4: the counted lines of `files` `[{ path, lines }]` by direction (АН-6, `dirLines` of a PR record): tests and
 * generated files are not counted; companion files count only when nothing else is left.
 * @returns {Map<string, number>}
 */
export function countedLines(files) {
  const own = new Map();
  const companion = new Map();
  for (const { path, lines } of files) {
    const p = repoPath(path);
    const d = directionOfPath(p);
    if (!d || NOT_COUNTED.some((re) => re.test(p)) || !(lines > 0)) continue;
    const bucket = isCompanion(p, d) ? companion : own;
    bucket.set(d.name, (bucket.get(d.name) ?? 0) + lines);
  }
  return own.size ? own : companion;
}
