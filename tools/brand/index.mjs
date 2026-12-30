#!/usr/bin/env node
// DS-02: the product name and mark from one source, `brand/`. Writes every generated file; `--check` changes nothing
// and fails with the list of stale files. Plain Node 22; a browser is needed only to draw a PNG that changed.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from './lib/generate.mjs';
import { renderPng } from './lib/png.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
if (args.some((a) => a !== '--check')) {
  console.error('usage: node tools/brand/index.mjs [--check]');
  process.exit(2);
}
const check = args.includes('--check');
try {
  const stale = await generate(root, { check, render: renderPng });
  if (check && stale.length) {
    console.error(`Stale (run: node tools/brand/index.mjs):\n${stale.map((f) => `  ${f}`).join('\n')}`);
    process.exit(1);
  }
  console.log(stale.length ? `written:\n${stale.map((f) => `  ${f}`).join('\n')}` : 'brand files are up to date');
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
