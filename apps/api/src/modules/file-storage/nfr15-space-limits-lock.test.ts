import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { storeFile, type FilesDeps, type FilesTx, type StoredFile } from "./application/files.ts";
import { linkKey } from "./application/signed-link.ts";
import { uploadBudget } from "./application/upload-budget.ts";
import { SPACE_LIMITS_LOCK, testVirusScanner } from "./adapters/index.ts";

/**
 * NFR-15@poc FR 14: the check of a limit that applies runs under a lock of the space, so parallel requests cannot
 * overshoot it. The only limit that applies in this release is the technical one of NFR-15 FR 31; it takes the lock
 * plan limits take later. Here the order of the steps, with a fake store that serialises the way the lock does.
 */
const HOUSEHOLD = "3b9d7f0e-2c4a-4e8b-9a1d-6f5e4c3b2a01";
const CSV = Buffer.from("date,amount\n2026-10-01,10.00\n");

function fake(spaceBytes: number) {
  const steps: string[] = [];
  const stored: StoredFile[] = [];
  let tail: Promise<void> = Promise.resolve();
  const deps: FilesDeps = {
    spaceBytes,
    store: {
      // One transaction at a time per space once it holds the lock: the next waits until the previous ends.
      inSpace: async (_h, work) => {
        let release!: () => void;
        const mine = new Promise<void>((r) => (release = r));
        let locked = false;
        const tx: FilesTx = {
          lockSpaceLimits: async () => {
            const before = tail;
            tail = mine;
            await before;
            locked = true;
            steps.push("lock");
          },
          usedBytes: async () => {
            steps.push(locked ? "used-locked" : "used-unlocked");
            return stored.reduce((n, f) => n + f.sizeBytes, 0);
          },
          insert: async (f) => {
            steps.push(locked ? "insert-locked" : "insert-unlocked");
            await new Promise((r) => setTimeout(r, 5));
            stored.push(f);
          },
          find: async () => null,
          findByContent: async () => null,
          remove: async () => false,
        };
        try {
          return await work(tx);
        } finally {
          release();
        }
      },
    },
    objects: { put: async () => undefined, get: async () => null, delete: async () => undefined },
    crypto: {
      sealBytes: async (_h, _p, b) => Buffer.from(b),
      openBytes: async (_h, _p, b) => Buffer.from(b),
    },
    inspector: {
      inspect: async () => ({ format: "csv", contentType: "text/csv" }),
      expand: async () => null,
    },
    audit: { stored: async () => undefined, removed: async () => undefined },
    linkKey: linkKey(Buffer.alloc(32, 7)),
    scanner: testVirusScanner(),
    newId: (() => {
      let n = 0;
      return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
    })(),
    now: () => new Date("2026-11-20T10:00:00Z"),
  };
  return { deps, steps, stored };
}

const attempt = (deps: FilesDeps) =>
  storeFile(deps, {
    householdId: HOUSEHOLD,
    actorId: "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c22",
    kind: "statement",
    fileName: "a.csv",
    budget: uploadBudget(),
    body: Readable.from([CSV]),
  }).then(
    () => "stored",
    (e: { code?: string }) => e.code ?? "error",
  );

describe("NFR-15@poc FR 14: limits are checked under the space's lock", () => {
  it("NFR-15@poc FR 14: the lock comes first — the usage is read, compared with the limit and the file written only while it is held", async () => {
    const { deps, steps } = fake(1_000_000);
    expect(await attempt(deps)).toBe("stored");
    const last = steps.slice(steps.indexOf("lock"));
    expect(last).toEqual(["lock", "used-locked", "insert-locked"]);
    // Before the lock only the early, advisory check of a declared length may read the usage.
    expect(steps.filter((s) => s.endsWith("-unlocked"))).toEqual([]);
  });

  it("NFR-15@poc FR 14: of parallel requests that fit the limit only one at a time, one is stored and the others are refused", async () => {
    const { deps, stored } = fake(CSV.length + 10);
    const results = await Promise.all([attempt(deps), attempt(deps), attempt(deps), attempt(deps)]);
    expect(results.filter((r) => r === "stored")).toHaveLength(1);
    expect(results.filter((r) => r === "SPACE_STORAGE_LIMIT")).toHaveLength(3);
    expect(stored).toHaveLength(1);
  });

  it("NFR-15@poc FR 14: the lock is one per space — the key is the shared prefix plus the space, so the plan limits to come take the same one", () => {
    expect(SPACE_LIMITS_LOCK).toBe("space-limits:");
  });
});
