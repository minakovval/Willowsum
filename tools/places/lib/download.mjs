// Створено: 2026-12-31
// `download --dir <dir>`: the published base onto this computer, without credentials. release.json pins index.json,
// index.json pins every file's size and SHA-256; a file appears under its name only whole and checked.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileOf, sha256File } from './format.mjs';

const INDEX_MAX = 1 << 20;
/** Room that stays free after the base: a full disk would stop the database and everything else. */
const RESERVE = 2e9;
const DAY = 24 * 3600_000;
const words = (text) => new Set(text.split(' '));
/** The EU (with its outermost regions), the EEA and Britain. */
const EUROPE = words('AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB GP MQ GF RE YT MF');
/** The others that pay in euro: a look-up in euro needs them too. */
const EURO_ELSEWHERE = words('AD MC SM VA ME XK AX BL PM TF');
const rank = (cc) => (cc === 'UA' ? 0 : EUROPE.has(cc) ? 1 : cc === 'CH' ? 2 : EURO_ELSEWHERE.has(cc) ? 3 : 4);

export const order = (countries) => [...countries].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

/** Unfinished files of a start that was killed; a live download writes to its own within the stall time. */
function removeOrphans(dir) {
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.part')) continue;
    const file = path.join(dir, name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > DAY) fs.rmSync(file, { force: true });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

/** A name of its own for each attempt: two downloads at once never write into one file. */
const partOf = (target) => `${target}.${process.pid}.${randomBytes(4).toString('hex')}.part`;

/** One file to a `.part` beside `target` and, when its size and checksum are the expected ones, to `target`. */
async function take(fetch, url, target, { limit, bytes, sha256, stallMs }) {
  const part = partOf(target);
  const stop = new AbortController();
  let timer;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(new Error('the download stalled')), stallMs);
  };
  const fd = fs.openSync(part, 'w');
  try {
    alive();
    const response = await fetch(url, { signal: stop.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const digest = createHash('sha256');
    let size = 0;
    for await (const chunk of response.body) {
      alive();
      size += chunk.length;
      if (size > limit) throw new Error('longer than index.json says');
      digest.update(chunk);
      fs.writeFileSync(fd, chunk);
    }
    if ((bytes !== undefined && size !== bytes) || digest.digest('hex') !== sha256)
      throw new Error('the checksum differs');
    fs.renameSync(part, target);
  } finally {
    clearTimeout(timer);
    fs.closeSync(fd);
    fs.rmSync(part, { force: true });
  }
}

export async function download(options) {
  const { dir, release, fetch = globalThis.fetch, log = console.log, stallMs = 60_000, statfs = fs.statfsSync } = options;
  fs.mkdirSync(dir, { recursive: true });
  removeOrphans(dir);
  const base = `https://github.com/${release.repository}/releases/download/places-${release.label}/`;
  const indexFile = path.join(dir, 'index.json');
  if (!fs.existsSync(indexFile) || sha256File(indexFile) !== release.indexSha256)
    await take(fetch, `${base}index.json`, indexFile, { limit: INDEX_MAX, sha256: release.indexSha256, stallMs }).catch(
      (error) => {
        throw new Error(`index.json: ${error.message}`);
      },
    );
  const { countries } = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  const verifiedFile = path.join(dir, 'verified.json');
  let verified = {};
  try {
    verified = JSON.parse(fs.readFileSync(verifiedFile, 'utf8')) ?? {};
  } catch {
    // nothing taken yet
  }
  const missing = order(Object.keys(countries)).filter((cc) => {
    const name = fileOf(cc);
    const target = path.join(dir, name);
    const { bytes, sha256 } = countries[cc];
    return !(verified[name] === sha256 && fs.existsSync(target) && fs.statSync(target).size === bytes);
  });
  const needed = missing.reduce((sum, cc) => sum + countries[cc].bytes, 0);
  const { bavail, bsize } = statfs(dir);
  if (missing.length && bavail * bsize < needed + RESERVE) {
    const gb = (bytes) => (bytes / 1e9).toFixed(1);
    throw new Error(`not enough free space in ${dir}: ${gb(needed)} GB to take and ${gb(RESERVE)} GB to spare, ${gb(bavail * bsize)} GB free`);
  }
  const failed = [];
  let inARow = 0;
  let taken = 0;
  for (const cc of missing) {
    const name = fileOf(cc);
    const { bytes, sha256 } = countries[cc];
    const target = path.join(dir, name);
    try {
      await take(fetch, base + name, target, { limit: bytes, bytes, sha256, stallMs });
      verified[name] = sha256;
      const next = partOf(verifiedFile);
      fs.writeFileSync(next, JSON.stringify(verified));
      fs.renameSync(next, verifiedFile);
      inARow = 0;
      taken += 1;
    } catch (error) {
      failed.push(`${name}: ${error.message}`);
      // No storm: a network that is gone is not asked 260 times; the next start goes on from here.
      if (++inARow === 3) break;
    }
  }
  if (failed.length) throw new Error(`${taken} files taken, then: ${failed[0]}; the rest at the next start`);
  if (taken) log(`places: ${taken} files taken into ${dir}`);
}
