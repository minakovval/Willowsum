import { describe, expect, it } from "vitest";
import type { ObjectStorage } from "../../../../platform/adapters/object-storage/index.ts";
import { memoryObjectStorage } from "../../../../platform/adapters/object-storage/index.ts";
import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";
import { eraseHouseholdFiles } from "./erasure.ts";

/** The fail-closed guards of the files erasure step (NFR-12@PoC FR 3; #505 item 2): no row is deleted after a refusal. */
const SPACE = "00000000-0000-4000-8000-0000000000aa";
const OTHER = "00000000-0000-4000-8000-0000000000bb";

function fakeDb(deletes: string[]): ModuleDatabase {
  return {
    inHousehold: async (householdId: string, work: (q: unknown) => Promise<unknown>) =>
      work({ query: async () => (deletes.push(householdId), { rowCount: 0, rows: [] }) }),
  } as unknown as ModuleDatabase;
}

describe("#505 item 2: the guards of the files erasure step", () => {
  it("NFR-12@PoC FR 3: a space id that is not a lower-case UUID is refused before any listing or delete", async () => {
    const deletes: string[] = [];
    const store = memoryObjectStorage();
    await store.put(`spaces/${OTHER}/files/x`, Buffer.from("x"));
    const listed: string[] = [];
    const objects: ObjectStorage = { ...store, list: async (p) => (listed.push(p), store.list(p)) };
    await expect(eraseHouseholdFiles(fakeDb(deletes), objects, "")).rejects.toThrow("lower-case UUID");
    await expect(eraseHouseholdFiles(fakeDb(deletes), objects, `${SPACE}/..`)).rejects.toThrow(
      "lower-case UUID",
    );
    expect(listed).toEqual([]);
    expect(deletes).toEqual([]);
    expect(store.objects.size).toBe(1);
  });

  it("NFR-12@PoC FR 3: a listed key outside the space's prefix is never deleted and stops the step", async () => {
    const deletes: string[] = [];
    const store = memoryObjectStorage();
    await store.put(`spaces/${OTHER}/files/kept`, Buffer.from("x"));
    const objects: ObjectStorage = { ...store, list: async () => [`spaces/${OTHER}/files/kept`] };
    await expect(eraseHouseholdFiles(fakeDb(deletes), objects, SPACE)).rejects.toThrow("outside the prefix");
    expect(store.objects.has(`spaces/${OTHER}/files/kept`)).toBe(true);
    expect(deletes).toEqual([]);
  });

  it("NFR-12@PoC FR 3: a store that still lists deleted objects stops the step instead of looping, rows kept", async () => {
    const deletes: string[] = [];
    const key = `spaces/${SPACE}/files/stuck`;
    const store = memoryObjectStorage();
    const objects: ObjectStorage = { ...store, list: async () => [key], delete: async () => undefined };
    await expect(eraseHouseholdFiles(fakeDb(deletes), objects, SPACE)).rejects.toThrow(
      "still lists deleted objects",
    );
    expect(deletes).toEqual([]);
  });
});
