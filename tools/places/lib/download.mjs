// Створено: 2026-12-31
// `download --dir <dir>`: the published base onto this computer, without credentials. release.json pins index.json,
// index.json pins every file's size and SHA-256; a file appears under its name only whole and checked.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileOf, sha256File } from './format.mjs';

const INDEX_MAX = 1 << 20;
const words = (text) => new Set(text.split(' '));
/** The EU (with its outermost regions), the EEA and Britain. */
const EUROPE = words('AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB GP MQ GF RE YT MF');
/** The others that pay in euro: a look-up in euro needs them too. */
const EURO_ELSEWHERE = words('AD MC SM VA ME XK AX BL PM TF');
const rank = (cc) => (cc === 'UA' ? 0 : EUROPE.has(cc) ? 1 : cc === 'CH' ? 2 : EURO_ELSEWHERE.has(cc) ? 3 : 4);

export const order = (countries) => [...countries].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

/** One file to `<target>.part` and, when its size and checksum are the expected ones, to `target`. */
async function take(fetch, url, target, { limit, bytes, sha256, stallMs }) {
  const part = `${target}.part`;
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

export async function download({ dir, release, fetch = globalThis.fetch, log = console.log, stallMs = 60_000 }) {
  fs.mkdirSync(dir, { recursive: true });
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
    verified = JSON.parse(fs.readFileSync(verifiedFile, 'utf8'));
  } catch {
    // nothing taken yet
  }
  const failed = [];
  let inARow = 0;
  let taken = 0;
  for (const cc of order(Object.keys(countries))) {
    const name = fileOf(cc);
    const { bytes, sha256 } = countries[cc];
    const target = path.join(dir, name);
    if (verified[name] === sha256 && fs.existsSync(target) && fs.statSync(target).size === bytes) continue;
    try {
      await take(fetch, base + name, target, { limit: bytes, bytes, sha256, stallMs });
      verified[name] = sha256;
      fs.writeFileSync(verifiedFile, JSON.stringify(verified));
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
