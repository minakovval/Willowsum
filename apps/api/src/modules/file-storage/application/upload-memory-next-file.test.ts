import { describe, expect, it } from "vitest";
import { FILE_LIMITS } from "../domain/index.ts";
import { uploadBudget, uploadMemory } from "./upload-budget.ts";

const MiB = 1024 * 1024;

const stream = (mib: number) => ({
  async *[Symbol.asyncIterator]() {
    for (let i = 0; i < mib; i++) yield Buffer.alloc(MiB, 0x41);
  },
  destroy() {},
});

describe("shared upload memory, next file of a request (IMP-19 follow-up #1627, security review)", () => {
  it("IMP-19 follow-up: the next file reserves only the declared bytes left, the previous file's reservation given back first", async () => {
    const memory = uploadMemory(100 * MiB);
    const budget = uploadBudget(50 * MiB, { ...FILE_LIMITS, requestBytes: 600 * MiB }, memory);
    await budget.read(stream(40));
    expect(memory.reserved).toBe(50 * MiB);
    await budget.read(stream(5));
    expect(memory.reserved).toBe(10 * MiB);
    budget.done();
    expect(memory.reserved).toBe(0);
  });
});
