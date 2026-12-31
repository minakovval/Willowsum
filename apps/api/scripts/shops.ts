/**
 * The update of the built-in directory of known shops (BUD-14@main-flows): rebuilds
 * `src/modules/categorization/domain/known-shops.json` from name-suggestion-index and prints the counts and the
 * Ukrainian and Spanish names left out as ambiguous, so a person looks at them before the commit. Nothing here or in
 * the API uses the network: a person gets the source file and passes it in.
 *
 * Usage: node scripts/shops.ts --from <nsi.min.json> [--as-of YYYY-MM-DD]
 * The file is `dist/json/nsi.min.json` of the package from `npm pack name-suggestion-index@<NSI_VERSION>`. A file whose
 * SHA-256 is not `NSI_SHA256` is refused; it is read as data only.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { buildKnownShops, formatKnownShops, isPinnedSource, NSI_VERSION } from "./lib/known-shops.ts";

const FILE = new URL("../src/modules/categorization/domain/known-shops.json", import.meta.url);
const USAGE = [
  "Usage: node scripts/shops.ts --from <nsi.min.json> [--as-of YYYY-MM-DD]",
  `Get the file: npm pack name-suggestion-index@${NSI_VERSION}, then dist/json/nsi.min.json inside the package.`,
].join("\n");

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

const from = args.get("--from");
if (from === undefined) {
  console.error(USAGE);
  process.exit(2);
}
const bytes = readFileSync(from);
if (!isPinnedSource(bytes)) {
  console.error(`name-suggestion-index: ${from} does not match the pinned SHA-256\n${USAGE}`);
  process.exit(1);
}
const text = new TextDecoder().decode(bytes);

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
