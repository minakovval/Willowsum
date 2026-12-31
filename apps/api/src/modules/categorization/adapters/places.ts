import { hash } from "node:crypto";
import { open, readFile, stat, type FileHandle } from "node:fs/promises";
import path from "node:path";
import type { PlacesPort } from "../application/places.ts";
import { shopKey } from "../domain/known-shop-key.ts";
import type { City, Gazetteer } from "../domain/purchase-place.ts";

/**
 * BUD-14@main-flows FR 11: the reader of the base of places (format: tools/places/README.md): per country a file of
 * 13-byte records (8 bytes of SHA-256 of the folded name, cell uint32, category uint8) sorted by their bytes, found by
 * binary search from disk. Files stay open; index.json is read again when it changes (a new release).
 */
const HEADER = 26;
const RECORD = 13;
const BLOCK = 512;

interface Index {
  readonly label: string;
  readonly categories: readonly string[];
  readonly countries: Readonly<Record<string, { readonly rows: number; readonly bytes: number }>>;
}

interface Base {
  readonly stamp: string;
  readonly index: Index;
  readonly files: Map<string, Promise<FileHandle>>;
}

async function read(file: FileHandle, at: number, length: number): Promise<Buffer> {
  const out = Buffer.alloc(length);
  const { bytesRead } = await file.read(out, 0, length, at);
  if (bytesRead !== length) throw new Error("shorter than its header says");
  return out;
}

async function openCountry(file: string, index: Index, country: string): Promise<FileHandle> {
  const { rows, bytes } = index.countries[country]!;
  const handle = await open(file, "r");
  try {
    const head = await read(handle, 0, HEADER);
    const whole = (await handle.stat()).size === bytes && bytes === HEADER + rows * RECORD;
    const label = head.toString("latin1", 6, 22).replace(/\0+$/u, "");
    if (!whole || head.toString("latin1", 0, 4) !== "WSPL" || head.readUInt16BE(4) !== 1)
      throw new Error("not a whole places file");
    if (label !== index.label || head.readUInt32BE(22) !== rows) throw new Error("another release");
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/** The categories (codes) of the records with this name hash, `cells` — only of these cells. */
async function search(
  file: FileHandle,
  rows: number,
  nameHash: Buffer,
  cells: ReadonlySet<number> | undefined,
): Promise<number[]> {
  let low = 0;
  let high = rows;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const record = await read(file, HEADER + middle * RECORD, 8);
    if (record.compare(nameHash) < 0) low = middle + 1;
    else high = middle;
  }
  const found: number[] = [];
  for (let at = low; at < rows; at += BLOCK) {
    const count = Math.min(BLOCK, rows - at);
    const block = await read(file, HEADER + at * RECORD, count * RECORD);
    for (let i = 0; i < count * RECORD; i += RECORD) {
      if (nameHash.compare(block, i, i + 8) !== 0) return found;
      if (!cells || cells.has(block.readUInt32BE(i + 8))) found.push(block.readUInt8(i + 12));
    }
  }
  return found;
}

/** cities.json (tools/places/cities.mjs): per country, [folded names joined by «|», cell, population in thousands]. */
type Cities = { countries: Record<string, readonly (readonly [string, number, number])[]> };

let gazetteer: Promise<Gazetteer> | undefined;

/** Read at the first look-up, once for the process. */
async function readCities(): Promise<Gazetteer> {
  const file = await readFile(new URL("./cities.json", import.meta.url), "utf8");
  const byName = new Map<string, City[]>();
  for (const [country, cities] of Object.entries((JSON.parse(file) as Cities).countries))
    for (const [names, cell, population] of cities) {
      const city = { country, cell, population };
      for (const name of names.split("|")) {
        const same = byName.get(name);
        if (same) same.push(city);
        else byName.set(name, [city]);
      }
    }
  return (name) => byName.get(name) ?? [];
}

/** `dir`: where `tools/places download` puts the files (`WS_PLACES_DIR`); it may be empty or half full. */
export function placesReader(dir: string): PlacesPort & { close(): Promise<void> } {
  let base: Base | undefined;
  const close = async (old: Base | undefined) => {
    for (const file of old?.files.values() ?? []) await file.then((f) => f.close()).catch(() => undefined);
  };
  async function current(): Promise<Base> {
    const indexFile = path.join(dir, "index.json");
    const { mtimeMs, size } = await stat(indexFile);
    const stamp = `${mtimeMs}:${size}`;
    if (base?.stamp !== stamp) {
      const index = JSON.parse(await readFile(indexFile, "utf8")) as Index;
      // Look-ups started together all get here: the first one replaces the base, the others take its.
      if (base?.stamp !== stamp) {
        const old = base;
        base = { stamp, index, files: new Map() };
        void close(old);
      }
    }
    return base!;
  }
  async function answer(
    used: Base,
    name: string,
    countries: readonly string[],
    cells: ReadonlySet<number> | undefined,
  ): Promise<string[] | null> {
    const { index, files } = used;
    const nameHash = hash("sha256", shopKey(name), "buffer").subarray(0, 8);
    const found: string[] = [];
    for (const country of countries) {
      const entry = /^[A-Z]{2}$/u.test(country) ? index.countries[country] : undefined;
      if (!entry) continue; // no place of this country in the base
      let file = files.get(country);
      if (!file) {
        // A replaced base opens nothing more: nobody would close it.
        if (used !== base) throw new Error("replaced");
        file = openCountry(path.join(dir, `${country}.places`), index, country);
        files.set(country, file);
        // A file that is not there yet is tried again next time.
        file.catch(() => files.delete(country));
      }
      for (const code of await search(await file, entry.rows, nameHash, cells)) {
        const key = index.categories[code];
        if (key === undefined) return null;
        found.push(key);
      }
    }
    return found;
  }
  return {
    // A read that failed is not kept: the next look-up reads again.
    cities: () =>
      (gazetteer ??= readCities().catch((error: unknown) => {
        gazetteer = undefined;
        throw error;
      })),
    async find(name, countries, cells) {
      // Twice: a new release closes the files of the old base under the look-ups that still read them.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await answer(await current(), name, countries, cells);
        } catch {
          // tried again, then «not known»
        }
      }
      return null;
    },
    close: async () => {
      await close(base);
      base = undefined;
    },
  };
}
