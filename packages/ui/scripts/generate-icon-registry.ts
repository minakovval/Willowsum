/**
 * Writes src/icons/registry.generated.ts from the SVG files of src/icons/svg/ (release ds, row B4), and
 * src/icons/registry-v1.generated.ts from src/icons/svg-v1/ (design v1 frozen, release ds, row C2a prep).
 * Run: `node scripts/generate-icon-registry.ts`.
 * It also writes src/icons/registry-category-v1.generated.ts from src/icons/svg-category-v1/ (the category glyphs,
 * release ds, row C2b part 1), and src/icons/registry-category.generated.ts from src/icons/svg-category/ (the design v2
 * category glyphs, row C2b part 2).
 * Take a role from the board DS11 «Основи» (release ds, row C2a):
 * `node scripts/generate-icon-registry.ts --from-board ../../design/canvas-proposals/2026-12-18/DS11.dc.html home budget`.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildCategoryModule,
  buildRegistryModule,
  nodeFromBoard,
  ROLE_RE,
  svgFromNode,
} from "../src/icons/registry.ts";

const dir = fileURLToPath(new URL("../src/icons/svg/", import.meta.url));
const target = fileURLToPath(new URL("../src/icons/registry.generated.ts", import.meta.url));

const args = process.argv.slice(2);
if (args[0] === "--from-board") {
  const html = readFileSync(args[1] ?? "", "utf8");
  for (const role of args.slice(2)) {
    if (!ROLE_RE.test(role)) throw new Error(`--from-board: bad role «${role}»`);
    writeFileSync(`${dir}${role}.svg`, svgFromNode(nodeFromBoard(html, role)));
    console.log(`svg/${role}.svg ← board ${role}`);
  }
} else {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".svg"))
    .map((f) => ({ role: f.slice(0, -4), text: readFileSync(`${dir}${f}`, "utf8") }));
  writeFileSync(target, buildRegistryModule(files));
  console.log(`registry.generated.ts written (${files.length} roles)`);
  // Design v1 frozen (release ds, row C2a prep): svg-v1/ → registry-v1.generated.ts, never seeded by the flags above.
  const v1Dir = fileURLToPath(new URL("../src/icons/svg-v1/", import.meta.url));
  const v1 = readdirSync(v1Dir)
    .filter((f) => f.endsWith(".svg"))
    .map((f) => ({ role: f.slice(0, -4), text: readFileSync(`${v1Dir}${f}`, "utf8") }));
  const v1Target = fileURLToPath(new URL("../src/icons/registry-v1.generated.ts", import.meta.url));
  writeFileSync(v1Target, buildRegistryModule(v1, "v1"));
  console.log(`registry-v1.generated.ts written (${v1.length} roles)`);
  const catDir = fileURLToPath(new URL("../src/icons/svg-category-v1/", import.meta.url));
  const cat = readdirSync(catDir)
    .filter((f) => f.endsWith(".svg"))
    .map((f) => ({ role: f.slice(0, -4), text: readFileSync(`${catDir}${f}`, "utf8") }));
  const catTarget = fileURLToPath(new URL("../src/icons/registry-category-v1.generated.ts", import.meta.url));
  writeFileSync(catTarget, buildCategoryModule(cat));
  console.log(`registry-category-v1.generated.ts written (${cat.length} names)`);
  const cat2Dir = fileURLToPath(new URL("../src/icons/svg-category/", import.meta.url));
  const cat2 = readdirSync(cat2Dir)
    .filter((f) => f.endsWith(".svg"))
    .map((f) => ({ role: f.slice(0, -4), text: readFileSync(`${cat2Dir}${f}`, "utf8") }));
  const cat2Target = fileURLToPath(new URL("../src/icons/registry-category.generated.ts", import.meta.url));
  writeFileSync(cat2Target, buildCategoryModule(cat2, "v2"));
  console.log(`registry-category.generated.ts written (${cat2.length} names)`);
}
