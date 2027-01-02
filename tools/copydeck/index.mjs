#!/usr/bin/env node
// Створено: 2027-01-02
// node tools/copydeck/index.mjs build --out <dir> [--commit <sha>] | check | changes --base <ref> (README.md).
// Reads the catalogues of the repository around the current directory. Git runs without a shell. No network.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { buildRows, changes, problems } from './lib.mjs';

const USAGE = 'usage: copydeck build --out <dir> [--commit <sha>] | check | changes --base <ref>';
const MESSAGES = 'packages/i18n/src/messages';
const LANGUAGES = ['uk', 'en'];
const LABELS = { added: 'додано', changed: 'змінено', removed: 'прибрано' };

const git = (args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

/** `{ uk, en }` from the two catalogue files; `file(lang)` gives the path of each. */
async function load(file) {
  const entries = LANGUAGES.map(async (lang) => [lang, (await import(pathToFileURL(file(lang)).href))[lang]]);
  return Object.fromEntries(await Promise.all(entries));
}

const working = (root) => load((lang) => path.join(root, MESSAGES, `${lang}.ts`));

async function atCommit(commit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copydeck-'));
  // .mts: an ES module wherever the temp directory is.
  const file = (lang) => path.join(dir, `${lang}.mts`);
  try {
    for (const lang of LANGUAGES) fs.writeFileSync(file(lang), git(['show', `${commit}:${MESSAGES}/${lang}.ts`]));
    return await load(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function markdown(list) {
  if (!list.length) return 'Тексти не змінено';
  const one = (text) => `«${text.replaceAll('\n', ' | ')}»`;
  const line = ({ kind, key, old, new: now }) => {
    const text =
      kind === 'changed'
        ? LANGUAGES.filter((l) => old[l] !== now[l]).map((l) => `${l} ${one(old[l])} → ${one(now[l])}`)
        : LANGUAGES.map((l) => `${l} ${one((now ?? old)[l])}`);
    return `- ${LABELS[kind]} \`${key}\`: ${text.join('; ')}`;
  };
  const sections = Map.groupBy(list, (change) => change.name);
  return [...sections].map(([name, own]) => `**${name}**\n\n${own.map(line).join('\n')}`).join('\n\n');
}

function report(found) {
  for (const message of found) process.stderr.write(`copydeck: ${message}\n`);
  return found.length ? 1 : 0;
}

async function main(argv) {
  const [command, ...rest] = argv;
  const options = { out: { type: 'string' }, commit: { type: 'string' }, base: { type: 'string' } };
  const { values } = parseArgs({ args: rest, options });
  const known = command === 'check' || (command === 'build' && values.out) || (command === 'changes' && values.base);
  if (!known) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const root = git(['rev-parse', '--show-toplevel']).trim();
  const now = await working(root);
  if (command === 'changes') {
    const base = git(['merge-base', '--end-of-options', values.base, 'HEAD']).trim();
    process.stdout.write(`${markdown(changes(await atCommit(base), now))}\n`);
    return 0;
  }
  const found = problems(now.uk, now.en);
  if (command === 'check' || found.length) return report(found);
  const rows = buildRows(now.uk, now.en);
  const meta = {
    commit: values.commit ?? git(['rev-parse', '--short', 'HEAD']).trim(),
    built: new Date().toISOString().slice(0, 10),
  };
  fs.mkdirSync(values.out, { recursive: true });
  const write = (name, content) => fs.writeFileSync(path.join(values.out, name), content);
  write('texts.json', `[\n${rows.map((row) => JSON.stringify(row)).join(',\n')}\n]\n`);
  write('meta.json', JSON.stringify(meta));
  fs.copyFileSync(new URL('./index.html', import.meta.url), path.join(values.out, 'index.html'));
  process.stdout.write(`${rows.length} texts in ${values.out}\n`);
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`copydeck: ${e.message}\n`);
  process.exitCode = 1;
}
