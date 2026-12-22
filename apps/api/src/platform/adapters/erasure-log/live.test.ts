import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig, type ConfigError } from "../../config/config.ts";
import { ProviderError } from "../errors.ts";
import { startFakeOci, type FakeOci } from "../kms/fake-oci.ts";
import {
  erasureLog,
  ociErasureLog,
  type ErasureLog,
  type ErasureLogRecord,
  type LiveErasureLogOptions,
} from "./index.ts";

const logged: unknown[] = [];
vi.mock("../../telemetry/signals.ts", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logEvent: (...args: unknown[]) => void logged.push(args),
}));

/** NFR-16@cloud FR 9 (ADR-0013): the live log in Object Storage against a fake cloud; synthetic ids only. */
const PRIMARY = "eu-test-1/synthns/erasure";
const COPY = "eu-test-2/synthns/erasure-copy";

let fake: FakeOci;
beforeAll(async () => {
  fake = await startFakeOci();
}, 60_000);
afterAll(async () => {
  await fake.close();
});
beforeEach(() => {
  fake.requests.length = 0;
  fake.buckets.clear();
  logged.length = 0;
  Object.assign(fake.storage, { pageSize: 1000, failWith: undefined, beforePut: undefined });
  Object.assign(fake.behaviour, { authStatus: 200, imdsDown: false, delayMs: 0 });
});

