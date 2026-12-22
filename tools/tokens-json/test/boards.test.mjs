// Створено: 2026-12-22 · Оновлено: 2026-12-22
// The approved v2 boards name design tokens instead of raw colours (owner, 2026-12-22: «Перевести кольори на токени»).
import assert from 'node:assert/strict';
import test from 'node:test';
import { run, toTokens } from '../boards.mjs';

const colors = { ink: '#1B2230', line: '#E5E5E2', 'surface-200': '#FFFFFF', 'on-brand': '#FFFFFF', loss: '#B3261E' };

test('the real boards hold no raw colour that has a token, and every value after the comma is current', async () => {
  assert.deepEqual(await run(false), [], 'run: node tools/tokens-json/boards.mjs --write');
});

test('the CSS property chooses the name when one value has several', () => {
  assert.equal(toTokens('color:#ffffff;background: #FFFFFF"', colors), 'color:var(--ws-on-brand,#FFFFFF);background: var(--ws-surface-200,#FFFFFF)"');
});

test('an outline is a focus ring, and a name chosen by hand stays', () => {
  const same = { link: '#1D4F91', focus: '#1D4F91', 'ink-muted': '#566174', 'disabled-ink': '#566174' };
  assert.equal(toTokens('outline:2px solid #1D4F91;', same), 'outline:2px solid var(--ws-focus,#1D4F91);');
  assert.equal(toTokens('color:var(--ws-disabled-ink,#566174);', same), 'color:var(--ws-disabled-ink,#566174);');
});

test('a colour inside a longer value, an unquoted attribute, a style sheet rule and an SVG shape are all found', () => {
  assert.equal(toTokens('border:1px solid #E5E5E2;', colors), 'border:1px solid var(--ws-line,#E5E5E2);');
  assert.equal(toTokens('<i style=color:#1B2230>', colors), '<i style=color:var(--ws-ink,#1B2230)>');
  assert.equal(toTokens('body{color:#1B2230}', colors), 'body{color:var(--ws-ink,#1B2230)}');
  assert.equal(toTokens('<path stroke="#B3261E">', colors), '<path stroke="var(--ws-loss,#B3261E)">');
});

test('a colour without a token, a colour in prose and one in data stay as they are', () => {
  for (const text of ['color:#123456;', 'текст #1B2230 у примітці', "{ c: '#1B2230' }", 'box-shadow:0 1px 2px #1B2230;']) assert.equal(toTokens(text, colors), text);
});

test('a changed token value reaches the boards, a second run changes nothing, an unknown name is an error', () => {
  const once = toTokens('color:var(--ws-ink,#000000);', colors);
  assert.equal(once, 'color:var(--ws-ink,#1B2230);');
  assert.equal(toTokens(once, colors), once);
  assert.throws(() => toTokens('color:var(--ws-gone,#000000);', colors), /unknown colour token --ws-gone/);
});
