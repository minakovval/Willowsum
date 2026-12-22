import { describe, expect, it } from "vitest";
import { FILE_LIMITS, FileRejectedError } from "../domain/index.ts";
import { type FilesDeps, OPEN_ARCHIVES_MAX, receiveFiles, type StoreRequest } from "./files.ts";
import { UploadMemoryBusyError } from "./upload-budget.ts";

/** IMP-01@import FR 16: what `receive` checks around the unpacking; the unpacking itself is `archive.test.ts`. */
const ZIP_HEAD = Buffer.from("PK synthetic");

function setup(members: { name: string; bytes: Uint8Array }[] | null, usedBytes = 0) {
  let reads = 0;
  const openArchives = { count: 0 };
  const deps = {
    openArchives,
    spaceBytes: 1000,
    inspector: {
      expand: async () => members,
      inspect: async () => {
        throw new Error("not reached");
      },
    },
    store: {
      inSpace: async (_h: string, work: (tx: { usedBytes(): Promise<number> }) => unknown) =>
        work({ usedBytes: async () => usedBytes }),
    },
  } as unknown as FilesDeps;
  const request: StoreRequest = {
    householdId: "h",
    actorId: "a",
    kind: "statement",
    fileName: "a.zip",
    declaredBytes: 10,
    budget: {
      read: async () => {
        reads++;
        return ZIP_HEAD;
      },
      done: () => undefined,
      used: 0,
    },
    body: (async function* () {})(),
  };
  return { deps, request, openArchives, reads: () => reads };
}

describe("receive (IMP-01@import FR 16)", () => {
  it("IMP-01@import FR 16: at most two archives are held unpacked; `done` frees the place", async () => {
    const { deps, request, openArchives } = setup([{ name: "a.csv", bytes: new Uint8Array(1) }]);
    const first = await receiveFiles(deps, request);
    await receiveFiles(deps, request);
    expect(openArchives.count).toBe(OPEN_ARCHIVES_MAX);
    await expect(receiveFiles(deps, request)).rejects.toBeInstanceOf(UploadMemoryBusyError);
    expect(openArchives.count).toBe(OPEN_ARCHIVES_MAX);
    first.done();
    first.done();
    expect(openArchives.count).toBe(OPEN_ARCHIVES_MAX - 1);
    await expect(receiveFiles(deps, request)).resolves.toBeDefined();
  });

  it("IMP-01@import FR 16: a book is not an archive: it takes no place and is received while two are held", async () => {
    const { deps, request, openArchives } = setup(null);
    openArchives.count = OPEN_ARCHIVES_MAX;
    const received = await receiveFiles(deps, request);
    expect(received.files).toHaveLength(1);
    received.done();
    expect(openArchives.count).toBe(OPEN_ARCHIVES_MAX);
  });

  it("IMP-01@import FR 16: a file of an archive over 100 MB is refused on its own", async () => {
    const { deps, request } = setup([{ name: "big.csv", bytes: Buffer.alloc(FILE_LIMITS.fileBytes + 1) }]);
    const received = await receiveFiles(deps, request);
    await expect(received.files[0]!.store()).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });
  });

  it("IMP-01@import FR 16: a full space is refused before the upload is read", async () => {
    const { deps, request, reads, openArchives } = setup([], 995);
    await expect(receiveFiles(deps, request)).rejects.toBeInstanceOf(FileRejectedError);
    expect(reads()).toBe(0);
    expect(openArchives.count).toBe(0);
  });
});
