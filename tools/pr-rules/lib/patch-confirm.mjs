// Створено: 2027-01-02 · Оновлено: 2027-01-02
// «A fix equal to the reviewers' patches needs no confirmation agent» (owner trial 2026-11-28), done by the script at
// merge (PRC-02): the reviewer marks a review whose ```diff blocks close every blocking finding, and when the branch
// since the reviewed head is exactly those blocks, `merge-ready --sync-confirm` posts the verdicts on the new head.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { prose } from './daily.mjs';
import { patchEqual } from './patch-equal.mjs';

/** The reviewer's line (never inside quotes or code), `review-pr` §5. */
export const PATCH_MARKER = /^Patch closes review: yes[ \t]*$/m;
export const hasMarker = (body) => PATCH_MARKER.test(prose(body ?? ''));

/** The contents of the ```diff blocks of a review body, each ending with a newline. */
export function diffBlocks(body) {
  const out = [];
  let cur = null;
  for (const line of (body ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    if (cur === null) {
      if (line === '```diff') cur = [];
    } else if (line === '```') {
      if (cur.length) out.push(`${cur.join('\n')}\n`);
      cur = null;
    } else cur.push(line);
  }
  return out;
}

const names = (git, from, to) => git(['diff', '--name-only', '--no-renames', '-z', from, to]).split('\0').filter(Boolean);

/**
 * May the reviewed verdicts move to `head` without an agent? `found` is `{ review, security }`: the latest verdict of
 * each kind the PR needs, `{ verdict, commit, id, body }`. Returns null when no latest verdict carries the marker
 * (not this case), else `{ ok: false, why }` or `{ ok: true, old, ids }`.
 */
export function patchCase({ found, head, sensitive, prFiles, testPath, git, cwd, equal = patchEqual }) {
  const all = Object.values(found);
  const marked = all.filter((v) => v && hasMarker(v.body));
  if (!marked.length) return null;
  const no = (why) => ({ ok: false, why });
  if (all.some((v) => !v)) return no('a needed verdict is missing');
  const old = all[0].commit;
  if (all.some((v) => v.commit !== old)) return no('the verdicts name different heads');
  if (old === head) return null;
  const open = all.find((v) => v.verdict !== 'Ready' && (v.verdict !== 'Changes requested' || !hasMarker(v.body)));
  if (open) return no(`review ${open.id} («${open.verdict}») has no «Patch closes review: yes»`);
  const blocks = marked.flatMap((v) => diffBlocks(v.body));
  if (!blocks.length) return no('the marked review has no ```diff block');
  try {
    git(['merge-base', '--is-ancestor', old, head]);
  } catch {
    return no(`${old.slice(0, 7)} is not an ancestor of the head`);
  }
  if (git(['rev-list', '--merges', `${old}..${head}`]).trim()) return no('a merge since the reviewed head');
  const tmp = mkdtempSync(path.join(tmpdir(), 'patch-confirm-'));
  try {
    const files = blocks.map((b, i) => {
      const file = path.join(tmp, `${i}.diff`);
      writeFileSync(file, b);
      return file;
    });
    const result = equal(old, head, files, { cwd });
    if (!result.equal) return no(`the branch since ${old.slice(0, 7)} differs from the patches: ${result.files.join(', ').slice(0, 200)}`);
  } catch (e) {
    return no(`the patches cannot be compared (${String(e.message).split('\n')[0].slice(0, 200)})`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  if (sensitive) {
    const added = names(git, old, head).filter((f) => !prFiles.includes(f) && !testPath.test(f));
    if (added.length) return no(`sensitive PR: the patches touch files outside the PR: ${added.join(', ').slice(0, 200)}`);
  }
  return { ok: true, old, ids: marked.map((v) => v.id) };
}
