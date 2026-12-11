// Non-blocking: kills the mutants S3, S5, S6, P1, P2, P6, P7, L1, L8 that the PR's suite let survive; passes on the head.
import { createVerify, generateKeyPairSync, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startFakeOci, type FakeOci } from "./fake-oci.ts";
import { ociVaultKeyManagement, type LiveKmsOptions } from "./index.ts";
import { signRequest } from "./oci-signing.ts";

/**
 * Security review of PR #1519: tests that kill the mutants the PR's own suite let survive — the signed request-target
 * with a query, the `date` from the injected clock, no redirect followed by any call (IMDS, token service, vault), the
 * region from the metadata service checked before it builds the token host, the token's shape checked before it goes
 * into a header, the metadata answer's size limit, and the key id and version shape of the vault's key answer.
 */
const SPACE = "6f1c2a52-6d0e-4c43-9a43-1f0f5d2b9a10";
let fake: FakeOci;
beforeAll(async () => {
  fake = await startFakeOci();
}, 60_000);
afterAll(async () => {
  await fake.close();
});
beforeEach(() => {
  fake.requests.length = 0;
});

type Hook = (request: Request) => Promise<Response | undefined> | Response | undefined;
function setup(hook: Hook = () => undefined, extra: Partial<LiveKmsOptions> = {}) {
  const seen: Request[] = [];
  const regions: string[] = [];
  const kms = ociVaultKeyManagement({
    keyId: fake.keyId,
    cryptoEndpoint: `${fake.base}/crypto`,
    managementEndpoint: `${fake.base}/mgmt`,
    imdsBase: `${fake.base}/imds`,
    authBase: (region) => {
      regions.push(region);
      return `${fake.base}/auth`;
    },
    now: () => new Date(fake.clock.now),
    policy: { timeoutMs: 2000, retry: { maxAttempts: 1 } },
    fetch: async (request) => {
      seen.push(request);
      return (await hook(request)) ?? globalThis.fetch(request);
    },
    ...extra,
  });
  return { kms, seen, regions };
}
const path = (r: Request) => new URL(r.url).pathname;

describe("sec1519: request signing", () => {
  it("sec1519: the request-target holds the query, and the signature verifies over it", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const signed = await signRequest(
      new Request("https://vault.example.test/20180608/keys/k?limit=1"),
      { keyId: "synthetic", privateKey },
      new Date(Date.UTC(2026, 0, 1)),
    );
    const text = [
      "(request-target): get /20180608/keys/k?limit=1",
      "host: vault.example.test",
      `date: ${new Date(Date.UTC(2026, 0, 1)).toUTCString()}`,
    ].join("\n");
    const signature = /signature="([^"]+)"/.exec(signed.headers.get("authorization") ?? "")?.[1] ?? "";
    expect(createVerify("RSA-SHA256").update(text).verify(publicKey, signature, "base64")).toBe(true);
  });

  it("sec1519: every signed request carries the injected clock's date", async () => {
    const { kms, seen } = setup();
    await kms.wrap(randomBytes(32), { space: SPACE });
    const signed = seen.filter((r) => r.headers.has("authorization") && !path(r).startsWith("/imds/"));
    expect(signed.length).toBeGreaterThan(0);
    for (const r of signed) expect(r.headers.get("date")).toBe(new Date(fake.clock.now).toUTCString());
  });

  it("sec1519: no call — metadata, token exchange or vault — follows a redirect", async () => {
    const { kms, seen } = setup();
    await kms.wrap(randomBytes(32), { space: SPACE });
    expect(new Set(seen.map((r) => path(r).split("/")[1]))).toEqual(
      new Set(["imds", "auth", "mgmt", "crypto"]),
    );
    for (const r of seen) expect(r.redirect, path(r)).toBe("manual");
  });
});

describe("sec1519: what the metadata and token services answer is checked before use", () => {
  it("sec1519: a region that is not a region name never builds the token service's host", async () => {
    const { kms, regions } = setup((r) =>
      path(r).endsWith("/canonicalRegionName")
        ? new Response("eu-test-1.attacker.example.test/x#")
        : undefined,
    );
    await expect(kms.currentVersion()).rejects.toMatchObject({ kind: "rejected" });
    expect(regions).toEqual([]);
  });

  it("sec1519: a token that could break out of the authorization header is refused and nothing reaches the vault", async () => {
    const { kms, seen } = setup(async (r) => {
      if (path(r) !== "/auth/v1/x509") return undefined;
      const { token } = (await (await globalThis.fetch(r)).json()) as { token: string };
      return Response.json({ token: `${token}",keyId="other` });
    });
    await expect(kms.currentVersion()).rejects.toMatchObject({ kind: "rejected" });
    expect(seen.filter((r) => path(r).startsWith("/mgmt/"))).toEqual([]);
  });

  it("sec1519: an endless metadata answer is cut at the limit, not read to the end", async () => {
    let pulled = 0;
    const { kms } = setup((r) => {
      if (!path(r).endsWith("/canonicalRegionName")) return undefined;
      const chunk = new Uint8Array(16 * 1024).fill(0x61);
      return new Response(
        new ReadableStream({
          pull(controller) {
            pulled += chunk.byteLength;
            if (pulled > 8 * 1024 * 1024) controller.close();
            else controller.enqueue(chunk);
          },
        }),
      );
    });
    await expect(kms.currentVersion()).rejects.toMatchObject({ kind: "rejected" });
    expect(pulled).toBeLessThan(1024 * 1024);
  });
});

describe("sec1519: the vault's key answer", () => {
  const rewrite = (change: (key: Record<string, unknown>) => void) => async (r: Request) => {
    if (!path(r).startsWith("/mgmt/")) return undefined;
    const key = (await (await globalThis.fetch(r)).json()) as Record<string, unknown>;
    change(key);
    return Response.json(key);
  };

  it("sec1519: an answer about another key is refused", async () => {
    const { kms } = setup(rewrite((k) => void (k["id"] = "ocid1.key.test.synthetic-other")));
    await expect(kms.currentVersion()).rejects.toMatchObject({ kind: "invalid-response" });
    await expect(kms.wrap(randomBytes(32), { space: SPACE })).rejects.toMatchObject({
      kind: "invalid-response",
    });
  });

  it("sec1519: a current version that is not a key version OCID is refused and never used to wrap", async () => {
    const { kms, seen } = setup(rewrite((k) => void (k["currentKeyVersion"] = "not-a-key-version")));
    await expect(kms.wrap(randomBytes(32), { space: SPACE })).rejects.toMatchObject({
      kind: "invalid-response",
    });
    expect(seen.filter((r) => path(r).startsWith("/crypto/"))).toEqual([]);
  });
});
