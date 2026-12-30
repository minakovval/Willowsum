// Release ds, row B3: design/design-system/tokens.json is generated from packages/ui/src/tokens/*.ts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildTokensJson, lowerHex, render, toRef } from '../lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const real = await import(path.join(ROOT, 'packages/ui/src/tokens/index.ts'));
const notes = JSON.parse(readFileSync(path.join(ROOT, 'design/design-system/tokens.notes.json'), 'utf8'));
const committed = readFileSync(path.join(ROOT, 'design/design-system/tokens.json'), 'utf8');
const byName = (list, name) => list.find((x) => x.name === name);

test('the committed tokens.json is exactly what the generator writes', () => {
  assert.equal(committed, render(buildTokensJson(real, notes)));
  execFileSync(process.execPath, [path.join(ROOT, 'tools/tokens-json/index.mjs'), '--check'], { stdio: 'pipe' });
});

test('every colour, shadow and size value comes from the source, nothing else is in the file', () => {
  const json = JSON.parse(committed);
  const base = real.designTokens(real.DEFAULT_DESIGN);
  for (const name of real.COLOR_TOKEN_NAMES) {
    const c = base.colors[name];
    assert.deepEqual(byName(json.color.tokens, name).value, { light: c.light.toLowerCase(), dark: c.dark.toLowerCase() }, name);
  }
  const colorNames = [...real.COLOR_TOKEN_NAMES, ...Object.keys(base.addedColors ?? {}), ...real.DERIVED_COLOR_TOKENS.map(([n]) => n), ...real.MARK_COLOR_TOKENS.map(([n]) => n)];
  assert.deepEqual(json.color.tokens.map((t) => t.name).sort(), [...colorNames].sort());
  assert.deepEqual(json.shadow.tokens.map((t) => t.name).sort(), Object.keys({ ...real.shadows, ...base.addedShadows }).sort());
  assert.deepEqual(byName(json.shadow.tokens, 'shadow-raised').value, base.shadows['shadow-raised']);
  assert.equal(byName(json.spacing.tokens, 'space-4').value, `${real.space['space-4']}px`);
  assert.equal(byName(json.radius.tokens, 'radius-lg').value, `${real.radii['radius-lg']}px`);
  assert.equal(byName(json.layout.tokens, 'dialog-width').value, `${real.layout['dialog-width']}px`);
  // Row C3a part 2 (#2083): the card tabs' gap and underline thickness.
  for (const name of ['tab-gap', 'tab-indicator']) assert.equal(byName(json.layout.tokens, name).value, `${real.layout[name]}px`, name);
  assert.equal(byName(json.layout.tokens, 'columns').value, String(real.widthClasses.narrow.columns));
  assert.equal(byName(json.zIndex.tokens, 'layer-top').value, String(real.layers['layer-top']));
  assert.equal(byName(json.duration.tokens, 'duration-reduced').value, `${real.motion['duration-reduced']}ms`);
  assert.equal(byName(json.opacity.tokens, 'chart-area-opacity').value, String(real.CHART_AREA_OPACITY));
  assert.deepEqual(json.type.families, { ...base.fontFamilies });
  const styles = json.type.groups.flatMap((g) => g.styles.map((s) => ({ family: g.family, ...s })));
  assert.equal(styles.length, Object.keys(real.typeScale).length + Object.keys(real.componentTypeScale).length);
  const amountS = byName(styles, 'amount-s');
  assert.equal(amountS.family, real.typeScale['amount-s'].family);
  assert.equal(amountS.fontSize, real.rem(real.typeScale['amount-s'].size));
  assert.equal(amountS.fontVariantNumeric, 'tabular-nums');
});

test('derived colours keep their references in the canvas form {token}', () => {
  assert.equal(toRef('var(--ws-brand)', '--ws-'), '{brand}');
  assert.equal(toRef('color-mix(in srgb, var(--ws-brand) 25%, var(--ws-surface-200))', '--ws-'), 'color-mix(in srgb, {brand} 25%, {surface-200})');
  const json = buildTokensJson(real, notes);
  assert.deepEqual(byName(json.color.tokens, 'chart-1').value, { light: '{brand}', dark: '{brand}' });
  assert.equal(lowerHex('0 1px #ABCDEF, #FFF'), '0 1px #abcdef, #fff');
});

