import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOTS = [join(__dirname), join(__dirname, "../../../packages/ui/src")];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("React StrictMode safety of «alive» refs", () => {
  it("every `useRef(true)` «alive/mounted» flag is set to true again in an effect (StrictMode runs cleanup, then mounts again)", () => {
    const broken: string[] = [];
    for (const file of ROOTS.flatMap(sources)) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/const (\w+) = useRef\(true\)/g)) {
        const name = m[1]!;
        if (name === "first") continue; // a first-render marker, not a mounted flag
        if (!new RegExp(`\\b${name}\\.current = true`).test(text)) broken.push(`${file}: ${name}`);
      }
    }
    expect(broken).toEqual([]);
  });
});
