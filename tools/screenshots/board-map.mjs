#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildBoardMap, loadInputs, renderMarkdown } from "./board-map-lib.mjs";

/**
 * T1: node tools/screenshots/board-map.mjs [--manifest <manifest.json>] [--out <folder>] [--root <repo>]
 * Prints the markdown table and writes board-map.md and board-map.json to --out (default `board-map-out/`, not
 * committed). Reads manifest.json of S1, never writes it. Without a manifest every screen counts as «без знімка».
 */
const root0 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const root = path.resolve(arg("--root") ?? root0);
const manifestPath = path.resolve(arg("--manifest") ?? path.join(root, "screenshots-out/manifest.json"));
const out = path.resolve(arg("--out") ?? path.join(root, "board-map-out"));

const map = buildBoardMap(loadInputs({ root, manifestPath }));
const md = renderMarkdown(map);
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, "board-map.md"), md);
writeFileSync(path.join(out, "board-map.json"), JSON.stringify(map, null, 2) + "\n");
process.stdout.write(md);
process.stderr.write(`written: ${path.join(out, "board-map.md")}, ${path.join(out, "board-map.json")}\n`);
