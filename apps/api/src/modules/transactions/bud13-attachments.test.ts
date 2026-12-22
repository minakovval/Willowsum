import { describe, expect, it, vi } from "vitest";
import { attach, ATTACHMENTS_MAX, releaseUnused, type AttachmentsTx } from "./application/attachments.ts";

const caller = { householdId: "space", accountId: "user" };
const row = { accountId: "account", mergedInto: null };

function setup(fileIds: readonly string[] = [], linked = false) {
  const order: string[] = [];
  const links: AttachmentsTx = {
    lockSpace: async () => void order.push("lock"),
    list: async () => fileIds.map((fileId) => ({ fileId, attachedAt: new Date(0) })),
    add: async () => void order.push("add"),
    remove: async () => false,
    linked: async () => (order.push("linked"), linked),
  };
  const changed = vi.fn(async () => {});
  const deps = {
    accounts: { postingAccount: async () => ({ status: "active" }) },
    audit: { changed },
    newId: () => "id",
  } as never;
  const tx = { find: async () => row } as never;
  const run = (stillStored: boolean) =>
    attach(deps, tx, links, caller as never, "tx", "file", async () => stillStored);
  return { order, links, changed, run };
}

describe("BUD-13@import FR 4: linking a stored file", () => {
  it("BUD-13@import FR 4: a file whose last link went while it was stored is not linked", async () => {
    const t = setup();
    expect(await t.run(false)).toBe("gone");
    expect(t.order).toEqual(["lock"]);
    expect(t.changed).not.toHaveBeenCalled();
  });

  it("BUD-13@import FR 4: the space is locked before the count; a file already there is not added again", async () => {
    const full = Array.from({ length: ATTACHMENTS_MAX }, (_, i) => `f${i}`);
    expect(await setup(full).run(true)).toBe("full");
    expect(await setup(["file"]).run(true)).toBe("already");
    const t = setup(full.slice(1));
    expect(await t.run(true)).toBe("attached");
    expect(t.order).toEqual(["lock", "add"]);
    expect(t.changed).toHaveBeenCalledOnce();
  });

  it("BUD-13@import FR 4: only a file no transaction has is removed, under the lock", async () => {
    for (const linked of [true, false]) {
      const t = setup([], linked);
      const remove = vi.fn(async () => {});
      await releaseUnused(t.links, "space", "file", remove);
      expect(t.order).toEqual(["lock", "linked"]);
      expect(remove).toHaveBeenCalledTimes(linked ? 0 : 1);
    }
  });
});
