import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderError } from "../errors.ts";
import { outgoingFieldViolations } from "../outgoing.ts";
import { FAKE_KEY_ID, startFakeOci, type FakeOci } from "./fake-oci.ts";
import {
  keyManagement,
  KMS_PORT,
  ociVaultKeyManagement,
  type KeyManagement,
  type LiveKmsOptions,
} from "./index.ts";
import { noVault } from "./no-vault.ts";

const logged: unknown[] = [];
vi.mock("../../telemetry/signals.ts", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    logEvent: (...args: unknown[]) => {
      logged.push(args);
    },
  };
});

/**
 * ARC-06@beta FR 1, FR 3 and CICD-12@cloud FR 1, FR 4, FR 7 against a fake Oracle cloud (fake-oci.ts): the master key
 * only through the vault adapter, the server authenticating as its instance principal with signed requests, nothing
 * secret stored or logged, and a key version rotation that the daily rewrap follows. No real cloud is called.
 */
const SPACE = "6f1c2a52-6d0e-4c43-9a43-1f0f5d2b9a10";
const OTHER = "0b7e0a1e-2f43-4d0a-8f43-7a2e4c1b0d22";

let fake: FakeOci;
beforeAll(async () => {
  fake = await startFakeOci();
}, 60_000);
afterAll(async () => {
  await fake.close();
});
beforeEach(() => {
  fake.requests.length = 0;
  fake.kmsBodies.length = 0;
  logged.length = 0;
  Object.assign(fake.behaviour, {
    authStatus: 200,
    kmsStatus: 200,
    imdsDown: false,
    tokenLifetimeSeconds: 3600,
    delayMs: 0,
    keyState: "ENABLED",
    plaintextBytes: undefined,
    noTenancy: false,
    bigBody: false,
    kmsUnauthorized: 0,
  });
});

function options(extra: Partial<LiveKmsOptions> = {}): LiveKmsOptions {
  return {
    keyId: fake.keyId,
    cryptoEndpoint: `${fake.base}/crypto`,
    managementEndpoint: `${fake.base}/mgmt`,
    imdsBase: `${fake.base}/imds`,
    authBase: () => `${fake.base}/auth`,
    now: () => new Date(fake.clock.now),
    policy: { timeoutMs: 2000, retry: { maxAttempts: 1 } },
    ...extra,
  };
}
const vault = (extra: Partial<LiveKmsOptions> = {}): KeyManagement => ociVaultKeyManagement(options(extra));
const kmsCalls = () => fake.requests.filter((r) => r.area === "kms").length;

