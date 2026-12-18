import assert from "node:assert/strict";
import { it } from "node:test";
import { stepKinds } from "../steps.mjs";
import { SPLIT_KEYS } from "../records.mjs";

it("АН-1 privacy: a step's kinds are only split keys, never a file path (an edit outside every direction gives none)", () => {
  for (const file of ["/home/someone/private/notes.txt", "/etc/hosts", "scratch/x/y.md", "C:\\Users\\a\\b.txt", "apps/unknown-app/x.ts"]) {
    for (const lead of [false, true]) {
      const kinds = stepKinds({ calls: [{ name: "Edit", file }] }, { lead });
      for (const k of kinds) assert.ok(SPLIT_KEYS.includes(k), `${file} -> ${k}`);
      assert.ok(!kinds.some((k) => k.includes("/") || k.includes("\\")), file);
    }
  }
});
