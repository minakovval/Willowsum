import { describe, expect, it } from "vitest";
import { FILE_LIMITS } from "../domain/index.ts";
import { storeFile, type FilesDeps } from "./files.ts";
import { UploadMemoryBusyError, uploadBudget, uploadMemory } from "./upload-budget.ts";

const MiB = 1024 * 1024;

/** Ports that store in memory; `inspect` and `put` may fail. */
function deps(
  options: { inspect?: () => Promise<never>; put?: () => Promise<never>; hold?: Promise<void> } = {},
) {
  const tx = {
    usedBytes: async () => 0,
    lockSpaceLimits: async () => undefined,
    insert: async () => undefined,
  };
  return {
    store: { inSpace: async (_h: string, work: (t: typeof tx) => Promise<unknown>) => work(tx) },
    objects: { put: options.put ?? (async () => undefined), delete: async () => undefined },
    crypto: {
      sealBytes: async (_h: string, _p: string, b: Uint8Array) => {
        await options.hold;
        return b;
      },
    },
    inspector: {
      inspect: options.inspect ?? (async () => ({ format: "csv", contentType: "text/csv" })),
    },
    scanner: { scan: async () => "clean" as const },
    audit: { stored: async () => undefined },
    linkKey: Buffer.alloc(32),
    newId: () => "f1",
    now: () => new Date(0),
  } as unknown as FilesDeps;
}

const body = (mib: number, failAt?: number) => ({
  async *[Symbol.asyncIterator]() {
    for (let i = 0; i < mib; i++) {
      if (i === failAt) throw new Error("aborted");
      yield Buffer.alloc(MiB, 0x41);
    }
  },
  destroy() {},
});

const request = (budget: ReturnType<typeof uploadBudget>, mib: number, failAt?: number) =>
  ({
    householdId: "h",
    actorId: "u",
    fileName: "a.csv",
    kind: "statement",
    budget,
    body: body(mib, failAt),
  }) as never;

const limits = { ...FILE_LIMITS, requestBytes: 600 * MiB };

describe("the shared upload memory is given back by every path of a store (IMP-19 follow-up #1627)", () => {
  it("IMP-19 follow-up: success gives the memory back", async () => {
    const memory = uploadMemory(300 * MiB);
    const budget = uploadBudget(2 * MiB, limits, memory);
    await storeFile(deps(), request(budget, 2));
    expect(memory.reserved).toBe(0);
  });

  it("IMP-19 follow-up: a file the inspection rejects gives the memory back", async () => {
    const memory = uploadMemory(300 * MiB);
    const budget = uploadBudget(2 * MiB, limits, memory);
    const failing = deps({ inspect: async () => Promise.reject(new Error("macro")) });
    await expect(storeFile(failing, request(budget, 2))).rejects.toThrow("macro");
    expect(memory.reserved).toBe(0);
  });

  it("IMP-19 follow-up: a failing object store gives the memory back", async () => {
    const memory = uploadMemory(300 * MiB);
    const budget = uploadBudget(2 * MiB, limits, memory);
    const failing = deps({ put: async () => Promise.reject(new Error("s3 down")) });
    await expect(storeFile(failing, request(budget, 2))).rejects.toThrow("s3 down");
    expect(memory.reserved).toBe(0);
  });

  it("IMP-19 follow-up: a client abort during the read gives the memory back", async () => {
    const memory = uploadMemory(300 * MiB);
    const budget = uploadBudget(5 * MiB, limits, memory);
    await expect(storeFile(deps(), request(budget, 5, 2))).rejects.toThrow("aborted");
    expect(memory.reserved).toBe(0);
  });

  it("IMP-19 follow-up: a refused store (memory in use) reserves nothing and does not release another upload's memory", async () => {
    const memory = uploadMemory(150 * MiB);
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    const first = storeFile(deps({ hold }), request(uploadBudget(100 * MiB, limits, memory), 1));
    await new Promise((r) => setTimeout(r, 20));
    expect(memory.reserved).toBeGreaterThan(0);
    const held = memory.reserved;
    await expect(
      storeFile(deps(), request(uploadBudget(undefined, limits, memory), 1)),
    ).rejects.toBeInstanceOf(UploadMemoryBusyError);
    expect(memory.reserved).toBe(held);
    release();
    await first;
    expect(memory.reserved).toBe(0);
  });

  it("IMP-19 follow-up: concurrent stores, some refused, leave nothing reserved", async () => {
    const memory = uploadMemory(250 * MiB);
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        storeFile(deps(), request(uploadBudget(undefined, limits, memory), 3)),
      ),
    );
    for (const r of results)
      if (r.status === "rejected") expect(r.reason).toBeInstanceOf(UploadMemoryBusyError);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    expect(memory.reserved).toBe(0);
  });
});
