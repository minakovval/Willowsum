import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { shopKey } from "../src/modules/categorization/domain/known-shop-key.ts";

/** BUD-14@main-flows FR 11: a small synthetic base of places written by the writer of `tools/places` itself. */
export const PLACES_CATEGORIES = ["other", "cafes", "groceries"] as const;

/** Country → name → the category key of each of its places. */
export type Places = Record<string, Record<string, readonly (typeof PLACES_CATEGORIES)[number][]>>;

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
    const all = Object.entries(names).flatMap(([name, keys]) => keys.map((key, i) => ({ name, key, i })));
    const records = Buffer.alloc(all.length * RECORD_BYTES);
    all.forEach(({ name, key, i }, at) =>
      writeRecord(
        records,
        at * RECORD_BYTES,
        hashOfKey(shopKey(name)),
        options.cellOfPlace?.(i) ?? i,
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
