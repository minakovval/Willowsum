import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "./run.ts";

const file = () => new TextEncoder().encode("Дата;Сума\n01.03.2026;10.00\n");

describe("IMP-08@PoC FR 4 (security): a waiting read of the original holds no copy of the file", () => {
  it("IMP-08@PoC FR 4: the bytes of a queued page read are loaded only once its turn is there", async () => {
    const reader = isolatedStatementParser({ concurrent: 1 });
    const loaded: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const first = reader.readOriginal(
      async () => {
        loaded.push("first");
        await held;
        return file();
      },
      {},
      1,
    );
    const second = reader.readOriginal(
      async () => {
        loaded.push("second");
        return file();
      },
      {},
      1,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(loaded).toEqual(["first"]);
    release();
    await Promise.all([first, second]);
    expect(loaded).toEqual(["first", "second"]);
  });
});