const options = (extra: Partial<LiveErasureLogOptions> = {}): LiveErasureLogOptions => ({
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
const withCopy = { copy: { bucket: "erasure-copy", region: "eu-test-2" } };
const live = (extra: Partial<LiveErasureLogOptions> = {}): ErasureLog => ociErasureLog(options(extra));

const record = (): ErasureLogRecord => ({
  kind: "requested",
  requestId: randomUUID(),
  accountId: randomUUID(),
  householdIds: [randomUUID()],
  at: "2026-12-22T10:00:00.000Z",
  dueAt: "2027-01-21T10:00:00.000Z",
  scope: "space",
});
const objects = (key = PRIMARY) => fake.buckets.get(key)!;
const names = (key = PRIMARY) => [...(fake.buckets.get(key)?.keys() ?? [])].sort();
const NAME = (seq: number) => `records/${String(seq).padStart(10, "0")}.json`;
const puts = () => fake.requests.filter((r) => r.method === "PUT");

async function refused(run: Promise<unknown>): Promise<ProviderError> {
  const error = await run.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ProviderError);
  return error as ProviderError;
}

describe("NFR-16@cloud FR 9, NFR-03@cloud FR 10: the live erasure log in Object Storage", () => {
  it("NFR-16@cloud FR 9: records are appended one object each and read back in order by another process, all requests signed", async () => {
    const [a, b] = [record(), record()];
    const log = live();
    await log.append(a);
    await log.append(b);
    expect(names()).toEqual([NAME(1), NAME(2)]);
    expect(JSON.parse(objects().get(NAME(1))!.body)).toEqual({ seq: 1, prev: "0".repeat(64), record: a });
    expect(await live().records()).toEqual([a, b]);
    expect(await log.records()).toEqual([a, b]);
    expect(fake.requests.filter((r) => r.area === "os").every((r) => r.signed)).toBe(true);
  });

  it("NFR-16@cloud FR 9: an empty bucket has no records", async () => {
    expect(await live().records()).toEqual([]);
  });

  it("NFR-16@cloud FR 9: records over several pages of the listing are all read", async () => {
    fake.storage.pageSize = 2;
    const all = [record(), record(), record(), record(), record()];
    const log = live();
    for (const r of all) await log.append(r);
    expect(await live().records()).toEqual(all);
  });

  it("NFR-16@cloud FR 9: a changed, missing or reordered object breaks the chain, also for a process that had read it", async () => {
    const tampers: ((map: Map<string, { body: string; etag: string }>) => void)[] = [
      (map) =>
        void map.set(NAME(1), {
          body: map.get(NAME(1))!.body.replace("2027-01-21", "2028-01-21"),
          etag: "x",
        }),
      (map) => void map.delete(NAME(2)),
      (map) => void map.delete(NAME(3)),
      (map) => {
        const [one, two] = [map.get(NAME(1))!, map.get(NAME(2))!];
        map.set(NAME(1), two);
        map.set(NAME(2), one);
      },
      (map) => void map.set("records/stray.json", { body: "{}", etag: "s" }),
      (map) => void map.set(NAME(3), { body: "not json", etag: "n" }),
    ];
    for (const [index, tamper] of tampers.entries()) {
      fake.buckets.clear();
      const log = live();
      for (const r of [record(), record(), record()]) await log.append(r);
      await log.records();
      tamper(objects());
      const error = await refused(log.records());
      expect(error.causeName, `tamper ${index}`).toBe("ChainBroken");
      await refused(log.append(record()));
    }
  });

  it("NFR-16@cloud FR 9: an object is never overwritten: a lost race (412) is re-read and appended after it", async () => {
    const [first, other, mine] = [record(), record(), record()];
    await live().append(first);
    // The other process takes number 2 between our read and our create.
    fake.storage.beforePut = (_bucket, name) => {
      fake.storage.beforePut = undefined;
      const prev = createHash("sha256")
        .update(objects().get(NAME(1))!.body)
        .digest("hex");
      objects().set(name, { body: JSON.stringify({ seq: 2, prev, record: other }), etag: "rival" });
    };
    await live().append(mine);
    expect(await live().records()).toEqual([first, other, mine]);
    expect(objects().get(NAME(2))!.etag).toBe("rival");
  });

  it("NFR-16@cloud FR 9: concurrent appends of the API and the worker all land, in one unbroken chain", async () => {
    const [a, b] = [record(), record()];
    await Promise.all([live().append(a), live().append(b)]);
    const read = await live().records();
    expect(read).toHaveLength(2);
    expect(read).toEqual(expect.arrayContaining([a, b]));
  });

  it("NFR-16@cloud FR 9: an append that keeps losing the race gives up after three attempts", async () => {
    fake.storage.failWith = ({ method }) => (method === "PUT" ? 412 : undefined);
    const error = await refused(live().append(record()));
    expect(error.causeName).toBe("AppendConflict");
    expect(puts()).toHaveLength(3);
  });

  it("NFR-16@cloud FR 9: with a copy configured every record is written to both; records are read from the primary", async () => {
    const [a, b] = [record(), record()];
    const log = live(withCopy);
    await log.append(a);
    await log.append(b);
    expect(names(COPY)).toEqual(names());
    expect(objects(COPY).get(NAME(2))!.body).toBe(objects().get(NAME(2))!.body);
    fake.buckets.delete(COPY);
    expect(await log.records()).toEqual([a, b]);
  });

  it("NFR-16@cloud FR 9: a failed copy write fails the append; the next append completes the copy", async () => {
    const log = live(withCopy);
    fake.storage.failWith = ({ method, bucket }) =>
      method === "PUT" && bucket === "erasure-copy" ? 500 : undefined;
    const error = await refused(log.append(record()));
    expect(error.kind).toBe("unavailable");
    expect(names()).toEqual([NAME(1)]);
    expect(names(COPY)).toEqual([]);
    fake.storage.failWith = undefined;
    await log.append(record());
    expect(names(COPY)).toEqual([NAME(1), NAME(2)]);
  });

  it("NFR-16@cloud FR 9: a copy that holds something else under the record's name fails the append", async () => {
    fake.buckets.set(COPY, new Map([[NAME(1), { body: "something else", etag: "e" }]]));
    const error = await refused(live(withCopy).append(record()));
    expect(error.causeName).toBe("CopyDiffers");
  });

  it("NFR-16@cloud FR 9: a copy that already holds the same record (a parallel writer completed it) is accepted", async () => {
    // The other writer completes the copy between our listing of it and our create, which then gets a 412.
    fake.storage.beforePut = (bucket, name) => {
      if (bucket !== "erasure-copy") return;
      objects(COPY).set(name, { body: objects().get(name)!.body, etag: "same" });
    };
    await live(withCopy).append(record());
    expect(names(COPY)).toEqual([NAME(1)]);
    expect(objects(COPY).get(NAME(1))!.etag).toBe("same");
  });

  it("NFR-16@cloud FR 9: a refusal or an outage of the store, the metadata service or the token service fails closed", async () => {
    for (const status of [401, 403, 404, 429, 500, 503]) {
      fake.storage.failWith = () => status;
      await refused(live().records());
      await refused(live().append(record()));
    }
    fake.storage.failWith = undefined;
    fake.requests.length = 0;
    await live().append(record());
    fake.storage.failWith = ({ name }) => (name !== "" ? 404 : undefined);
    await refused(live().records());
    fake.storage.failWith = undefined;
    fake.behaviour.imdsDown = true;
    await refused(live().records());
    fake.behaviour.imdsDown = false;
    fake.behaviour.authStatus = 401;
    await refused(live().append(record()));
    expect(puts()).toHaveLength(1);
  });

  it("NFR-16@cloud FR 9: a transport failure, a slow answer, a bad listing or an oversized body fails closed", async () => {
    const answering = (body: string) =>
      live({
        fetch: (request) =>
          request.url.includes("/os/") ? Promise.resolve(new Response(body)) : globalThis.fetch(request),
      });
    for (const body of [
      "not json",
      "{}",
      '{"objects":[{"name":1}]}',
      '{"objects":[],"nextStartWith":""}',
      "x".repeat(2 * 1024 * 1024),
    ])
      await refused(answering(body).records());
    await refused(
      live({
        fetch: (request) =>
          request.url.includes("/os/") ? Promise.reject(new Error("synthetic")) : globalThis.fetch(request),
      }).records(),
    );
    const slow = live({ policy: { timeoutMs: 1500, retry: { maxAttempts: 1 } } });
    await slow.records();
    fake.behaviour.delayMs = 1800;
    expect((await refused(slow.records())).kind).toBe("timeout");
  }, 20_000);

  it("NFR-16@cloud FR 9 (NFR-12@poc FR 3): errors and logs name the port and the operation only: no ids, object names or bodies", async () => {
    const written = record();
    await live().append(written);
    fake.storage.failWith = ({ name }) => (name !== "" ? 403 : undefined);
    const readError = await refused(live().records());
    fake.storage.failWith = ({ method }) => (method === "PUT" ? 500 : undefined);
    const writeError = await refused(live().append(record()));
    const invalidError = await refused(live().append({ ...written, accountId: "someone@example.test" }));
    expect(readError.message).toBe("Provider erasure-log.records: rejected");
    expect(writeError.message).toBe("Provider erasure-log.append: unavailable");
    expect(invalidError.message).toBe("Provider erasure-log.append: rejected");
    const seen = JSON.stringify([readError, writeError, invalidError, logged]);
    for (const secret of [written.accountId, written.requestId, "records/", "synthns", "synthetic refusal"])
      expect(seen).not.toContain(secret);
  });

  it("NFR-16@cloud FR 9: settings that could change the request's address are refused", () => {
    const bad: Partial<LiveErasureLogOptions>[] = [
      { region: "eu-test-1.evil.example" },
      { region: "eu-test-1/" },
      { namespace: "a/b" },
      { bucket: ".." },
      { bucket: "a?b" },
      { copy: { bucket: "ok", region: "evil#" } },
    ];
    for (const change of bad) expect(() => live(change)).toThrow();
  });
});

const BASE = {
  WS_DB_HOST: "localhost",
  WS_DB_NAME: "willowsum",
  WS_DB_PROBE_PASSWORD: "probe-secret-value-0001",
  WS_DB_CONTEXT_PASSWORD: "context-secret-value-01",
};
const PRODUCTION = {
  ...BASE,
  WS_PROVIDER_MODE: "live",
  WS_MAIL_API_KEY: "re_synthetic_key_value_01",
  WS_MAIL_FROM: "Willowsum <no-reply@example.test>",
  WS_CAPTCHA_SECRET: "captcha-synthetic-value-01",
  WS_WEB_ORIGIN: "https://app.example.test",
  WS_ALLOWED_ORIGINS: "https://app.example.test",
  WS_SIGNUP_ALLOWLIST: "owner@example.test",
  WS_TELEMETRY_ENVIRONMENT: "production",
  WS_TELEMETRY: "off",
};
const SETTINGS = {
  WS_ERASURE_LOG_NAMESPACE: "synthns",
  WS_ERASURE_LOG_BUCKET: "erasure",
  WS_ERASURE_LOG_REGION: "eu-test-1",
};
const COPY_SETTINGS = {
  WS_ERASURE_LOG_COPY_BUCKET: "erasure-copy",
  WS_ERASURE_LOG_COPY_REGION: "eu-test-2",
};
const problems = (env: Record<string, string>): string[] => {
  try {
    loadConfig(env, "api", []);
    return [];
  } catch (error) {
    return (error as ConfigError).message.match(/WS_[A-Z_]+/g) ?? [];
  }
};

describe("NFR-16@cloud FR 9: the settings of the live erasure log", () => {
  it("NFR-16@cloud FR 9: every role of a deployed live process takes them, with or without the copy", () => {
    for (const role of ["api", "worker", "scheduler"]) {
      expect(loadConfig({ ...PRODUCTION, ...SETTINGS }, role, []).erasure.liveLog).toEqual({
        namespace: "synthns",
        bucket: "erasure",
        region: "eu-test-1",
      });
      expect(
        loadConfig({ ...PRODUCTION, ...SETTINGS, ...COPY_SETTINGS }, role, []).erasure.liveLog?.copy,
      ).toEqual({ bucket: "erasure-copy", region: "eu-test-2" });
    }
  });

  it("NFR-16@cloud FR 9: with one of the three settings missing there is no live log and it fails closed; never the local file", async () => {
    for (const name of Object.keys(SETTINGS)) {
      const env = {
        ...PRODUCTION,
        ...Object.fromEntries(Object.entries(SETTINGS).filter(([k]) => k !== name)),
      };
      const config = loadConfig(env, "api", []);
      expect(config.erasure.liveLog, name).toBeUndefined();
      const log = erasureLog(
        "live",
        { deployed: true },
        () => ({ dir: "/nonexistent" }),
        config.erasure.liveLog,
      );
      await refused(log.records());
      await refused(log.append(record()));
    }
  });

  it("NFR-16@cloud FR 9: a deployed process with the settings gets the live log; a test mode or a local process never does", async () => {
    const local = () => ({ dir: "/nonexistent" });
    await erasureLog("live", { deployed: true }, local, options()).append(record());
    expect(names()).toEqual([NAME(1)]);
    await refused(erasureLog("test", { deployed: true }, local, options()).records());
    await refused(erasureLog("live", { deployed: false }, local, options()).records());
  });

  it("NFR-16@cloud FR 9: half a copy pair, a copy onto the primary, a bad value or settings outside a deployed live process are refused", () => {
    for (const name of Object.keys(COPY_SETTINGS) as (keyof typeof COPY_SETTINGS)[]) {
      const other = Object.keys(COPY_SETTINGS).find((k) => k !== name)!;
      expect(problems({ ...PRODUCTION, ...SETTINGS, [name]: COPY_SETTINGS[name] })).toEqual([other]);
    }
    expect(
      problems({
        ...PRODUCTION,
        ...SETTINGS,
        WS_ERASURE_LOG_COPY_BUCKET: "erasure",
        WS_ERASURE_LOG_COPY_REGION: "eu-test-1",
      }),
    ).toEqual(Object.keys(COPY_SETTINGS));
    for (const change of [
      { WS_ERASURE_LOG_REGION: "evil.example.test/x" },
      { WS_ERASURE_LOG_NAMESPACE: "a/b" },
      { WS_ERASURE_LOG_BUCKET: "../x" },
    ])
      expect(problems({ ...PRODUCTION, ...SETTINGS, ...change })).toEqual(Object.keys(change));
    expect(problems({ ...BASE, ...SETTINGS })).toEqual(Object.keys(SETTINGS).sort());
  });
});
