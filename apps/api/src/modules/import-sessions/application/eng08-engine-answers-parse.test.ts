// ENG-08@engine FR 6: the queued parse reads with the kept answers, a parse of the whole batch drops them. Invented.
import { expect, it } from "vitest";

import { requestParse, runParse, type ParseBatchesTx, type ParsePorts } from "./parse.ts";
import { engineAnswersPurpose } from "./engine-answers.ts";

const AT = new Date("2026-07-01T10:00:00Z");
const bytes = new TextEncoder().encode("Date;Description;Amount\n13.05.2026;A;-10.00\n14.05.2026;B;-5.00");

it("ENG-08@engine FR 6: a queued parse gives the file's kept answers to the engine", async () => {
  const kept = { tables: { "1": { dateOrder: "dmy" } } };
  const { isolatedStatementParser } = await import("../../file-parsers/index.ts");
  const parser = isolatedStatementParser();
  let given: unknown;
  const opened: string[] = [];
  const methods: Record<string, () => unknown> = {
    lockParse: () => ({
      batchFileId: "f",
      batchId: "b",
      parseId: "p",
      recipeId: null,
      accountId: null,
      state: "pending",
    }),
    findBatch: () => ({ id: "b", state: "processing" }),
    files: () => [{ id: "f", fileId: "stored", format: "csv", createdAt: AT }],
    engineAnswers: () => new TextEncoder().encode(JSON.stringify(kept)),
    decisions: () => [],
  };
  const tx = new Proxy(methods, {
    get: (own, name: string) => async () => own[name]?.(),
  }) as unknown as ParseBatchesTx;
  const ports = {
    original: async () => bytes,
    parse: (_h: string, from: Uint8Array) => parser.parse(from),
    recipeForFormat: async () => null,
    newEngine: async () => true,
    open: async (_h: string, purpose: string, sealed: Uint8Array) => (opened.push(purpose), sealed),
    readEngine: async (_b: Uint8Array, _i: unknown, answers: unknown) => {
      given = answers;
      throw new Error("stop");
    },
  } as unknown as ParsePorts;
  await expect(
    runParse({ newId: () => "id", now: () => AT }, tx, ports, "h", {
      batchId: "b",
      batchFileId: "f",
      parseId: "p",
    }),
  ).rejects.toThrow("stop");
  expect(given).toMatchObject(kept);
  expect(opened).toEqual([engineAnswersPurpose("f")]);
});

it.each([
  [[], 1],
  [[{ fileId: "f" }], 0],
])("ENG-08@engine FR 6: a parse of %j drops the kept answers %i times", async (requests, drops) => {
  const dropped: unknown[] = [];
  const methods: Record<string, (...a: unknown[]) => unknown> = {
    lockBatch: () => ({ id: "b", state: "needs-review" }),
    files: () => [{ id: "f", fileId: "stored" }],
    parses: () => [],
    parsesInLastHour: () => 0,
    reviews: () => [],
    decisions: () => [],
    updateBatch: () => ({ id: "b", state: "processing" }),
    dropEngineAnswers: (id) => void dropped.push(id),
  };
  const tx = new Proxy(methods, {
    get:
      (own, name: string) =>
      async (...a: unknown[]) =>
        own[name]?.(...a),
  }) as unknown as ParseBatchesTx;
  await requestParse(
    { newId: () => "id", now: () => AT, engineVersion: "1" } as never,
    tx,
    "u",
    "b",
    requests,
  );
  expect(dropped).toHaveLength(drops);
});
