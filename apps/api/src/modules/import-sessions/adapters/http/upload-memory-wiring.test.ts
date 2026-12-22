import { describe, expect, it } from "vitest";
import { memoryObjectStorage } from "../../../../platform/adapters/object-storage/index.ts";
import {
  createFileStorage,
  testVirusScanner,
  linkKey,
  UploadMemoryBusyError,
} from "../../../file-storage/index.ts";
import { fileOriginals } from "./services.ts";

const MiB = 1024 * 1024;

/** A file part that stays open until `open()`: an upload being held. */
function gated() {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  return {
    open,
    body: {
      async *[Symbol.asyncIterator]() {
        await gate;
        yield Buffer.alloc(MiB, 0x41);
      },
      destroy() {},
    },
  };
}

const one = {
  async *[Symbol.asyncIterator]() {
    yield Buffer.alloc(MiB, 0x41);
  },
  destroy() {},
};

describe("the import uploads read under the process's shared upload memory (IMP-19 follow-up #1627)", () => {
  it("IMP-19 follow-up: two import uploads share the file storage's memory; the one that does not fit is refused", async () => {
    const files = createFileStorage({
      db: {} as never,
      audit: {} as never,
      keys: {} as never,
      objects: memoryObjectStorage(),
      linkKey: linkKey(Buffer.alloc(32)),
      scanner: testVirusScanner(),
      uploadMemoryBytes: 150 * MiB,
    });
    const originals = fileOriginals(files);
    const first = originals.budget(undefined, 600 * MiB) as unknown as {
      read: (s: unknown) => Promise<Buffer>;
      done: () => void;
    };
    const second = originals.budget(undefined, 600 * MiB) as unknown as {
      read: (s: unknown) => Promise<Buffer>;
      done: () => void;
    };
    const held = gated();
    const reading = first.read(held.body);
    await new Promise((r) => setImmediate(r));
    await expect(second.read(one)).rejects.toBeInstanceOf(UploadMemoryBusyError);
    held.open();
    await reading;
    first.done();
    await expect(second.read(one)).resolves.toHaveLength(MiB);
    second.done();
  });
});