describe("ARC-06@beta FR 1: the live adapter wraps and unwraps data keys with the vault's master key", () => {
  it("ARC-06@beta FR 1: a data key wraps and unwraps; the wrap is not the key and the version is the vault's current one", async () => {
    const kms = vault();
    const key = randomBytes(32);
    const wrapped = await kms.wrap(key, { space: SPACE });
    expect(wrapped.masterKeyVersion).toBe(fake.currentVersion());
    expect(wrapped.masterKeyVersion).toBe(await kms.currentVersion());
    expect(Buffer.from(wrapped.ciphertext).includes(key)).toBe(false);
    expect(Buffer.from(await kms.unwrap(wrapped, { space: SPACE })).equals(key)).toBe(true);
    const again = await kms.wrap(key, { space: SPACE });
    expect(Buffer.from(again.ciphertext).equals(Buffer.from(wrapped.ciphertext))).toBe(false);
  });

  it("ARC-06@beta FR 1: every request to the vault is signed with the instance principal's session key", async () => {
    const kms = vault();
    await kms.unwrap(await kms.wrap(randomBytes(32), { space: SPACE }), { space: SPACE });
    const kmsRequests = fake.requests.filter((r) => r.area === "kms");
    expect(kmsRequests.length).toBe(3); // the key's version, encrypt, decrypt
    expect(kmsRequests.every((r) => r.signed)).toBe(true);
    // One federation for the three calls, signed with the instance certificate's key.
    expect(fake.requests.filter((r) => r.area === "auth")).toEqual([
      { area: "auth", method: "POST", path: "/auth/v1/x509", signed: true },
    ]);
  });

  it("CICD-12@cloud FR 4: the sign-in body names the algorithm of the fingerprint in its key id", async () => {
    const bodies: Record<string, unknown>[] = [];
    const kms = vault({
      fetch: async (request) => {
        if (new URL(request.url).pathname === "/auth/v1/x509")
          bodies.push((await request.clone().json()) as Record<string, unknown>);
        return globalThis.fetch(request);
      },
    });
    await kms.currentVersion();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!["fingerprintAlgorithm"]).toBe("SHA256");
  });

  it("ARC-06@beta FR 1: a wrap is bound to its space: another space does not unwrap it", async () => {
    const kms = vault();
    const wrapped = await kms.wrap(randomBytes(32), { space: SPACE });
    await expect(kms.unwrap(wrapped, { space: OTHER })).rejects.toMatchObject({ kind: "rejected" });
  });

  it("ARC-06@beta FR 1: a tampered wrap is refused", async () => {
    const kms = vault();
    const wrapped = await kms.wrap(randomBytes(32), { space: SPACE });
    const bytes = Buffer.from(wrapped.ciphertext);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    await expect(kms.unwrap({ ...wrapped, ciphertext: bytes }, { space: SPACE })).rejects.toMatchObject({
      kind: "rejected",
    });
  });

  it("ARC-06@beta FR 1: only 32-byte data keys are wrapped, and nothing is sent for another length", async () => {
    await expect(vault().wrap(randomBytes(16), { space: SPACE })).rejects.toThrow();
    expect(fake.requests).toEqual([]);
  });

  it("ARC-06@beta FR 1: the adapter sends only the fields the port declares (ARC-05 FR 5)", async () => {
    const kms = vault();
    const wrapped = await kms.wrap(randomBytes(32), { space: SPACE });
    await kms.unwrap(wrapped, { space: SPACE });
    const sent = fake.kmsBodies.map((b) => JSON.parse(b) as Record<string, unknown>);
    expect(sent).toHaveLength(2);
    for (const [body, op] of [
      [sent[0]!, KMS_PORT.operations.wrap],
      [sent[1]!, KMS_PORT.operations.unwrap],
    ] as const) {
      const request = new Request(`http://localhost/${op.path}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      expect(await outgoingFieldViolations(op, [request])).toEqual([]);
      expect(body["keyId"]).toBe(FAKE_KEY_ID);
    }
  });

  it("ARC-06@beta FR 1: a key that is not enabled is not used: the current version and wrapping are refused", async () => {
    fake.behaviour.keyState = "DISABLED";
    const kms = vault();
    await expect(kms.currentVersion()).rejects.toMatchObject({ kind: "invalid-response" });
    await expect(kms.wrap(randomBytes(32), { space: SPACE })).rejects.toMatchObject({
      kind: "invalid-response",
    });
  });

  it("ARC-06@beta FR 1: an answer that is not a 32-byte key is refused, not passed on", async () => {
    const kms = vault();
    const wrapped = await kms.wrap(randomBytes(32), { space: SPACE });
    fake.behaviour.plaintextBytes = 16;
    await expect(kms.unwrap(wrapped, { space: SPACE })).rejects.toMatchObject({ kind: "invalid-response" });
  });

  it("ARC-06@beta FR 1: a key id that is not a key OCID does not build the adapter", () => {
    expect(() => vault({ keyId: "master" })).toThrow();
  });
});

describe("ARC-06@beta FR 3, CICD-12@cloud FR 7: rotating the master key version", () => {
  it("ARC-06@beta FR 3: after a rotation new wraps use the new version, old wraps still unwrap, a retired version is refused", async () => {
    const kms = vault();
    const key = randomBytes(32);
    const old = await kms.wrap(key, { space: SPACE });
    const next = fake.rotate();
    expect(await kms.currentVersion()).toBe(next);
    const fresh = await kms.wrap(key, { space: SPACE });
    expect(fresh.masterKeyVersion).toBe(next);
    expect(old.masterKeyVersion).not.toBe(next);
    expect(Buffer.from(await kms.unwrap(old, { space: SPACE })).equals(key)).toBe(true);
    fake.retire(old.masterKeyVersion);
    await expect(kms.unwrap(old, { space: SPACE })).rejects.toMatchObject({ kind: "rejected" });
    expect(Buffer.from(await kms.unwrap(fresh, { space: SPACE })).equals(key)).toBe(true);
  });

  it("ARC-06@beta FR 3: a wrap read with another existing key version is refused (wrong key version)", async () => {
    const kms = vault();
    const wrapped = await kms.wrap(randomBytes(32), { space: SPACE });
    const other = fake.rotate();
    await expect(kms.unwrap({ ...wrapped, masterKeyVersion: other }, { space: SPACE })).rejects.toMatchObject(
      {
        kind: "rejected",
      },
    );
  });

  it("ARC-06@beta FR 3: a version that is not a key version OCID is refused without calling the vault", async () => {
    const kms = vault();
    const wrapped = await kms.wrap(randomBytes(32), { space: SPACE });
    const before = kmsCalls();
    for (const masterKeyVersion of [
      "local-1",
      "",
      "ocid1.keyversion.x/../y",
      `ocid1.keyversion.${"a".repeat(400)}`,
    ]) {
      await expect(kms.unwrap({ ...wrapped, masterKeyVersion }, { space: SPACE })).rejects.toMatchObject({
        kind: "rejected",
      });
    }
    await expect(
      kms.unwrap({ ...wrapped, ciphertext: new Uint8Array() }, { space: SPACE }),
    ).rejects.toMatchObject({
      kind: "rejected",
    });
    await expect(
      kms.unwrap({ ...wrapped, ciphertext: new Uint8Array(5000) }, { space: SPACE }),
    ).rejects.toMatchObject({
      kind: "rejected",
    });
    expect(kmsCalls()).toBe(before);
  });
});

describe("CICD-12@cloud FR 4: the server authenticates as its instance principal and fails closed", () => {
  it("CICD-12@cloud FR 4: a refused token exchange fails every operation closed and no vault request is sent", async () => {
    fake.behaviour.authStatus = 401;
    const kms = vault();
    await expect(kms.currentVersion()).rejects.toMatchObject({ kind: "rejected" });
    await expect(kms.wrap(randomBytes(32), { space: SPACE })).rejects.toMatchObject({ kind: "rejected" });
    await expect(
      kms.unwrap({ masterKeyVersion: fake.currentVersion(), ciphertext: randomBytes(40) }, { space: SPACE }),
    ).rejects.toMatchObject({ kind: "rejected" });
    expect(kmsCalls()).toBe(0);
  });

  it("CICD-12@cloud FR 4: a token service that is down is «unavailable», never a key", async () => {
    fake.behaviour.authStatus = 503;
    await expect(vault().wrap(randomBytes(32), { space: SPACE })).rejects.toMatchObject({
      kind: "unavailable",
    });
    expect(kmsCalls()).toBe(0);
  });

  it("CICD-12@cloud FR 4: a metadata service that cannot be reached is «unavailable»", async () => {
    fake.behaviour.imdsDown = true;
    await expect(vault().currentVersion()).rejects.toMatchObject({ kind: "unavailable" });
    expect(fake.requests.some((r) => r.area === "auth")).toBe(false);
  });

  it("CICD-12@cloud FR 4: an instance certificate that names no tenancy is refused", async () => {
    fake.behaviour.noTenancy = true;
    await expect(vault().currentVersion()).rejects.toMatchObject({ kind: "rejected" });
    expect(fake.requests.some((r) => r.area === "auth")).toBe(false);
  });

  it("CICD-12@cloud FR 4: a session token that is already expired is refused", async () => {
    fake.behaviour.tokenLifetimeSeconds = -10;
    await expect(vault().currentVersion()).rejects.toMatchObject({ kind: "rejected" });
    expect(kmsCalls()).toBe(0);
  });

  it("CICD-12@cloud FR 4: an answer of the metadata service past the size limit is refused", async () => {
    fake.behaviour.bigBody = true;
    await expect(vault().currentVersion()).rejects.toMatchObject({ kind: "rejected" });
  });

  it("CICD-12@cloud FR 4: a failure to cancel an oversized or refused answer does not hide the refusal", async () => {
    const stuck = (status: number, size: number) =>
      new Response(
        new ReadableStream({
          pull(c) {
            c.enqueue(new Uint8Array(size));
          },
          cancel() {
            throw new Error("cannot cancel");
          },
        }),
        { status },
      );
    const real = (r: Request) => globalThis.fetch(r);
    for (const [status, size] of [
      [200, 70 * 1024],
      [403, 10],
    ] as const) {
      const kms = vault({
        fetch: (r) =>
          r.url.includes("/imds/identity/cert.pem") ? Promise.resolve(stuck(status, size)) : real(r),
      });
      await expect(kms.currentVersion()).rejects.toBeInstanceOf(ProviderError);
    }
  });

  it("CICD-12@cloud FR 4: a vault that answers 401 drops the session: the next call exchanges the token again", async () => {
    const kms = vault();
    await kms.currentVersion();
    const before = fake.federations();
    fake.behaviour.kmsUnauthorized = 1;
    await expect(kms.currentVersion()).rejects.toMatchObject({ kind: "rejected" });
    await kms.currentVersion();
    expect(fake.federations()).toBe(before + 1);
  });

  it("CICD-12@cloud FR 4: the token is renewed before it expires, and concurrent calls share one exchange", async () => {
    fake.behaviour.tokenLifetimeSeconds = 3600;
    const kms = vault();
    const base = fake.federations();
    await Promise.all([kms.currentVersion(), kms.currentVersion(), kms.currentVersion()]);
    expect(fake.federations()).toBe(base + 1);
    fake.clock.now += 3600_000 - 4 * 60_000; // four minutes left: inside the renewal margin
    await kms.currentVersion();
    expect(fake.federations()).toBe(base + 2);
    await kms.currentVersion();
    expect(fake.federations()).toBe(base + 2);
  });

  it("CICD-12@cloud FR 4: a request that the vault answers slower than the time limit fails as a timeout", async () => {
    const kms = vault({ policy: { timeoutMs: 80, retry: { maxAttempts: 1 } } });
    fake.behaviour.delayMs = 400;
    await expect(kms.currentVersion()).rejects.toMatchObject({ kind: "timeout" });
  });

  it("CICD-12@cloud FR 4: a vault that answers 5xx is «unavailable»; other 4xx is «rejected»", async () => {
    const kms = vault();
    fake.behaviour.kmsStatus = 500;
    await expect(kms.currentVersion()).rejects.toMatchObject({ kind: "unavailable" });
    fake.behaviour.kmsStatus = 403;
    await expect(kms.currentVersion()).rejects.toMatchObject({ kind: "rejected" });
  });
});

describe("CICD-12@cloud FR 1: no secret reaches the logs or the errors", () => {
  it("CICD-12@cloud FR 1: keys, wraps, tokens and the instance key appear in no log event, error, console line or error text", async () => {
    const out: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void out.push(JSON.stringify(a))),
    );
    const writes = [vi.spyOn(process.stdout, "write"), vi.spyOn(process.stderr, "write")].map((s) =>
      s.mockImplementation((chunk: unknown) => {
        out.push(String(chunk));
        return true;
      }),
    );
    try {
      const key = randomBytes(32);
      const kms = vault();
      const wrapped = await kms.wrap(key, { space: SPACE });
      const failures: unknown[] = [];
      await kms.unwrap(wrapped, { space: OTHER }).catch((e) => failures.push(e));
      fake.behaviour.kmsStatus = 500;
      await kms.unwrap(wrapped, { space: SPACE }).catch((e) => failures.push(e));
      fake.behaviour.kmsStatus = 200;
      fake.behaviour.authStatus = 403;
      fake.clock.now += 2 * 3600_000;
      await vault()
        .wrap(key, { space: SPACE })
        .catch((e) => failures.push(e));
      expect(failures).toHaveLength(3);
      const everything = JSON.stringify([
        logged,
        out,
        failures.map((f) => [(f as Error).message, (f as Error).stack, Object.entries(f as object)]),
      ]);
      const secrets = [
        key.toString("base64"),
        key.toString("hex"),
        Buffer.from(wrapped.ciphertext).toString("base64"),
        Buffer.from(wrapped.ciphertext).toString("hex"),
        ...fake.secretStrings(),
        "BEGIN PRIVATE KEY",
        "Signature version",
      ];
      expect(logged.length).toBeGreaterThan(0); // failures were logged...
      for (const secret of secrets) expect(everything.includes(secret)).toBe(false); // ...without a secret
    } finally {
      for (const s of [...spies, ...writes]) s.mockRestore();
    }
  });

  it("CICD-12@cloud FR 1: the adapter's configuration holds the key's id and endpoints only — no credential", () => {
    const names = Object.keys(options());
    for (const name of names) expect(name).not.toMatch(/secret|password|token|apikey|private/i);
  });
});

describe("ARC-06@beta FR 1: the live KMS is chosen by configuration only in a deployed process", () => {
  it("ARC-06@beta FR 1: a deployed process in live mode gets the vault adapter", async () => {
    const kms = keyManagement("live", () => options(), { deployed: true });
    const wrapped = await kms.wrap(randomBytes(32), { space: SPACE });
    expect(wrapped.masterKeyVersion).toBe(fake.currentVersion());
  });

  it("ARC-06@beta FR 1: a deployed process that is not in live mode gets the fail-closed one, never the vault", async () => {
    const kms = keyManagement("test", noVault, { deployed: true });
    await expect(kms.wrap(randomBytes(32), { space: SPACE })).rejects.toMatchObject({ kind: "unavailable" });
    expect(fake.requests).toEqual([]);
  });

  it("ARC-06@beta FR 1: live mode outside a deployed process never reads the vault's settings or reaches it", async () => {
    const kms = keyManagement("live", noVault, { deployed: false });
    await expect(kms.currentVersion()).rejects.toMatchObject({ kind: "unavailable" });
    expect(() => keyManagement("live", noVault, { deployed: false, realData: true })).toThrow();
    expect(fake.requests).toEqual([]);
  });
});

afterEach(() => vi.restoreAllMocks());
