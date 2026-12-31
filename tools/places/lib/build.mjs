// Створено: 2026-12-31
// The whole build: extract each source, then every country in one of several processes, then index.json.
import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CODES } from './categories.mjs';
import { COUNTRY, fileOf, FORMAT, HEADER_BYTES, LABEL, RECORD_BYTES } from './format.mjs';
import { extract, OVERTURE_RELEASE, SOURCES } from './sources.mjs';

/** The raw files of each country, the biggest country first. */
export function rawInputs(rawDir, countries) {
  const found = new Map();
  for (const source of Object.keys(SOURCES)) {
    const dir = path.join(rawDir, source);
    if (!fs.existsSync(dir)) throw new Error(`no raw rows of ${source} in ${rawDir}`);
    for (const partition of fs.readdirSync(dir)) {
      const cc = partition.replace(/^cc=/, '');
      if (!COUNTRY.test(cc)) throw new Error(`a partition that is not a country: ${JSON.stringify(partition)}`);
      if (countries && !countries.includes(cc)) continue;
      const job = found.get(cc) ?? { cc, inputs: [], size: 0 };
      for (const name of fs.readdirSync(path.join(dir, partition))) {
        const file = path.join(dir, partition, name);
        job.inputs.push({ source, file });
        job.size += fs.statSync(file).size;
      }
      found.set(cc, job);
    }
  }
  return [...found.values()].sort((a, b) => b.size - a.size);
}

function inProcesses(jobs, workers) {
  const results = [];
  let next = 0;
  const run = () =>
    new Promise((resolve, reject) => {
      const child = fork(new URL('./worker.mjs', import.meta.url), { execArgv: ['--max-old-space-size=768'] });
      let done = false;
      const give = () => {
        if (next < jobs.length) return child.send(jobs[next++]);
        done = true;
        child.disconnect();
        resolve();
      };
      child.on('message', (result) => {
        if (result.error) {
          child.kill();
          return reject(new Error(`${result.cc}: ${result.error}`));
        }
        results.push(result);
        give();
      });
      child.on('exit', (code) => done || reject(new Error(`a build process stopped with ${code}`)));
      give();
    });
  return Promise.all(Array.from({ length: Math.min(workers, jobs.length) }, run)).then(() => results);
}

export async function build({ outDir, workDir, countries, workers = 4, skipExtract, label = OVERTURE_RELEASE, ...options }) {
  if (!LABEL.test(label)) throw new Error('--label is 1 to 16 characters: letters, digits, . _ -');
  if (!Number.isInteger(workers) || workers < 1) throw new Error('--workers is a positive number');
  if (countries?.some((cc) => !COUNTRY.test(cc))) throw new Error('--countries takes two-letter codes');
  const rawDir = path.join(path.resolve(workDir), 'raw');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  const seconds = {};
  const timed = async (step, work) => {
    const start = Date.now();
    const result = await work();
    seconds[step] = Math.round((Date.now() - start) / 1000);
    return result;
  };
  if (!skipExtract)
    for (const source of Object.keys(SOURCES))
      await timed(source, () =>
        extract(source, { ...options, rawDir, tempDir: path.join(path.resolve(workDir), 'tmp'), countries }),
      );
  const jobs = rawInputs(rawDir, countries).map(({ cc, inputs }) => ({ cc, inputs, outDir, workDir, label }));
  const absent = countries?.filter((cc) => !jobs.some((job) => job.cc === cc)) ?? [];
  if (absent.length) throw new Error(`no rows of ${absent.join(', ')}`);
  if (jobs.length === 0) throw new Error('no rows to build from');
  // What an earlier build left must not join this release; removed only once there is something to build.
  for (const name of fs.readdirSync(outDir))
    if (name === 'index.json' || /^[A-Z]{2}\.places$/.test(name)) fs.rmSync(path.join(outDir, name));
  const results = await timed('countries', () => inProcesses(jobs, workers));
  results.sort((a, b) => a.cc.localeCompare(b.cc));
  const index = {
    format: FORMAT,
    label,
    headerBytes: HEADER_BYTES,
    recordBytes: RECORD_BYTES,
    sources: Object.values(SOURCES).map(({ name, release, licence, licenceUrl, attribution }) => ({
      name,
      release,
      licence,
      licenceUrl,
      attribution,
    })),
    categories: CODES,
    countries: Object.fromEntries(results.map(({ cc, entry }) => [cc, { ...entry, file: fileOf(cc) }])),
  };
  fs.writeFileSync(path.join(outDir, 'index.json'), `${JSON.stringify(index, null, 1)}\n`);
  return { index, results, seconds };
}

/** What the build prints: the sizes, the biggest countries, the rows left out and the types nobody mapped. */
export function report({ results, seconds }) {
  const total = { read: 0, noName: 0, longName: 0, noPoint: 0, noType: 0, records: 0, bytes: 0 };
  const unmapped = new Map();
  for (const { entry, stats } of results) {
    for (const key of ['read', 'noName', 'longName', 'noPoint', 'noType']) total[key] += stats[key];
    total.records += entry.rows;
    total.bytes += entry.bytes;
    for (const [type, n] of Object.entries(stats.unmapped)) unmapped.set(type, (unmapped.get(type) ?? 0) + n);
  }
  const bySize = [...results].sort((a, b) => b.entry.rows - a.entry.rows);
  const shown = bySize.filter(({ cc }, i) => i < 5 || cc === 'UA' || cc === 'ES');
  const missed = [...unmapped.values()].reduce((a, b) => a + b, 0);
  return [
    `seconds: ${JSON.stringify(seconds)}`,
    `countries: ${results.length}; rows read: ${total.read}; records: ${total.records}; bytes: ${total.bytes}`,
    `left out: no name ${total.noName}, name too long ${total.longName}, no point ${total.noPoint}`,
    ...shown.map(
      ({ cc, entry, stats, seconds: s }) => `${cc}: read ${stats.read}, records ${entry.rows}, ${entry.bytes} bytes, ${s} s`,
    ),
    `no type: ${total.noType}; unmapped types: ${missed} rows (${((100 * missed) / Math.max(1, total.read)).toFixed(3)} %)`,
    ...[...unmapped].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([type, n]) => `  ${n}\t${type}`),
  ].join('\n');
}
