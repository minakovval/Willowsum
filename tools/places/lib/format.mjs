// Створено: 2026-12-31
// The `.places` file (README.md «Формат»): a header, then records of 13 bytes sorted by their bytes, that is by
// (hash, cell, category), all big endian. Writer, reader (binary search from disk) and the check of a built directory.
import { createHash, hash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAGIC = 'WSPL';
export const FORMAT = 1;
/** magic (4), format (uint16), release label (16, ASCII, zero padded), row count (uint32). */
export const HEADER_BYTES = 26;
export const RECORD_BYTES = 13;
export const COUNTRY = /^[A-Z]{2}$/;
export const LABEL = /^[0-9A-Za-z][0-9A-Za-z._-]{0,15}$/;

export function fileOf(cc) {
  if (!COUNTRY.test(cc)) throw new Error(`not a country code: ${JSON.stringify(String(cc).slice(0, 20))}`);
  return `${cc}.places`;
}

/** The first 8 bytes of SHA-256 of a folded name. */
export const hashOfKey = (key) => hash('sha256', key, 'buffer').subarray(0, 8);

/** The 0.1° cell of a point, row * 3600 + column; null for a point that is not on the globe. */
export function cellOf(lat, lon) {
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return null;
  const row = Math.min(1799, Math.floor((lat + 90) * 10));
  const column = Math.min(3599, Math.floor((lon + 180) * 10));
  return row * 3600 + column;
}

export function writeRecord(buffer, at, nameHash, cell, category) {
  nameHash.copy(buffer, at, 0, 8);
  buffer.writeUInt32BE(cell, at + 8);
  buffer.writeUInt8(category, at + 12);
}

export function header(label, rows) {
  if (!LABEL.test(label)) throw new Error('a release label is 1 to 16 characters: letters, digits, . _ -');
  const out = Buffer.alloc(HEADER_BYTES);
  out.write(MAGIC, 0, 'latin1');
  out.writeUInt16BE(FORMAT, 4);
  out.write(label, 6, 'latin1');
  out.writeUInt32BE(rows, 22);
  return out;
}

function parseHeader(bytes) {
  if (bytes.length < HEADER_BYTES || bytes.toString('latin1', 0, 4) !== MAGIC) throw new Error('not a places file');
  if (bytes.readUInt16BE(4) !== FORMAT) throw new Error('unknown format version');
  return { label: bytes.toString('latin1', 6, 22).replace(/\0+$/, ''), rows: bytes.readUInt32BE(22) };
}

/** The records of a buffer sorted, exact duplicates removed. Latin-1 strings compare as the bytes do. */
export function sortUnique(records) {
  const all = [];
  for (let at = 0; at < records.length; at += RECORD_BYTES) all.push(records.latin1Slice(at, at + RECORD_BYTES));
  all.sort();
  return Buffer.from(all.filter((record, i) => record !== all[i - 1]).join(''), 'latin1');
}

export function sha256File(file) {
  const digest = createHash('sha256');
  const chunk = Buffer.alloc(1 << 20);
  const fd = fs.openSync(file, 'r');
  try {
    for (let n; (n = fs.readSync(fd, chunk)) > 0; ) digest.update(chunk.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return digest.digest('hex');
}

/** Writes the header and the parts, which come in order; returns what index.json says of the file. */
export function writePlaces(file, label, parts) {
  const fd = fs.openSync(file, 'w');
  let rows = 0;
  try {
    fs.writeSync(fd, header(label, 0));
    for (const part of parts) {
      fs.writeFileSync(fd, part);
      rows += part.length / RECORD_BYTES;
    }
    fs.writeSync(fd, header(label, rows), 0, HEADER_BYTES, 0);
  } finally {
    fs.closeSync(fd);
  }
  return { file: path.basename(file), rows, bytes: HEADER_BYTES + rows * RECORD_BYTES, sha256: sha256File(file) };
}

/** Every record of a file with this name hash, read from disk by binary search. */
export function findInFile(file, nameHash) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(HEADER_BYTES);
    fs.readSync(fd, head, 0, HEADER_BYTES, 0);
    const { rows } = parseHeader(head);
    const record = Buffer.alloc(RECORD_BYTES);
    const read = (i) => {
      if (fs.readSync(fd, record, 0, RECORD_BYTES, HEADER_BYTES + i * RECORD_BYTES) !== RECORD_BYTES)
        throw new Error('the file is shorter than its header says');
      return record;
    };
    let low = 0;
    let high = rows;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (read(middle).compare(nameHash, 0, 8, 0, 8) < 0) low = middle + 1;
      else high = middle;
    }
    const found = [];
    for (let i = low; i < rows && read(i).compare(nameHash, 0, 8, 0, 8) === 0; i++)
      found.push({ cell: record.readUInt32BE(8), category: record.readUInt8(12) });
    return found;
  } finally {
    fs.closeSync(fd);
  }
}

function checkFile(file, label, entry, codes) {
  if (fs.statSync(file).size !== entry.bytes) return 'size differs from index.json';
  if (sha256File(file) !== entry.sha256) return 'checksum differs from index.json';
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(HEADER_BYTES);
    fs.readSync(fd, head);
    const found = parseHeader(head);
    if (found.label !== label) return 'another release label';
    if (found.rows !== entry.rows || entry.bytes !== HEADER_BYTES + entry.rows * RECORD_BYTES)
      return 'row count differs';
    const chunk = Buffer.alloc(RECORD_BYTES * 65536);
    let previous = null;
    for (let left = entry.rows; left > 0; ) {
      const n = Math.min(left, 65536) * RECORD_BYTES;
      if (fs.readSync(fd, chunk, 0, n, null) !== n) return 'shorter than its header says';
      for (let at = 0; at < n; at += RECORD_BYTES) {
        const record = chunk.subarray(at, at + RECORD_BYTES);
        if (previous && previous.compare(record) >= 0) return 'records out of order';
        if (record[12] >= codes) return 'unknown category code';
        previous = record;
      }
      previous = Buffer.from(previous);
      left -= n / RECORD_BYTES;
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/** What is wrong with a built directory: one line per problem, none when it is whole. */
export function checkDirectory(dir) {
  let index;
  try {
    index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  } catch (error) {
    return [`index.json: ${error.message}`];
  }
  const problems = [];
  const listed = new Set();
  for (const [cc, entry] of Object.entries(index.countries)) {
    try {
      const name = fileOf(cc);
      listed.add(name);
      const problem = checkFile(path.join(dir, name), index.label, entry, index.categories.length);
      if (problem) problems.push(`${name}: ${problem}`);
    } catch (error) {
      problems.push(`${cc.slice(0, 20)}: ${error.message}`);
    }
  }
  for (const name of fs.readdirSync(dir))
    if (name.endsWith('.places') && !listed.has(name)) problems.push(`${name}: not in index.json`);
  return problems;
}
