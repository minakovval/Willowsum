#!/usr/bin/env node
// Створено: 2026-12-31
// The base of the world's shops and places, one file per country (README.md).
//   node tools/places/index.mjs build --work <dir> --out <dir> [--duckdb <path>] [--countries UA,MC] [--memory 5GB]
//     [--threads 4] [--workers 4] [--label <release>] [--skip-extract]
//   node tools/places/index.mjs check <dir>
//   node tools/places/index.mjs find <dir> <CC> <name>
import path from 'node:path';
import { parseArgs } from 'node:util';
import { shopKey } from '../../apps/api/src/modules/categorization/domain/known-shop-key.ts';
import { build, report } from './lib/build.mjs';
import { checkDirectory, fileOf, findInFile, hashOfKey } from './lib/format.mjs';

const USAGE = 'Usage: node tools/places/index.mjs build --work <dir> --out <dir> [options] | check <dir> | find <dir> <CC> <name>';

async function main([command, ...rest]) {
  if (command === 'build') {
    const { values } = parseArgs({
      args: rest,
      options: {
        ...Object.fromEntries(
          ['work', 'out', 'duckdb', 'countries', 'memory', 'threads', 'workers', 'label'].map((n) => [n, { type: 'string' }]),
        ),
        'skip-extract': { type: 'boolean' },
      },
    });
    if (!values.work || !values.out) throw new Error(USAGE);
    const { work, out, threads, workers, countries, 'skip-extract': skipExtract, ...options } = values;
    const built = await build({
      ...options,
      workDir: work,
      outDir: out,
      skipExtract,
      countries: countries?.split(','),
      ...(threads && { threads: Number(threads) }),
      ...(workers && { workers: Number(workers) }),
    });
    console.log(report(built));
  } else if (command === 'check' && rest.length === 1) {
    const problems = checkDirectory(rest[0]);
    if (problems.length) throw new Error(problems.join('\n'));
    console.log('whole: checksums, order and counts agree with index.json');
  } else if (command === 'find' && rest.length === 3) {
    const [dir, cc, name] = rest;
    console.log(JSON.stringify(findInFile(path.join(dir, fileOf(cc)), hashOfKey(shopKey(name)))));
  } else throw new Error(USAGE);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`places: ${error.message}`);
  process.exitCode = 1;
});
