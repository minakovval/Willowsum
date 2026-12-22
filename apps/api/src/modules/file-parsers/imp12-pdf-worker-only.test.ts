// IMP-12@import FR 2: the PDF library lives in one file, and only the PDF worker calls it — never the API process.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as publicInterface from "./index.ts";

const SRC = fileURLToPath(new URL("../../", import.meta.url));
const ADAPTERS = "modules/file-parsers/adapters/";

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") && !e.name.endsWith(".d.ts")
        ? [join(dir, e.name)]
        : [],
  );
const naming = (pattern: RegExp): string[] =>
  sources(SRC)
    .filter((file) => pattern.test(readFileSync(file, "utf8")))
    .map((file) => relative(SRC, file).split("\\").join("/"));

describe("IMP-12@import FR 2: a PDF is read only in the isolated worker", () => {
  it("IMP-12@import FR 2: one file imports pdf.js, and only the PDF worker imports that file", () => {
    expect(naming(/["']pdfjs-dist/)).toEqual([`${ADAPTERS}pdf/read-pdf.ts`]);
    expect(naming(/(?:from\s*|import\s*\(\s*)["'][^"']*read-pdf\.ts["']/)).toEqual([
      `${ADAPTERS}isolation/pdf-worker.ts`,
    ]);
    expect(Object.keys(publicInterface)).not.toContain("readPdf");
  });

  it("IMP-12@import FR 2: the installed pdf.js builds no code from text, and the script sandbox is not loaded", () => {
    const build = join(
      dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")),
      "legacy/build",
    );
    for (const file of ["pdf.mjs", "pdf.worker.mjs"]) {
      // The one constant in the bundle's polyfills: the way to the global object of an old engine.
      const code = readFileSync(join(build, file), "utf8").replaceAll("Function('return this')()", "");
      expect(code, file).not.toMatch(/\beval\s*\(|\bnew Function\b|[^.\w]Function\s*\(["'`]/);
    }
    expect(naming(/pdf\.sandbox/)).toEqual([]);
  });
});
