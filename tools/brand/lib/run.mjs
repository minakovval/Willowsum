// The whole chain of the one command: the files generated from brand/, then the token files built from the mark
// colours (their own generators, run in their own process so that they read the colours just written).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { generate } from './generate.mjs';

export const DERIVED_STEPS = [
  {
    path: 'packages/ui/src/styles/tokens.css',
    write: ['packages/ui/scripts/generate-tokens-css.ts'],
    check: ['packages/ui/scripts/generate-tokens-css.ts', '--check'],
  },
  {
    path: 'design/design-system/tokens.json',
    write: ['tools/tokens-json/index.mjs', '--write'],
    check: ['tools/tokens-json/index.mjs', '--check'],
  },
];

/** Options and result as of `generate`: the stale files (the written ones when not checking). */
export async function run(root, options = {}) {
  const stale = await generate(root, options);
  const read = (file) => (existsSync(path.join(root, file)) ? readFileSync(path.join(root, file), 'utf8') : undefined);
  for (const step of DERIVED_STEPS) {
    const before = read(step.path);
    const child = spawnSync(process.execPath, options.check ? step.check : step.write, { cwd: root, encoding: 'utf8' });
    const failed = child.status !== 0;
    // Exit 1 of a check means «stale»; anything else is an error of the generator itself.
    if (failed && !(options.check && child.status === 1))
      throw new Error(`${step.path}: its generator failed\n${child.stderr ?? child.error}`);
    if (failed || (!options.check && read(step.path) !== before)) stale.push(step.path);
  }
  return stale;
}
