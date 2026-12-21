/**
 * Writes the world statement corpus (apps/api/import-corpus): one invented file per profile of how a country's banks
 * print a statement, and `<file>.expected.json` with its true operations. Deterministic: run it again and git shows no
 * change. `node apps/api/scripts/generate-import-corpus.ts [--check]` — `--check` fails when a file differs.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeText } from "./lib/corpus/encode.ts";
import { prettyJson } from "./lib/corpus/json.ts";
import { PROFILES } from "./lib/corpus/profiles.ts";
import { EXTENSION, expectedOf, render, statementOf } from "./lib/corpus/render.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "import-corpus", "files");
const check = process.argv.includes("--check");
const keys = new Set<string>();
const written = new Set<string>();
let differs = 0;

function put(name: string, bytes: Uint8Array): void {
  const path = join(root, name);
  written.add(name);
  if (check) {
    if (!existsSync(path) || !Buffer.from(readFileSync(path)).equals(Buffer.from(bytes))) {
      console.error(`differs: ${name}`);
      differs++;
    }
    return;
  }
  writeFileSync(path, bytes);
}

if (!check) mkdirSync(root, { recursive: true });
for (const profile of PROFILES) {
  if (keys.has(profile.key)) throw new Error(`duplicate key ${profile.key}`);
  keys.add(profile.key);
  const statement = statementOf(profile);
  const name = `${profile.key}.${EXTENSION[profile.layout.kind]}`;
  put(name, encodeText(render(statement), profile.encoding));
  put(
    `${name}.expected.json`,
    new TextEncoder().encode(prettyJson({ file: name, ...expectedOf(statement) })),
  );
}
const stale = existsSync(root) ? readdirSync(root).filter((f) => !written.has(f)) : [];
if (check) {
  for (const f of stale) console.error(`stale: ${f}`);
  if (differs + stale.length > 0) process.exit(1);
  console.log(`corpus up to date: ${PROFILES.length} files`);
} else {
  for (const f of stale) rmSync(join(root, f));
  console.log(`wrote ${PROFILES.length} files to ${root}`);
}
