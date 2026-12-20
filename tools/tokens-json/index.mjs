#!/usr/bin/env node
// Створено: 2026-12-20 · Оновлено: 2026-12-20
// Release ds, row B3. `--write` regenerates design/design-system/tokens.json from packages/ui/src/tokens/*.ts and
// design/design-system/tokens.notes.json; `--check` (CI, light `requirements` job) fails when the committed file differs.
// Runs on plain Node 22 (type stripping), without `pnpm install`: the token files import nothing outside themselves.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTokensJson, render } from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TARGET = 'design/design-system/tokens.json';
const NOTES = 'design/design-system/tokens.notes.json';

const mode = process.argv[2];
if (mode !== '--write' && mode !== '--check') {
  console.error('usage: node tools/tokens-json/index.mjs --write | --check');
  process.exit(2);
}
const tokens = await import(path.join(ROOT, 'packages/ui/src/tokens/index.ts'));
const notes = JSON.parse(readFileSync(path.join(ROOT, NOTES), 'utf8'));
const text = render(buildTokensJson(tokens, notes));
const file = path.join(ROOT, TARGET);
if (mode === '--write') {
  writeFileSync(file, text);
  console.log(`${TARGET} written`);
} else {
  if (!existsSync(file) || readFileSync(file, 'utf8') !== text) {
    console.error(`::error file=${TARGET}::${TARGET} is not generated from the token source. Edit packages/ui/src/tokens/*.ts (values) or ${NOTES} (descriptions), then run: node tools/tokens-json/index.mjs --write`);
    process.exit(1);
  }
  console.log(`${TARGET} matches the token source`);
}
