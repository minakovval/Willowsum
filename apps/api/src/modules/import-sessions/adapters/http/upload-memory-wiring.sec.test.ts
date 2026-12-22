import { describe, expect, it } from "vitest";
import {
  createFileStorage,
  testVirusScanner,
  linkKey,
  UploadMemoryBusyError,
  type UploadBudget,
} from "../../../file-storage/index.ts";
import { fileOriginals } from "./services.ts";

const MiB = 1024 * 1024;

const body = (mib: number) => ({
  async *[Symbol.asyncIterator]() {
    for (let i = 0; i < mib; i++) yield Buffer.alloc(MiB, 0x41);
  },
  destroy() {},
});

/** The real file storage (no database is touched: only `budget` is used) with a pool of one file. */
function storage() {
  return createFileStorage({
    db: {} as never,
    audit: {} as never,
    keys: {} as never,
    objects: {} as never,
    linkKey: linkKey(Buffer.alloc(32, 7)),
    scanner: testVirusScanner(),
    uploadMemoryBytes: 100 * MiB,
  });
}

describe("upload memory wiring (IMP-19 follow-up #1627, security review)", () => {
  it("IMP-19 follow-up: the budgets of one file storage share its upload memory", async () => {
    const files = storage();
    const first = files.budget(100 * MiB);
    await first.read(body(1));
    await expect(files.budget(100 * MiB).read(body(1))).rejects.toBeInstanceOf(UploadMemoryBusyError);
    first.done();
    await expect(files.budget(100 * MiB).read(body(1))).resolves.toHaveLength(MiB);
  });

  it("IMP-19 follow-up: the import originals read under the file storage's shared upload memory", async () => {
    const originals = fileOriginals(storage());
    const first = originals.budget(100 * MiB, 600 * MiB) as UploadBudget;
    await first.read(body(1));
    const second = originals.budget(100 * MiB, 600 * MiB) as UploadBudget;
    await expect(second.read(body(1))).rejects.toBeInstanceOf(UploadMemoryBusyError);
  });
});
