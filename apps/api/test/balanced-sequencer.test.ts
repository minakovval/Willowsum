import type { TestSpecification, Vitest } from "vitest/node";
import { fileURLToPath } from "node:url";
import { listFiles } from "../../../tools/test-balance/index.mjs";
import config from "../vitest.integration.config.ts";
import { BalancedSequencer } from "./balanced-sequencer.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

it("CICD-02: the seven integration shards are disjoint and together hold every integration file", async () => {
  const files = ["src", "test"]
    .flatMap((dir) => listFiles(`${root}${dir}`, ".it.test.ts").map((f) => `${dir}/${f}`))
    .filter((f) => !f.startsWith("test/fixtures/"));
  const specs = files.map((f) => ({ moduleId: `${root}${f}` }) as TestSpecification);

  const shards = await Promise.all(
    [1, 2, 3, 4, 5, 6, 7].map((index) =>
      new BalancedSequencer({ config: { shard: { index, count: 7 } } } as unknown as Vitest).shard(specs),
    ),
  );

  expect(config.test?.sequence?.sequencer).toBe(BalancedSequencer);
  expect(files.length).toBeGreaterThan(400);
  expect(shards.every((s) => s.length > 0)).toBe(true);
  expect(
    shards
      .flat()
      .map((s) => s.moduleId)
      .sort(),
  ).toEqual(specs.map((s) => s.moduleId).sort());
});
