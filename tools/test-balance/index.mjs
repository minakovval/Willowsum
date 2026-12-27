// CICD-02: splits slow test files into parts of about equal time, by the seconds recorded from a CI run
// (times.mjs writes them). Used by the e2e parts (apps/web/e2e/playwright.config.ts) and the integration shards
// (apps/api/test/balanced-sequencer.ts). Pure and deterministic: every part is computed on its own runner.
import fs from 'node:fs';
import path from 'node:path';

/** The e2e specs that run one file at a time after the others (playwright.config.ts says why). */
export const E2E_ACCEPTANCE = /acc-poc-.*\.spec\.ts$/;
export const E2E_LOAD = /\.load\.spec\.ts$/;

/** Workers of the CI e2e job: a serial file holds all of them, so it counts that many times. */
const E2E_WORKERS = 2;

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function median(values) {
  if (!values.length) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The weight of each file: its recorded seconds, else the median of the recorded ones of `files`. */
function weights(files, seconds) {
  const known = (f) => Object.hasOwn(seconds, f);
  const rest = median(files.filter(known).map((f) => seconds[f]));
  return new Map(files.map((f) => [f, known(f) ? seconds[f] : rest]));
}

/**
 * `files` in `parts` lists: the longest first onto the least loaded part (ties: by name, the lower part).
 * `load` is what each part already carries. Recorded names that are not in `files` are ignored.
 */
export function splitFiles(files, seconds, parts, load = []) {
  const weight = weights(files, seconds);
  const loads = Array.from({ length: parts }, (_, i) => load[i] ?? 0);
  const out = loads.map(() => []);
  for (const file of [...files].sort((a, b) => weight.get(b) - weight.get(a) || byName(a, b))) {
    const least = loads.indexOf(Math.min(...loads));
    out[least].push(file);
    loads[least] += weight.get(file);
  }
  return out;
}

/** Every file under `dir` that ends with `suffix`, as sorted `/` paths relative to `dir`. */
export function listFiles(dir, suffix) {
  return fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((f) => f.split(path.sep).join('/'))
    .filter((f) => f.endsWith(suffix) && !f.split('/').includes('node_modules'))
    .sort(byName);
}

/** `WS_E2E_PART`: `1/2` or `2/2`; unset or `1/1` is the whole suite (null). Anything else throws. */
export function e2ePart(value) {
  if (value === undefined || value === '' || value === '1/1') return null;
  if (value !== '1/2' && value !== '2/2') throw new Error(`WS_E2E_PART is 1/1, 1/2 or 2/2, not «${value}»`);
  const [index, count] = value.split('/').map(Number);
  return { index, count };
}

/**
 * One part of the e2e suite over `specs` (paths relative to the e2e folder): the specs of the parallel project, and
 * whether this part also runs the serial projects (the last one does, and starts with their time).
 */
export function e2ePartSpecs(specs, seconds, { index, count }) {
  const isSerial = (f) => E2E_ACCEPTANCE.test(f) || E2E_LOAD.test(f);
  const weight = weights(specs, seconds);
  const serialLoad = specs.filter(isSerial).reduce((sum, f) => sum + weight.get(f) * E2E_WORKERS, 0);
  const load = Array.from({ length: count }, (_, i) => (i === count - 1 ? serialLoad : 0));
  const parallel = splitFiles(specs.filter((f) => !isSerial(f)), seconds, count, load);
  return { specs: parallel[index - 1], serial: index === count };
}
