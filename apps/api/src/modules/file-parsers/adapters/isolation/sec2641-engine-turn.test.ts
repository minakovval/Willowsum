// Security review of #2641: the engine's reading takes its turn before it loads the bytes. The file is invented.
import { expect, it } from "vitest";

import { isolatedStatementParser } from "./run.ts";

it("ENG-08: a waiting reading loads no bytes until the one before it ended", async () => {
  const reader = isolatedStatementParser();
  const input = { uploadedOn: "2026-07-01", account: null };
  let release!: (bytes: Uint8Array) => void;
  let loaded = false;
  const first = reader.readEngine(() => new Promise<Uint8Array>((resolve) => (release = resolve)), input);
  const second = reader.readEngine(() => {
    loaded = true;
    return Promise.resolve(new TextEncoder().encode("a;b"));
  }, input);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(loaded).toBe(false);
  release(new TextEncoder().encode("a;b"));
  await Promise.all([first, second]);
  expect(loaded).toBe(true);
});
