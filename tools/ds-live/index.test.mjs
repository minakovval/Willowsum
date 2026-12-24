// Створено: 2026-12-22 · Оновлено: 2026-12-22
// The live design system (owner 2026-12-22, docs/decisions/log/2026-12-22-owner-live-design-system.md): the parts of
// tools/ds-live/index.mjs that need no browser, and the fonts of the bundle. The full build runs in .github/workflows/ds-live.yml.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { brandBook, buildBundle, buildCanvasTokens, cardName, groupOf, readSections, splitColorFamily } from './index.mjs';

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

test('every token name the brand book mentions exists in tokens.json', async () => {
  const t = await import(path.join(ROOT, 'packages/ui/src/tokens/index.ts'));
  const fit = await import(path.join(ROOT, 'packages/ui/src/amount/fit.ts'));
  const notes = JSON.parse(readFileSync(path.join(ROOT, 'design/design-system/tokens.notes.json'), 'utf8'));
  const tj = buildCanvasTokens(t, notes, '0'.repeat(40), '2026-12-24');
  const names = new Set(Object.values(tj).flatMap((f) => f?.tokens ?? []).map((x) => x.name));
  for (const g of tj.type.groups) for (const s of g.styles) names.add(s.name);
  // Backticked words of the text that are not tokens: theme ids, a font feature, the branch.
  const other = new Set(['v1-light', 'v1-dark', 'tnum', 'main']);
  const book = brandBook(readSections(), '0'.repeat(9), '2026-12-24', tj, fit);
  const mentioned = [...book.matchAll(/`([a-z][a-z0-9]*(?:-[a-z0-9]+)*)`/g)].map((m) => m[1]).filter((n) => !other.has(n));
  assert.ok(mentioned.includes('table-head') && mentioned.includes('shadow-popover'), 'the rules are in the text');
  assert.deepEqual([...new Set(mentioned.filter((n) => !names.has(n)))], []);
});

test('a section id that would give a path instead of a plain card name is refused', () => {
  assert.throws(() => cardName('g-../x'));
  assert.throws(() => cardName('g-a/b'));
});

test('the bundle embeds each @fontsource face once, as woff2 (the woff copy would break the 2 MB limit)', async () => {
  const out = mkdtempSync(path.join(tmpdir(), 'ds-live-test-'));
  try {
    mkdirSync(path.join(out, 'components'));
    await buildBundle(readSections(), out);
    const css = readFileSync(path.join(out, 'components/bundle.css'), 'utf8');
    assert.doesNotMatch(css, /data:(?:application\/)?font\/woff[;,]|format\(["']woff["']\)/);
    const faces = css.match(/@font-face\s*\{[^}]*\}/g) ?? [];
    assert.ok(faces.length > 0);
    for (const face of faces) assert.match(face, /format\(["']woff2["']\)/, face.slice(0, 120));
    assert.ok(
      faces.some((f) => /font-family:\s*["']?Onest["']?[;}]/.test(f) && /font-weight:\s*300/.test(f)),
      'Onest 300',
    );
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
