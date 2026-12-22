#!/usr/bin/env node
// Створено: 2026-12-22 · Оновлено: 2026-12-22
// Colours of the approved v2 canvas boards come from the design tokens (owner, 2026-12-22: «Перевести кольори на
// токени»). A board writes `var(--ws-ink,#1B2230)`: the token name says what the colour is, the value after the comma
// draws it, because a board opens without the application's style sheet. `--write` turns raw hex colours that are exactly
// a token (light theme, design v2) into this form and refreshes every value after the comma from
// packages/ui/src/tokens/*.ts; `--check` (test/boards.test.mjs in CI) fails when a board differs from that.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const BOARDS = 'design/canvas-proposals/2026-12-21-v2';

// One value can have several names, so the CSS property chooses: only names that say what the property paints.
const TEXT = ['ink', 'ink-muted', 'brand', 'on-brand', 'link', 'loss', 'gain', 'on-warning', 'border-control'];
const LINE = ['line', 'border-control', 'ink-muted', 'surface-300', 'brand', 'link', 'loss', 'warning-line'];
const FILL = ['surface-100', 'surface-200', 'surface-300', 'surface-inset', 'line', 'ink', 'ink-muted', 'border-control', 'brand',
  'brand-2', 'brand-tint', 'accent', 'gain', 'loss', 'warning-line', 'disabled-bg', 'tint-info', 'tint-warning', 'tint-negative'];
const ROLES = {
  color: TEXT,
  background: FILL,
  'background-color': FILL,
  fill: FILL,
  stroke: [...LINE, 'gain', 'brand-2'],
  ...Object.fromEntries(['border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-color'].map((p) => [p, LINE])),
  // An outline on a board is a focus ring. A disabled button's text cannot be told by its property: name it by hand.
  outline: ['focus', ...LINE],
};

/** Colour tokens of the light theme of design v2: name → `#RRGGBB`. */
export function lightColors(t) {
  const v2 = t.designTokens('v2');
  const all = { ...v2.colors, ...(v2.addedColors ?? {}) };
  return Object.fromEntries(Object.entries(all).map(([name, c]) => [name, c.light]).filter(([, v]) => /^#[0-9a-f]{6}$/i.test(v)).map(([n, v]) => [n, v.toUpperCase()]));
}

/** The board text with token names in place of raw colours. Pure; a second run changes nothing. */
export function toTokens(text, colors) {
  const refreshed = text.replace(/var\(--ws-([\w-]+),\s*#[0-9a-f]{6}\)/gi, (_, name) => {
    if (!colors[name]) throw new Error(`unknown colour token --ws-${name}`);
    return `var(--ws-${name},${colors[name]})`;
  });
  // `property:` of a style or `property="` of an SVG shape, then the rest of its value up to the colour.
  return refreshed.replace(/(?<![\w-])([a-z-]+)(:\s*|=")([^:;"'<>{}#(]*)(#[0-9a-f]{6})(?=[;}"'>\s])/gi, (all, prop, sep, before, hex) => {
    const name = ROLES[prop]?.find((n) => colors[n] === hex.toUpperCase());
    return name ? `${prop}${sep}${before}var(--ws-${name},${colors[name]})` : all;
  });
}

/** Rewrites the boards (`write`) or lists those that differ. */
export async function run(write) {
  const colors = lightColors(await import(pathToFileURL(path.join(ROOT, 'packages/ui/src/tokens/index.ts'))));
  const dir = path.join(ROOT, BOARDS);
  const changed = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.dc.html'))) {
    const before = readFileSync(path.join(dir, file), 'utf8');
    const after = toTokens(before, colors);
    if (after === before) continue;
    changed.push(file);
    if (write) writeFileSync(path.join(dir, file), after);
  }
  return changed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode !== '--write' && mode !== '--check') {
    console.error('usage: node tools/tokens-json/boards.mjs --write | --check');
    process.exit(2);
  }
  const changed = await run(mode === '--write');
  console.log(changed.length ? `${mode === '--write' ? 'updated' : 'differ from the tokens'}: ${changed.join(', ')}` : 'boards match the tokens');
  if (mode === '--check' && changed.length) process.exit(1);
}
