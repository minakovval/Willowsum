/**
 * Writes src/styles/tokens.css from the TypeScript tokens. Run: `node scripts/generate-tokens-css.ts`.
 * `--check` changes nothing and exits 1 when the committed file differs.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildTokensCss } from "../src/tokens/css.ts";

const target = fileURLToPath(new URL("../src/styles/tokens.css", import.meta.url));
if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== buildTokensCss()) {
    console.error(`tokens.css is stale (${target})`);
    process.exit(1);
  }
} else {
  writeFileSync(target, buildTokensCss());
  console.log(`tokens.css written (${target})`);
}
