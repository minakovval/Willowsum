// Створено: 2026-12-19
// ПРЛ-18 (release-dev-rules.md): the FR, AC and EC items of a release that changed after a git tag, and their share.
// An item counts as changed when its text now differs from its text at the tag, or the item is new since the tag
// (or its whole view is). The only git call is `git show <tag>:<path>` and `git rev-parse --verify`, with argument
// arrays (no shell); the tag name is validated first; nothing is ever written to the repository.
import { execFileSync } from 'node:child_process';
import { itemsOf } from './items.mjs';

/** A tag name git may be given: no leading «-», no «..», no characters git treats specially. */
export const SAFE_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;

/** Throws unless `tag` is a valid name of an existing tag in the repository at `root` (never «0 змінених» for a typo). */
export function assertTag(root, tag) {
  if (typeof tag !== 'string' || !SAFE_TAG_RE.test(tag) || tag.includes('..') || tag.endsWith('/') || tag.endsWith('.lock')) throw new Error(`--changed-since: «${tag}» is not a valid tag name`);
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], { cwd: root, stdio: 'pipe' });
  } catch {
    throw new Error(`--changed-since: tag «${tag}» not found in the repository`);
  }
}

/** Text of `rel` at the tag; null when the file did not exist then. */
function textAtTag(root, tag, rel) {
  try {
    return execFileSync('git', ['show', `refs/tags/${tag}:${rel}`], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', maxBuffer: 16 << 20 });
  } catch {
    return null;
  }
}

/** Items of one view text as Map «KIND n» → text (whitespace folded). */
function itemTexts(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  return new Map(itemsOf(lines).map((it) => [`${it.kind} ${it.n}`, lines.slice(it.index, it.end).join(' ').replace(/\s+/g, ' ').trim()]));
}

/**
 * @param {string} root  repository root (a git work tree)
 * @param {string} tag
 * @param {{rel: string, text: string}[]} views  the release's view files as they are now
 * @returns {{tag: string, changed: number, total: number, pct: number, items: string[]}}
 */
export function changedSince(root, tag, views) {
  assertTag(root, tag);
  const items = [];
  let total = 0;
  for (const v of [...views].sort((a, b) => (a.rel < b.rel ? -1 : 1))) {
    const id = /([^/]+)\.md$/.exec(v.rel)[1];
    const now = itemTexts(v.text);
    const old = textAtTag(root, tag, v.rel);
    const was = old === null ? new Map() : itemTexts(old);
    for (const [k, t] of now) {
      total++;
      if (was.get(k) !== t) items.push(`${id} ${k}`);
    }
  }
  return { tag, changed: items.length, total, pct: total ? Math.round((items.length / total) * 1000) / 10 : 0, items };
}

/** The printed lines: one per changed item, then «N змінених з M». */
export function renderChanged(r) {
  return [...r.items.map((i) => `змінено: ${i}`), r.changed ? `${r.changed} змінених з ${r.total}` : `0 змінених з ${r.total} (0 %)`];
}
