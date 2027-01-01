// The parse job takes every read of its file from one budget of worker time, and the next job from its own.
// Synthetic data only.
import { expect, it } from "vitest";

import { isolatedStatementParser, type EngineInput, type ParseBudget } from "../../file-parsers/index.ts";
import { runParse, type FileParse, type ParseBatchesTx, type ParsePorts } from "./parse.ts";

const AT = new Date("2026-07-01T10:00:00Z");
const JOB = { batchId: "batch", batchFileId: "file", parseId: "parse" };
const CSV = new TextEncoder().encode(
  "Date;Description;Amount\n13.05.2026;Shop 0;-10.00\n14.05.2026;Shop 1;-5.00\n15.05.2026;Shop 2;100.00",
);
const parser = isolatedStatementParser();

/** The budgets one job gave to its reads. */
async function budgetsOfJob() {
  const seen: { read: string; budget: ParseBudget | undefined }[] = [];
  let parse = {
    ...JOB,
    state: "pending",
    accountId: "account",
    recipeId: null,
    requestedAt: AT,
  } as FileParse;
  const batch = () => ({ id: "batch", state: "processing" });
  const methods: Record<string, (...args: never[]) => unknown> = {
    lockParse: () => parse,
    findBatch: batch,
    lockBatch: batch,
    files: () => [
      { id: "file", batchId: "batch", position: 1, fileId: "stored", format: "csv", createdAt: AT },
    ],
    parses: () => [parse],
    upsertParse: (next: FileParse) => void (parse = next),
    reviews: () => [],
    decisions: () => [],
    statementEnds: () => [],
    previousStatement: () => null,
    updateBatch: batch,
  };
  const tx = new Proxy(methods, {
    get:
      (own, name: string) =>
      async (...args: never[]) =>
        own[name]?.(...args),
  }) as unknown as ParseBatchesTx;
  const ports: ParsePorts = {
    original: async () => CSV,
    recipe: async () => null,
    recipeForFormat: async () => null,
    account: async () => ({ currencies: ["EUR"], kind: "current" }),
    parse: (_household, from, options, statement, _binding, budget) => {
      seen.push({ read: "parse", budget });
      return parser.parse(from, options, statement);
    },
    seal: async (_household, _purpose, plain) => plain,
    recordUse: async () => {},
    newEngine: async () => true,
    readEngine: (from: Uint8Array, input: EngineInput, _answers, budget) => {
      seen.push({ read: "engine", budget });
      return parser.readEngine(() => Promise.resolve(from), input, {});
    },
  };
  let id = 0;
  await runParse({ newId: () => `id-${id++}`, now: () => AT }, tx, ports, "household", JOB);
  return { seen, state: parse.state };
}

it("ARC-06@poc FR 4: every read of a parse job is given the job's one budget, the next job its own", async () => {
  const [first, next] = [await budgetsOfJob(), await budgetsOfJob()];
  expect(first.state).toBe("parsed");
  expect(new Set(first.seen.map(({ read }) => read))).toEqual(new Set(["parse", "engine"]));
  const budget = first.seen[0]!.budget;
  expect(budget).toBeDefined();
  expect(first.seen.every((one) => one.budget === budget)).toBe(true);
  expect(next.seen[0]!.budget).not.toBe(budget);
});
