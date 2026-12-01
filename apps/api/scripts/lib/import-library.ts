import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExpectedSample, LibrarySource } from "../../src/modules/import-recipes/index.ts";

/**
 * The library folder (IMP-10@PoC FR 2): `templates/<name>.json` — one template file each — and, for the regression
 * (FR 9) and the developer's check (FR 8), `samples/<key>.csv` (or `.xlsx`) with `samples/<key>.expected.json`.
 * Samples are synthetic or de-identified files only.
 */
export const LIBRARY_ROOT = new URL("../../import-library/", import.meta.url).pathname;

export function readTemplateSources(root = LIBRARY_ROOT): LibrarySource[] {
  const dir = join(root, "templates");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => ({ file: `templates/${name}`, text: readFileSync(join(dir, name), "utf8") }));
}

/** The sample's path for a key, or null. */
export function sampleFor(
  key: string,
  root = LIBRARY_ROOT,
): { path: string; expected: ExpectedSample | null } | null {
  const dir = join(root, "samples");
  const name = ["csv", "xlsx"].map((ext) => `${key}.${ext}`).find((n) => existsSync(join(dir, n)));
  if (!name) return null;
  const expectedPath = join(dir, `${key}.expected.json`);
  return {
    path: join(dir, name),
    expected: existsSync(expectedPath)
      ? (JSON.parse(readFileSync(expectedPath, "utf8")) as ExpectedSample)
      : null,
  };
}
