import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { shopKey } from "../src/modules/categorization/domain/known-shop-key.ts";

/** BUD-14@main-flows FR 11: a small synthetic base of places written by the writer of `tools/places` itself. */
export const PLACES_CATEGORIES = ["other", "cafes", "groceries"] as const;

type Key = (typeof PLACES_CATEGORIES)[number];

/** Country → name → the category key of each of its places, or the key and the cell it is in. */
export type Places = Record<string, Record<string, readonly (Key | readonly [Key, number])[]>>;

export async function writePlacesBase(
  dir: string,
  places: Places,
  options: { readonly label?: string; readonly cellOfPlace?: (place: number) => number } = {},
): Promise<void> {
  const tool = pathToFileURL(path.resolve(import.meta.dirname, "../../../tools/places/lib/format.mjs")).href;
  const { writePlaces, writeRecord, hashOfKey, sortUnique, RECORD_BYTES } = await import(tool);
  const label = options.label ?? "test";
  const countries: Record<string, object> = {};
  for (const [cc, names] of Object.entries(places)) {
    const all = Object.entries(names).flatMap(([name, places]) =>
      places.map((place, i) => {
        const [key, cell] = typeof place === "string" ? [place, undefined] : place;
        return { name, key, cell, i };
      }),
    );
    const records = Buffer.alloc(all.length * RECORD_BYTES);
    all.forEach(({ name, key, cell, i }, at) =>
      writeRecord(
        records,
        at * RECORD_BYTES,
        hashOfKey(shopKey(name)),
        cell ?? options.cellOfPlace?.(i) ?? i,
        PLACES_CATEGORIES.indexOf(key),
      ),
    );
    const sorted = sortUnique(records);
    countries[cc] = writePlaces(path.join(dir, `${cc}.places`), label, [sorted]);
  }
  writeFileSync(
    path.join(dir, "index.json"),
    JSON.stringify({ label, categories: PLACES_CATEGORIES, countries }),
  );
}
