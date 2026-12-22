import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ProviderError } from "../errors.ts";
import { startFakeOci, type FakeOci } from "../kms/fake-oci.ts";
import { ociErasureLog, type ErasureLogRecord, type LiveErasureLogOptions } from "./index.ts";

/** Security review #2262 (NFR-16@cloud FR 9): guards no other test kills. Synthetic ids only, fake cloud. */
const PRIMARY = "eu-test-1/synthns/erasure";
let fake: FakeOci;
beforeAll(async () => {
  fake = await startFakeOci();
}, 60_000);
afterAll(async () => {
  await fake.close();
});
beforeEach(() => {
  fake.buckets.clear();
  Object.assign(fake.storage, { pageSize: 1000, failWith: undefined, beforePut: undefined });
});

const live = (extra: Partial<LiveErasureLogOptions> = {}) =>
  ociErasureLog({
    namespace: "synthns",
    bucket: "erasure",
    region: "eu-test-1",
    endpoint: (region) => `${fake.base}/os/${region}`,
    imdsBase: `${fake.base}/imds`,
    authBase: () => `${fake.base}/auth`,
    now: () => new Date(fake.clock.now),
    policy: { timeoutMs: 2000, retry: { maxAttempts: 1 } },
    ...extra,
  });
const record = (): ErasureLogRecord => ({
  kind: "requested",
  requestId: randomUUID(),
  accountId: randomUUID(),
  householdIds: [randomUUID()],
  at: "2026-12-22T10:00:00.000Z",
  dueAt: "2027-01-21T10:00:00.000Z",
  scope: "space",
});
const NAME = (seq: number) => `records/${String(seq).padStart(10, "0")}.json`;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const objects = () => fake.buckets.get(PRIMARY)!;
async function refused(run: Promise<unknown>): Promise<ProviderError> {
  const error = await run.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ProviderError);
  return error as ProviderError;
}
async function twoRecords() {
  const log = live();
  await log.append(record());
  await log.append(record());
  return objects();
}

describe("NFR-16@cloud FR 9 (security review #2262): the chain and the store's answers", () => {
  it("NFR-16@cloud FR 9: a body whose number disagrees with its object's name breaks the chain", async () => {
    const map = await twoRecords();
    const line = JSON.parse(map.get(NAME(2))!.body) as Record<string, unknown>;
    map.set(NAME(2), { body: JSON.stringify({ ...line, seq: 3 }), etag: "t1" });
    expect((await refused(live().records())).causeName).toBe("ChainBroken");
  });

  it("NFR-16@cloud FR 9: an object under a name out of sequence breaks the chain, even with a well-chained body", async () => {
    const map = await twoRecords();
    const second = map.get(NAME(2))!;
    map.delete(NAME(2));
    map.set(NAME(3), second);
    expect((await refused(live().records())).causeName).toBe("ChainBroken");
  });

  it("NFR-16@cloud FR 9: a well-chained last object holding a record outside the schema (an address) is not read", async () => {
    const map = await twoRecords();
    const extra = { ...record(), email: ["someone", "example.test"].join("@") };
    const body = JSON.stringify({ seq: 3, prev: sha(map.get(NAME(2))!.body), record: extra });
    map.set(NAME(3), { body, etag: "t3" });
    expect((await refused(live().records())).causeName).toBe("ChainBroken");
  });

  it("NFR-16@cloud FR 9: a redirect or another non-2xx answer to a create or a listing fails closed", async () => {
    for (const status of [301, 302, 307]) {
      const answering = (method: string) =>
        live({
          fetch: (request) =>
            request.url.includes("/os/") && request.method === method
              ? Promise.resolve(new Response(method === "GET" ? '{"objects":[]}' : null, { status }))
              : globalThis.fetch(request),
        });
      await refused(answering("PUT").append(record()));
      await refused(answering("GET").records());
    }
    expect(fake.buckets.get(PRIMARY)?.size ?? 0).toBe(0);
  });
});