test('design versions: the default version and each version with only its own overrides', () => {
  const json = buildTokensJson(real, notes);
  assert.equal(json.designs.default, real.DEFAULT_DESIGN);
  assert.deepEqual(json.designs.versions.map((v) => v.id), [...real.DESIGNS]);
  // The fake gives v2 the values, so it asks for v1 as the default.
  const fake = {
    ...real,
    DEFAULT_DESIGN: 'v1',
    designOverrides: { v1: {}, v2: { colors: { brand: { light: '#ABCDEF', dark: '#123456' } }, radii: { 'radius-md': 12 } } },
  };
  fake.designTokens = (d) => real.designTokens(d, fake.designOverrides);
  const v2 = buildTokensJson(fake, notes).designs.versions.find((v) => v.id === 'v2');
  assert.deepEqual(v2.overrides, {
    color: [{ name: 'brand', value: { light: '#abcdef', dark: '#123456' } }],
    radius: [{ name: 'radius-md', value: '12px' }],
  });
});

test('notes: they order and describe tokens; a token without a note keeps the source usage and comes last', () => {
  const small = { themes: {}, groups: {}, tokens: { ink: 'Текст', 'surface-100': 'Тло' } };
  const tokens = buildTokensJson(real, small).color.tokens;
  assert.deepEqual(tokens.slice(0, 2).map((t) => [t.name, t.usage]), [['ink', 'Текст'], ['surface-100', 'Тло']]);
  assert.equal(byName(tokens, 'line').usage, real.colors.line.usage);
  assert.equal(byName(tokens, 'chart-1').usage, undefined);
});

test('a note for a token the source does not have fails the generation', () => {
  assert.throws(() => buildTokensJson(real, { tokens: { 'series-1': 'стара лінія' } }), /series-1/);
});

test('design versions: when the default is v2, v1 lists what it changes against v2', () => {
  const src = { v1: {}, v2: { colors: { brand: { light: '#ABCDEF', dark: '#123456' } } } };
  const fake = { ...real, DEFAULT_DESIGN: 'v2', designOverrides: src, designTokens: (d) => real.designTokens(d, src) };
  const json = buildTokensJson(fake, notes);
  const v = Object.fromEntries(json.designs.versions.map((x) => [x.id, x.overrides]));
  assert.deepEqual(byName(json.color.tokens, 'brand').value, { light: '#abcdef', dark: '#123456' });
  assert.deepEqual(v.v2, {});
  assert.deepEqual(v.v1.color, [{ name: 'brand', value: { light: real.colors.brand.light.toLowerCase(), dark: real.colors.brand.dark.toLowerCase() } }]);
});

