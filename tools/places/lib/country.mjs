// Створено: 2026-12-31
// One country: the raw rows of every source → `<CC>.places`. A name is folded by `shopKey` of the API and nothing else.
// The records are first spread over 64 files by the top bits of the hash, then each is sorted alone and appended in
// turn, so memory does not grow with the country.
import fs from 'node:fs';
import path from 'node:path';
import { createGunzip } from 'node:zlib';
import { shopKey } from '../../../apps/api/src/modules/categorization/domain/known-shop-key.ts';
import { codeOfType, readCategories } from './categories.mjs';
import { cellOf, fileOf, hashOfKey, RECORD_BYTES, sortUnique, writePlaces, writeRecord } from './format.mjs';

/** A longer name is not one a statement prints. */
export const MAX_NAME = 300;
const BUCKETS = 64;
const BUFFERED = RECORD_BYTES * 4096;

/** The lines of a raw file, gzipped or plain. */
async function* linesOf(file) {
  let stream = fs.createReadStream(file);
  if (file.endsWith('.gz')) stream = stream.pipe(createGunzip());
  stream.setEncoding('utf8');
  let rest = '';
  for await (const chunk of stream) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    yield* lines;
  }
  if (rest) yield rest;
}

/**
 * `inputs` — `{ source, file }`; a line of a file is name, type, latitude and longitude between tabs. Returns the entry
 * of index.json and the counts of the rows left out, without a type and of a type categories.json does not know.
 */
export async function buildCountry({ cc, inputs, outDir, workDir, label }) {
  const target = path.join(outDir, fileOf(cc));
  const maps = readCategories();
  const bucketDir = fs.mkdtempSync(path.join(workDir, `buckets-${cc}-`));
  const buckets = Array.from({ length: BUCKETS }, (_, i) => ({
    file: path.join(bucketDir, String(i)),
    buffer: Buffer.alloc(BUFFERED),
    used: 0,
  }));
  const flush = (bucket) => {
    fs.appendFileSync(bucket.file, bucket.buffer.subarray(0, bucket.used));
    bucket.used = 0;
  };
  const stats = { read: 0, noName: 0, longName: 0, noPoint: 0, noType: 0, unmapped: {} };
  try {
    for (const { source, file } of inputs) {
      const map = maps[source];
      for await (const line of linesOf(file)) {
        const [name, type, lat, lon] = line.split('\t');
        stats.read++;
        if (name.length > MAX_NAME) {
          stats.longName++;
          continue;
        }
        const key = shopKey(name);
        if (!key) {
          stats.noName++;
          continue;
        }
        const cell = lat && lon ? cellOf(Number(lat), Number(lon)) : null;
        if (cell === null) {
          stats.noPoint++;
          continue;
        }
        let code = 0;
        if (!type) stats.noType++;
        else {
          const known = codeOfType(map, type);
          if (known === null) {
            const unmapped = `${source}: ${type}`;
            stats.unmapped[unmapped] = (stats.unmapped[unmapped] ?? 0) + 1;
          } else code = known;
        }
        const nameHash = hashOfKey(key);
        const bucket = buckets[nameHash[0] >> 2];
        writeRecord(bucket.buffer, bucket.used, nameHash, cell, code);
        bucket.used += RECORD_BYTES;
        if (bucket.used === BUFFERED) flush(bucket);
      }
    }
    buckets.forEach(flush);
    function* sorted() {
      for (const bucket of buckets) {
        yield sortUnique(fs.readFileSync(bucket.file));
        fs.rmSync(bucket.file);
      }
    }
    return { entry: writePlaces(target, label, sorted()), stats };
  } finally {
    fs.rmSync(bucketDir, { recursive: true, force: true });
  }
}
