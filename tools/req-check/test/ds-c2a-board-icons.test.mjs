// Release ds, row C2a parts 1 and 2 (docs/plans/release-ds.md): the icon files seeded from the approved board DS11 «Основи»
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

/** The named icon cells of the board, in board order (DS-12@ds FR 1: the 96 glyphs of the five groups). */
const BOARD_ROLES = [...new Set([...board.matchAll(/<\/svg><\/span>([a-z0-9-]+)<\/div>/g)].map((m) => m[1]))];
/** The composed glyphs (DS-12@ds FR 5) and plain «insurance»: built on board glyphs, checked below and in packages/ui. */
const COMPOSED = ['mortgage', 'investment-public', 'investment-private', 'insurance'];
const isComposed = (role) => COMPOSED.includes(role) || role.startsWith('insurance-');
/** DS-12@ds FR 1: the menu glyphs of the owner's canvas, not board DS11 cells; the set's grid rules are checked below. */
const MENU_GLYPHS = ['person', 'globe', 'key', 'receipt', 'wallet'];
/** The chart view menu's glyph beyond the board (design register row 49; owner, 2026-12-29). */
const VIEW_GLYPHS = ['deviation'];
/** The roles whose file is the board cell as is (`generate-icon-registry --from-board`). */
const FROM_BOARD = BOARD_ROLES.filter((role) => !isComposed(role));

test('release ds C2a: each board-seeded icon file equals its cell of the approved DS11 «Основи» snapshot', () => {
  assert.equal(FROM_BOARD.length, 87); // with the 8 composed glyphs and plain «insurance»: the 96 board glyphs
  for (const role of FROM_BOARD) assert.deepEqual(svg(role), nodeFromBoard(board, role), role);
});

test('DS-12@ds AC 9, FR 1: the svg folder holds the 96 board glyphs under the board names and the 5 menu glyphs and the fallback «інше» (`other`) and «відхилення», 103 files', () => {
  assert.equal(BOARD_ROLES.length, 96);
  const files = fs
    .readdirSync(path.join(ROOT, 'packages/ui/src/icons/svg'))
    .filter((f) => f.endsWith('.svg'))
    .map((f) => f.slice(0, -4));
  assert.deepEqual(files.sort(), [...BOARD_ROLES, ...MENU_GLYPHS, ...VIEW_GLYPHS, 'other'].sort());
  assert.throws(() => nodeFromBoard(board, 'other'), /no cell/); // «інше» is no board cell: the fallback outside the groups
});

test('DS-12@ds AC 9, FR 1: the glyphs with no board cell («інше», «відхилення» and the menu glyphs) are drawn by the set rules, not taken from a third-party set', () => {
  // FR 1: a new glyph follows the set rules: 24 grid with 1 px margin, rectangle corners 2 px, coordinates on whole
  // or half grid units. The B4 seed (Lucide «Shapes»: 8.3, .626 …, rect rx 1) breaks them; the board cells are checked above.
  const nodes = ['other', ...VIEW_GLYPHS, ...MENU_GLYPHS].flatMap((role) => {
    assert.ok(svg(role).length > 0, role);
    return svg(role);
  });
  for (const [tag, attrs] of nodes) {
    if (tag === 'rect') assert.equal(String(attrs.rx), '2', 'rect rx');
    for (const [key, value] of Object.entries(attrs)) {
      for (const n of String(value).replaceAll('h.01', '').match(/-?\d*\.?\d+/g) ?? []) {
        assert.equal(Number(n) * 2, Math.round(Number(n) * 2), `${tag} ${key}: ${n} is not on a whole or half unit`);
        if (key !== 'd' && key !== 'rx' && key !== 'r' && key !== 'width' && key !== 'height')
          assert.ok(Number(n) >= 1 && Number(n) <= 23, `${tag} ${key}: ${n} inside the 1 px margin`);
      }
    }
  }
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