test('design v2 (C1): the disabled field, asset category colours, radii, Onest and type changes are in its overrides', () => {
  // What v2 adds to v1, so v1 is asked for as the default here; the committed file (default v2) is checked above.
  const json = buildTokensJson({ ...real, DEFAULT_DESIGN: 'v1' }, notes);
  const v2 = json.designs.versions.find((v) => v.id === 'v2').overrides;
  const src = real.designOverrides.v2;
  const hex = (c) => ({ light: c.light.toLowerCase(), dark: c.dark.toLowerCase() });
  for (const name of ['disabled-bg', 'disabled-ink']) assert.deepEqual(byName(v2.color, name).value, hex(src.colors[name]), name);
  for (const [name, c] of Object.entries(real.assetColors)) assert.deepEqual(byName(v2.color, name)?.value, hex(c), name);
  // Row C3a: the filled danger button's hover and pressed roles (DS-06@ds, CMP-01@ds FR 2, 3).
  for (const name of ['danger-hover', 'danger-pressed']) assert.deepEqual(byName(v2.color, name)?.value, hex(src.addedColors[name]), name);
  // Row C6: the first chart series is lighter in the v2 dark theme (NFR-08@ds FR 3, 3 : 1 on a dark card).
  assert.deepEqual(byName(v2.color, 'chart-cat-1')?.value, hex(src.colors['chart-cat-1']), 'chart-cat-1');
  // Issue #2165: tones 5 and 6 too.
  for (const name of ['chart-cat-5', 'chart-cat-6']) assert.deepEqual(byName(v2.color, name)?.value, hex(src.colors[name]), name);
  // Row C5a: the toast's inverse colours, the skeleton's band, the toast's shadow and the two durations.
  const c5a = ['inverse-gain', 'inverse-loss', 'inverse-link', 'skeleton-highlight'];
  for (const name of c5a) assert.deepEqual(byName(v2.color, name)?.value, hex(src.addedColors[name]), name);
  // CMP-26@ds: the table heading's two colours (board DS11).
  const tableHead = ['table-head-ink', 'table-head-bg'];
  for (const name of tableHead) assert.deepEqual(byName(v2.color, name)?.value, hex(src.addedColors[name]), name);
  assert.equal(v2.color.length, 2 + Object.keys(real.assetColors).length + 2 + 3 + c5a.length + tableHead.length);
  // DS-09@ds FR 5: the two changed shadows and the added one.
  assert.deepEqual(v2.shadow, Object.entries({ ...src.shadows, ...src.addedShadows }).map(([name, value]) => ({ name, value })));
  assert.deepEqual(v2.duration, Object.keys(real.motion).filter((n) => n in src.motion).map((name) => ({ name, value: `${src.motion[name]}ms` })));
  assert.deepEqual(v2.radius, Object.entries(src.addedRadii).map(([name, x]) => ({ name, value: `${x}px` })));
  assert.deepEqual(v2.families, { display: real.ONEST_STACK, sans: real.ONEST_STACK });
  // DS-08@ds item 3: every style the scale changes is in the overrides, with the source's values.
  assert.deepEqual(v2.type.map((t) => t.name).sort(), Object.keys(src.typeStyles).sort());
  for (const [name, style] of Object.entries(src.typeStyles)) {
    const o = byName(v2.type, name);
    if (style.size !== undefined) assert.equal(o.fontSize, real.rem(style.size), name);
    if (style.weight !== undefined) assert.equal(o.fontWeight, style.weight, name);
  }
  assert.equal(v2.absent, undefined);
  // The wordmark keeps Inter Tight in every version (DS-08@ds item 1): a family of its own, not overridden by v2.
  assert.equal(json.type.families.wordmark, real.fontFamilies.wordmark);
  assert.equal(v2.families.wordmark, undefined);
  // v2-only tokens are not at the top while v1 is the default, and are at the top of the committed file (default v2).
  assert.equal(byName(json.color.tokens, 'asset-cash'), undefined);
  assert.equal(byName(json.radius.tokens, 'radius-card'), undefined);
  const top = JSON.parse(committed);
  assert.equal(real.DEFAULT_DESIGN, 'v2');
  assert.ok(byName(top.color.tokens, 'asset-cash') && byName(top.radius.tokens, 'radius-card'));
});

test('design versions: with v2 as the default its own tokens and type metrics are at the top and v1 names them absent', () => {
  const fake = { ...real, DEFAULT_DESIGN: 'v2' };
  const json = buildTokensJson(fake, notes);
  const v = Object.fromEntries(json.designs.versions.map((x) => [x.id, x.overrides]));
  assert.deepEqual(v.v2, {});
  assert.deepEqual(byName(json.color.tokens, 'asset-cash').value.light, real.assetColors['asset-cash'].light.toLowerCase());
  assert.equal(byName(json.radius.tokens, 'radius-card').value, '20px');
  const styles = json.type.groups.flatMap((g) => g.styles);
  assert.equal(byName(styles, 'amount-s').fontWeight, 400);
  assert.deepEqual(v.v1.absent, [...Object.keys(real.assetColors), 'danger-hover', 'danger-pressed', 'inverse-gain', 'inverse-loss', 'inverse-link', 'skeleton-highlight', 'table-head-ink', 'table-head-bg', 'radius-control', 'radius-card', 'radius-banner', 'shadow-toast']);
  assert.deepEqual(byName(v.v1.type, 'amount-s'), { name: 'amount-s', fontWeight: real.typeScale['amount-s'].weight });
});

test('notes: no description says a token is still missing or only proposed', () => {
  const stale = Object.entries(notes.tokens ?? {}).filter(([, text]) => /ще немає|пропозиці/i.test(text));
  assert.deepEqual(stale.map(([name]) => name), []);
});
