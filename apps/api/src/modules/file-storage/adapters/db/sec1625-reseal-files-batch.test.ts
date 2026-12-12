import { describe, expect, it } from "vitest";
import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";
import type { ObjectStorage } from "../../../../platform/adapters/object-storage/index.ts";
import { fileStorageResealPart } from "./reseal.ts";

/**
 * Security review of #1625 (IMP-19@main-flows FR 2, NFR-01@PoC FR 3): a stored file is now up to 100 MiB, so the
 * rotation reseals the space's files one per transaction, whatever the batch size, and every file is resealed once.
 * Synthetic ids and bytes only.
 */
const SPACE = "00000000-0000-4000-8000-000000000001";

function store(n: number) {
  const ids = Array.from(
    { length: n },
    (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  );
  const bodies = new Map(ids.map((id) => [`files/${id.slice(-4)}`, Buffer.from(`old:${id}`)]));
  const limits: number[] = [];
  const transactions: number[] = [];
  const db = {
    async inHousehold<T>(_h: string, work: (q: unknown) => Promise<T>): Promise<T> {
      let selects = 0;
      const q = {
        async query(text: string, values: readonly unknown[]) {
          selects += 1;
          limits.push(Number(/LIMIT (\d+)/.exec(text)?.[1]));
          const after = (values[1] as string | undefined) ?? "";
          const limit = Number(/LIMIT (\d+)/.exec(text)?.[1]);
          const rows = ids
            .filter((id) => id > after)
            .slice(0, limit)
            .map((id) => ({ id, object_key: `files/${id.slice(-4)}` }));
          return { rows, rowCount: rows.length };
        },
      };
      const result = await work(q);
      transactions.push(selects);
      return result;
    },
  } as unknown as ModuleDatabase;
  const objects: ObjectStorage = {
    get: async (key) => bodies.get(key) ?? null,
    put: async (key, body) => void bodies.set(key, Buffer.from(body)),
    delete: async () => undefined,
    list: async () => [],
  };
  return { db, objects, bodies, limits, transactions };
}

describe("Security review of #1625: the rotation reseals stored files one per transaction", () => {
  it("NFR-01@PoC FR 3, IMP-19@main-flows FR 2: five files with a batch size of 100 take one file per transaction, each resealed once", async () => {
    const { db, objects, bodies, limits } = store(5);
    const part = fileStorageResealPart(db, objects);
    const seen: string[] = [];
    const changed = await part.reseal(
      SPACE,
      {
        field: () => null,
        bytes: (purpose, sealed) => {
          seen.push(purpose);
          return Buffer.from(Buffer.from(sealed).toString().replace("old:", "new:"));
        },
      },
      100,
    );
    expect(changed).toBe(5);
    expect(new Set(limits)).toEqual(new Set([1]));
    expect(new Set(seen).size).toBe(5);
    expect(seen).toHaveLength(5);
    expect([...bodies.values()].every((b) => b.toString().startsWith("new:"))).toBe(true);
  });
});
