import { describe, expect, it } from "vitest";
import { runIsolated } from "./isolated.ts";

const BUFFERS = new URL("../../../test/fixtures/file-storage/buffer-worker.ts", import.meta.url);
const LIMITS = { memoryMb: 64, timeoutMs: 30_000 };

describe("IMP-12@import FR 2: the memory limit covers buffers outside the heap", () => {
  it("IMP-12@import FR 2: 200 MiB of buffers pass a heap limit but not a total one", async () => {
    expect(await runIsolated(BUFFERS, {}, [], LIMITS)).toEqual({ ok: true, value: 20 });
    expect(await runIsolated(BUFFERS, {}, [], { ...LIMITS, totalMemoryMb: 96 })).toEqual({
      ok: false,
      failure: "memory",
    });
  });
});
