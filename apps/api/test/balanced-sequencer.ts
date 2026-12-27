// CICD-02: the integration shards (`--shard=n/7`) get equal recorded time, not an equal number of files. The times
// (test/file-seconds.json) come from a CI run (tools/test-balance); a new file counts as the median one.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { splitFiles } from "../../../tools/test-balance/index.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

export class BalancedSequencer extends BaseSequencer {
  override async shard(specs: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const seconds = JSON.parse(readFileSync(`${root}test/file-seconds.json`, "utf8")) as Record<
      string,
      number
    >;
    const key = (spec: TestSpecification) => path.relative(root, spec.moduleId).split(path.sep).join("/");
    const mine = new Set(splitFiles(specs.map(key), seconds, count)[index - 1]);
    return specs.filter((spec) => mine.has(key(spec)));
  }
}
