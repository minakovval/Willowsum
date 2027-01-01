import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const styles = ["apps/web/src", "packages/ui/src"].flatMap((dir) =>
  readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".css"))
    .map((file) => join(root, dir, file)),
);

describe("DS-08@ds: nothing in the product is written in capitals", () => {
  it("DS-08@ds AC4: no stylesheet of the product sets capitals by `text-transform` or by small capitals", () => {
    expect(styles.length).toBeGreaterThan(10);
    const found = styles.filter((file) =>
      /text-transform:\s*uppercase|font-variant(-caps)?:[^;]*small-caps/.test(readFileSync(file, "utf8")),
    );
    expect(found.map((file) => relative(root, file))).toEqual([]);
  });
});
