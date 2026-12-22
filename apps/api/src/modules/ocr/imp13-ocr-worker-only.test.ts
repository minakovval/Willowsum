// IMP-13@import FR 1: the engine lives in one file, and only the OCR worker calls it — never the API process.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../", import.meta.url));
const ADAPTERS = "modules/ocr/adapters/";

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

describe("IMP-13@import FR 1: recognition runs only in the isolated worker, with no outside service", () => {
  it("IMP-13@import FR 1: one file loads the engine, and only the OCR worker imports it", () => {
    expect(naming(/["']tesseract\.js-core/)).toEqual([`${ADAPTERS}tesseract/engine.ts`]);
    expect(naming(/from ["'][^"']*tesseract\/engine\.ts["']/)).toEqual([
      `${ADAPTERS}isolation/ocr-worker.ts`,
    ]);
    expect(naming(/https?:\/\//).filter((file) => file.startsWith("modules/ocr/"))).toEqual([]);
  });
});
