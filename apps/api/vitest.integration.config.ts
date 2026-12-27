import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { BalancedSequencer } from "./test/balanced-sequencer.ts";

// Integration tests on a real PostgreSQL (DATABASE_URL, superuser of a throw-away database).
export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    // ARC-05: tests never reach the network (only this machine and the test database).
    // One integration run per PostgreSQL cluster, even without `pnpm db:test run` (test/cluster-lock.ts).
    // Then the real modules are migrated once into a template database that every suite copies
    // (test/real-modules-template.ts; teardown in reverse order, so the template is dropped before the lock goes).
    globalSetup: [
      fileURLToPath(new URL("./test/cluster-lock.ts", import.meta.url)),
      fileURLToPath(new URL("./test/real-modules-template.ts", import.meta.url)),
    ],
    setupFiles: [fileURLToPath(new URL("../../tools/test-guards/no-network.mjs", import.meta.url))],
    include: ["src/**/*.it.test.ts", "test/**/*.it.test.ts"],
    exclude: ["**/node_modules/**", "test/fixtures/**"],
    fileParallelism: false,
    // `--shard=n/7` of CI: shards of equal recorded time (test/balanced-sequencer.ts).
    sequence: { sequencer: BalancedSequencer },
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
