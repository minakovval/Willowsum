#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RegisterError, loadRegister, renderRegisterMarkdown } from "./batch-register-lib.mjs";

/**
 * B1: node tools/screenshots/batch-register.mjs --batch <YYYY-MM-DD> [--manifest <manifest.json>] [--out <folder>]
 *     [--root <repo>] [--strict]
 * Prints the register of the batch and writes register.md and register.json to --out (default `batch-register-out/`,
 * not committed). Exit 0: register built; 1: `--strict` and a board rule is not yet carried into the requirements or
 * an item is open; 2: bad input (the message names the file and the problem).
 */
const root0 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const flag = (name) => process.argv.includes(name);
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const root = path.resolve(arg("--root") ?? root0);
const manifestArg = arg("--manifest");
const out = path.resolve(arg("--out") ?? path.join(root, "batch-register-out"));

try {
  const reg = loadRegister({ root, batch: arg("--batch"), manifestPath: manifestArg ? path.resolve(manifestArg) : undefined });
  const md = renderRegisterMarkdown(reg);
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "register.md"), md);
  writeFileSync(path.join(out, "register.json"), JSON.stringify(reg, null, 2) + "\n");
  process.stdout.write(md);
  process.stderr.write(`written: ${path.join(out, "register.md")}, ${path.join(out, "register.json")}\n`);
  if (flag("--strict") && (reg.counts.rulesNotUpdated > 0 || reg.counts.openItems > 0)) {
    process.stderr.write(`strict: ${reg.counts.rulesNotUpdated} rule(s) not in the requirements, ${reg.counts.openItems} open item(s)\n`);
    process.exit(1);
  }
} catch (e) {
  if (!(e instanceof RegisterError)) throw e;
  process.stderr.write(`batch-register: ${e.message}\n`);
  process.exit(2);
}
