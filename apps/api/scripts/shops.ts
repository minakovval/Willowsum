/**
 * The update of the built-in directory of known shops (BUD-14@main-flows): rebuilds
 * `src/modules/categorization/domain/known-shops.json` from name-suggestion-index and prints the counts and the
 * Ukrainian and Spanish names left out as ambiguous, so a person looks at them before the commit. The API never
 * downloads: only this script, run by hand.
 *
 * Usage: node scripts/shops.ts [--from <nsi.min.json>] [--as-of YYYY-MM-DD]
 * Without --from it downloads the pinned release (`NSI_URL`) and refuses a file whose SHA-256 is not `NSI_SHA256`; the
 * file is read as data only.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { buildKnownShops, formatKnownShops, isPinnedSource, NSI_URL } from "./lib/known-shops.ts";

const FILE = new URL("../src/modules/categorization/domain/known-shops.json", import.meta.url);
const USAGE = "Usage: node scripts/shops.ts [--from <nsi.min.json>] [--as-of YYYY-MM-DD]";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) {
  const name = process.argv[i]!;
  const value = process.argv[i + 1];
  if ((name !== "--from" && name !== "--as-of") || value === undefined) {
    console.error(USAGE);
    process.exit(2);
  }
  args.set(name, value);
}

let text: string;
const from = args.get("--from");
if (from !== undefined) text = readFileSync(from, "utf8");
else {
  const response = await fetch(NSI_URL);
  if (!response.ok) {
    console.error(`name-suggestion-index: HTTP ${response.status}`);
    process.exit(1);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!isPinnedSource(bytes)) {
    console.error("name-suggestion-index: the downloaded file does not match the pinned SHA-256");
    process.exit(1);
  }
  text = new TextDecoder().decode(bytes);
}

const { file, dropped } = buildKnownShops(
  JSON.parse(text),
  args.get("--as-of") ?? new Date().toISOString().slice(0, 10),
);
for (const [key, names] of Object.entries(file.categories)) console.log(`${key}: ${names.length}`);
console.log(`exact: ${file.exact.length}; none: ${file.none.length}; ambiguous: ${dropped.size}`);
for (const country of ["ua", "es"]) {
  const names = [...dropped].filter(([, where]) => where.has(country)).map(([name]) => name);
  console.log(`ambiguous (${country}): ${names.sort().join("; ")}`);
}
writeFileSync(FILE, formatKnownShops(file));
