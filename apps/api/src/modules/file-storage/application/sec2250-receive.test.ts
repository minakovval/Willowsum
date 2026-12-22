import { describe, expect, it } from "vitest";
import { FileRejectedError } from "../domain/index.ts";
import { type FilesDeps, receiveFiles, type StoreRequest } from "./files.ts";

/** Security review of #2250: the shared upload memory comes back on every path of `receive`. */
function setup(expand: () => Promise<{ name: string; bytes: Uint8Array }[] | null>) {
  let given = 0;
  const openArchives = { count: 0 };
  const deps = {
    openArchives,
    inspector: { expand },
    store: {
      inSpace: async (_h: string, work: (tx: { usedBytes(): Promise<number> }) => unknown) =>
        work({ usedBytes: async () => 0 }),
    },
  } as unknown as FilesDeps;
  const request: StoreRequest = {
    householdId: "h",
    actorId: "a",
    kind: "statement",
    fileName: "a.zip",
    budget: { read: async () => Buffer.from("PK synthetic"), done: () => void given++, used: 0 },
    body: (async function* () {})(),
  };
  return { deps, request, openArchives, given: () => given };
}

describe("receive gives the upload memory back (IMP-01@import FR 16)", () => {
  it("IMP-01@import FR 16: after `done`, and at once when the archive is refused", async () => {
    const ok = setup(async () => [{ name: "a.csv", bytes: new Uint8Array(1) }]);
    const received = await receiveFiles(ok.deps, ok.request);
    expect(ok.given()).toBe(0);
    received.done();
    expect(ok.given()).toBe(1);

    const refused = setup(async () => {
      throw new FileRejectedError("ARCHIVE_TOO_LARGE");
    });
    await expect(receiveFiles(refused.deps, refused.request)).rejects.toBeInstanceOf(FileRejectedError);
    expect(refused.given()).toBe(1);
    expect(refused.openArchives.count).toBe(0);
  });
});

describe("the name of an archive's file (IMP-01@import FR 16, FR 22)", () => {
  it("IMP-01@import FR 16: the stored name has no folder, control or direction characters", async () => {
    const kept: string[] = [];
    const name = `private/${String.fromCharCode(0x202e)}a${String.fromCharCode(0)}\nb.csv`;
    const { deps, request } = setup(async () => [{ name, bytes: Buffer.from("a,b\n1,2\n") }]);
    const full = {
      ...deps,
      inspector: { ...deps.inspector, inspect: async () => ({ format: "csv", contentType: "text/csv" }) },
      scanner: { scan: async () => "clean" as const },
      newId: () => "id",
      now: () => new Date(0),
      crypto: { sealBytes: async (_h: string, _p: string, b: Uint8Array) => Buffer.from(b) },
      objects: { put: async () => undefined },
      audit: { stored: async () => undefined },
      store: {
        inSpace: async (_h: string, work: (tx: unknown) => unknown) =>
          work({
            usedBytes: async () => 0,
            lockSpaceLimits: async () => undefined,
            insert: async (file: { fileName: string }) => void kept.push(file.fileName),
          }),
      },
    } as unknown as FilesDeps;
    const received = await receiveFiles(full, request);
    await received.files[0]!.store();
    received.done();
    expect(kept).toEqual(["ab.csv"]);
  });
});
