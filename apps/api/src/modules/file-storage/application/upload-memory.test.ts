import { describe, expect, it } from "vitest";
import { FILE_LIMITS } from "../domain/index.ts";
import { UploadMemoryBusyError, uploadBudget, uploadMemory } from "./upload-budget.ts";

const MiB = 1024 * 1024;
const CHUNK = Buffer.alloc(MiB, 0x41);
const SMALL = { ...FILE_LIMITS, fileBytes: 100 * MiB, requestBytes: 600 * MiB };

/** A stream of `mib` MiB that may fail after `failAfter` chunks. */
function stream(mib: number, failAfter?: number) {
  return {
    async *[Symbol.asyncIterator]() {
      for (let i = 0; i < mib; i++) {
        if (failAfter !== undefined && i === failAfter) throw new Error("aborted");
        yield CHUNK;
      }
    },
    destroy() {},
  };
}

/** A stream that stays open until `open()` is called: a file being held. */
function gated(mib: number) {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  return {
    open,
    body: {
      async *[Symbol.asyncIterator]() {
        await gate;
        for (let i = 0; i < mib; i++) yield CHUNK;
      },
      destroy() {},
    },
  };
}

describe("shared upload memory (IMP-19 follow-up #1627, owner decision 2026-12-18)", () => {
  it("IMP-19 follow-up: a file that does not fit in the memory left is refused with UploadMemoryBusyError, nothing reserved", async () => {
    const memory = uploadMemory(150 * MiB);
    const a = uploadBudget(undefined, SMALL, memory);
    const b = uploadBudget(undefined, SMALL, memory);
    const first = gated(1);
    const reading = a.read(first.body);
    await new Promise((r) => setImmediate(r));
    expect(memory.reserved).toBe(100 * MiB);
    await expect(b.read(stream(1))).rejects.toBeInstanceOf(UploadMemoryBusyError);
    expect(memory.reserved).toBe(100 * MiB);
    first.open();
    await reading;
  });

  it("IMP-19 follow-up: a successful read keeps its reservation until done(), then gives it back", async () => {
    const memory = uploadMemory(200 * MiB);
    const budget = uploadBudget(3 * MiB, SMALL, memory);
    await budget.read(stream(3));
    expect(memory.reserved).toBe(3 * MiB);
    budget.done();
    expect(memory.reserved).toBe(0);
    budget.done();
    expect(memory.reserved).toBe(0);
  });

  it("IMP-19 follow-up: the next file of a request gives back the previous file's reservation", async () => {
    const memory = uploadMemory(200 * MiB);
    const budget = uploadBudget(undefined, SMALL, memory);
    await budget.read(stream(2));
    expect(memory.reserved).toBe(100 * MiB);
    await budget.read(stream(2));
    expect(memory.reserved).toBe(100 * MiB);
    budget.done();
    expect(memory.reserved).toBe(0);
  });

  it("IMP-19 follow-up: an aborted stream gives the reservation back", async () => {
    const memory = uploadMemory(200 * MiB);
    const budget = uploadBudget(undefined, SMALL, memory);
    await expect(budget.read(stream(5, 2))).rejects.toThrow("aborted");
    expect(memory.reserved).toBe(0);
  });

  it("IMP-19 follow-up: a file over its ceiling gives the reservation back", async () => {
    const memory = uploadMemory(200 * MiB);
    const budget = uploadBudget(undefined, { ...SMALL, fileBytes: 100 * MiB }, memory);
    await expect(budget.read(stream(101))).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });
    expect(memory.reserved).toBe(0);
  });

  it("IMP-19 follow-up: a request over its ceiling gives the reservation back", async () => {
    const memory = uploadMemory(200 * MiB);
    const budget = uploadBudget(undefined, { ...SMALL, requestBytes: 4 * MiB }, memory);
    await expect(budget.read(stream(10))).rejects.toMatchObject({ code: "REQUEST_TOO_LARGE" });
    expect(memory.reserved).toBe(0);
  });

  it("IMP-19 follow-up: a declared request over its ceiling reserves nothing", async () => {
    const memory = uploadMemory(200 * MiB);
    const budget = uploadBudget(700 * MiB, SMALL, memory);
    await expect(budget.read(stream(1))).rejects.toMatchObject({ code: "REQUEST_TOO_LARGE" });
    expect(memory.reserved).toBe(0);
  });

  it("IMP-19 follow-up: a body longer than its declared length grows the reservation or is refused", async () => {
    const memory = uploadMemory(100 * MiB);
    const budget = uploadBudget(1 * MiB, SMALL, memory);
    // declared 1 MiB, sends 5: the reservation grows with the bytes held (the memory has room)
    await budget.read(stream(5));
    expect(memory.reserved).toBe(5 * MiB);
    budget.done();
    const tight = uploadMemory(100 * MiB);
    const hog = uploadBudget(undefined, SMALL, tight);
    const g = gated(1);
    const holding = hog.read(g.body);
    await new Promise((r) => setImmediate(r));
    expect(tight.reserved).toBe(100 * MiB);
    g.open();
    await holding;
    hog.done();
    const liar = uploadBudget(1 * MiB, SMALL, tight);
    const other = uploadBudget(undefined, { ...SMALL, fileBytes: 100 * MiB }, tight);
    const og = gated(1);
    const otherReading = other.read(og.body); // reserves 100 MiB: the whole memory
    await new Promise((r) => setImmediate(r));
    await expect(liar.read(stream(5))).rejects.toBeInstanceOf(UploadMemoryBusyError);
    og.open();
    await otherReading;
    other.done();
    expect(tight.reserved).toBe(0);
  });

  it("IMP-19 follow-up: concurrent uploads never hold more than the limit, and all is given back", async () => {
    const memory = uploadMemory(300 * MiB);
    let peak = 0;
    const one = async () => {
      const budget = uploadBudget(20 * MiB, SMALL, memory);
      try {
        await budget.read(stream(20));
        peak = Math.max(peak, memory.reserved);
        await new Promise((r) => setTimeout(r, 5));
        return "ok";
      } catch (error) {
        if (error instanceof UploadMemoryBusyError) return "busy";
        throw error;
      } finally {
        budget.done();
      }
    };
    const results = await Promise.all(Array.from({ length: 30 }, one));
    expect(results.filter((r) => r === "ok").length).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(300 * MiB);
    expect(memory.reserved).toBe(0);
  });

  it("IMP-19 follow-up: concurrent whole-file uploads past the limit: the ones that fit are held, the rest are refused, all is given back", async () => {
    const memory = uploadMemory(250 * MiB); // two files of 100 MiB fit
    const gates = Array.from({ length: 4 }, () => gated(1));
    const budgets = gates.map(() => uploadBudget(undefined, SMALL, memory));
    const reads = budgets.map((b, i) =>
      b.read(gates[i]!.body).then(
        () => "ok",
        (e: unknown) => (e instanceof UploadMemoryBusyError ? "busy" : "failed"),
      ),
    );
    await new Promise((r) => setImmediate(r));
    expect(memory.reserved).toBe(200 * MiB);
    for (const g of gates) g.open();
    const results = await Promise.all(reads);
    expect(results.filter((r) => r === "ok")).toHaveLength(2);
    expect(results.filter((r) => r === "busy")).toHaveLength(2);
    for (const b of budgets) b.done();
    expect(memory.reserved).toBe(0);
  });

  it("IMP-19 follow-up: the limit must hold at least one file", () => {
    expect(() => uploadMemory(50 * MiB)).toThrow();
  });
});
