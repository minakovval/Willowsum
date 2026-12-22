// Створено: 2026-12-22 · Оновлено: 2026-12-22
// The live design system (owner 2026-12-22, docs/decisions/log/2026-12-22-owner-live-design-system.md): the parts of
// tools/ds-live/index.mjs that need no browser and no bundle. The full build runs in .github/workflows/ds-live.yml.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildCanvasTokens, cardName, groupOf, readSections, splitColorFamily } from './index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('every /gallery/ section becomes one card with a unique name, a title and a group', () => {
  const sections = readSections();
  const src = readFileSync(path.join(ROOT, 'apps/web/src/pages/GalleryTokensPage.tsx'), 'utf8');
  assert.equal(sections.length, [...src.matchAll(/<Section\s+id="/g)].length, 'no section is skipped');
  assert.equal(new Set(sections.map((s) => s.name)).size, sections.length);
  for (const s of sections) {
    assert.match(s.name, /^[A-Z][A-Za-z0-9]*$/, s.id);
    assert.ok(s.title.trim(), s.id);
    assert.ok(['Основи', 'Компоненти', 'Графіки'].includes(groupOf(s)), s.id);
  }
});

test('card names come from section ids', () => {
  assert.equal(cardName('g-amount-fit'), 'AmountFit');
  assert.equal(cardName('g-button'), 'Button');
});

test('tokens: v2 is the main version, v1 stays as two themes, no family over the canvas limit of 60', async () => {
  const t = await import(path.join(ROOT, 'packages/ui/src/tokens/index.ts'));
  const notes = JSON.parse(readFileSync(path.join(ROOT, 'design/design-system/tokens.notes.json'), 'utf8'));
  const tj = buildCanvasTokens(t, notes, '0'.repeat(40), '2026-12-22');
  assert.deepEqual(tj.color.themes.map((x) => x.id), ['light', 'dark', 'v1-light', 'v1-dark']);
  for (const tok of tj.color.tokens) {
    for (const v of Object.values(tok.value)) assert.doesNotMatch(String(v), /var\(|color-mix/, tok.name);
  }
  const fams = splitColorFamily(tj.color);
  assert.equal(fams.color.length + fams.chart.length + fams.category.length, tj.color.tokens.length);
  for (const [name, list] of Object.entries(fams)) assert.ok(list.length <= 60, `${name}: ${list.length}`);
});

test('a section id that would give a path instead of a plain card name is refused', () => {
  assert.throws(() => cardName('g-../x'));
  assert.throws(() => cardName('g-a/b'));
});
