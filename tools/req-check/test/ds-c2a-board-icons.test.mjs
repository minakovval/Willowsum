// Release ds, row C2a part 1 (docs/plans/release-ds.md): the icon files seeded from the approved board DS11 «Основи»
// stay equal to its cells. It lives here, not in the packages/ui vitest, because a heavy CI job reads nothing under the
// design folder (tools/pr-rules/test/ci-paths.test.mjs), while this job runs on every PR, a design-only one included.
// Node ≥ 22.18 strips the types of the registry module (package.json «engines»).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeFromBoard, parseSvg } from '../../../packages/ui/src/icons/registry.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const board = fs.readFileSync(path.join(ROOT, 'design/canvas-proposals/2026-12-18/DS11.dc.html'), 'utf8');
const svg = (role) => parseSvg(role, fs.readFileSync(path.join(ROOT, `packages/ui/src/icons/svg/${role}.svg`), 'utf8'));

/** The roles whose file is the board cell as is (`generate-icon-registry --from-board`). */
const FROM_BOARD = [
  ...['home', 'accounts', 'transactions', 'budget', 'goals', 'assets', 'investments', 'debts', 'locations'],
  ...['documents', 'vault', 'reports', 'notifications', 'assistant', 'household', 'settings', 'plans'],
  ...['wishlist', 'integrations', 'search', 'more', 'property', 'art', 'wine', 'collectable', 'watch'],
  ...['vehicle', 'boat', 'company', 'cash', 'crypto', 'pension', 'metals', 'card', 'plane'],
];

test('release ds C2a: each board-seeded icon file equals its cell of the approved DS11 «Основи» snapshot', () => {
  assert.equal(FROM_BOARD.length, 35); // with plain «insurance» below: 36 roles from the board
  for (const role of FROM_BOARD) assert.deepEqual(svg(role), nodeFromBoard(board, role), role);
});

test('release ds C2a: plain «insurance» is the board shield with a check (Q-102)', () => {
  const [shield, check, ...rest] = svg('insurance');
  assert.deepEqual(shield, nodeFromBoard(board, 'shield')[0]);
  assert.deepEqual(check, ['path', { d: 'm8.5 12 2.5 2.5 4.5-5' }]);
  assert.deepEqual(rest, []);
});

test('release ds C2a: the insured objects of health, life and travel are the board objects (owner, 2026-12-20, «Як на дошці»)', () => {
  // The board cell draws the object already at 75 % inside `<g mask>`; the file holds the full-size object that
  // `Icon.tsx` scales to 75 %, so the shapes are compared by kind and count, the geometry by the unit test.
  const objectOf = (role) => {
    const end = board.indexOf(`</svg></span>${role}</div>`);
    const cell = board.slice(board.lastIndexOf('<svg', end), end);
    const group = /<g mask="url\(#[^"]+\)">([\s\S]*?)<\/g><path/.exec(cell)?.[1] ?? '';
    return [...group.matchAll(/<(rect|path|circle)\b/g)].map((m) => m[1]);
  };
  const fileObject = (role) => svg(role).filter(([, a]) => a['data-part'] !== 'badge').map(([tag]) => tag);
  assert.deepEqual(objectOf('insurance-health'), ['rect', 'path', 'path']); // case, cross, handle
  assert.deepEqual(objectOf('insurance-life'), ['path']); // heart
  assert.deepEqual(objectOf('insurance-travel'), ['rect', 'path']); // case, handle and straps
  for (const role of ['insurance-health', 'insurance-life', 'insurance-travel'])
    assert.deepEqual(fileObject(role).sort(), objectOf(role).sort(), role);
});
