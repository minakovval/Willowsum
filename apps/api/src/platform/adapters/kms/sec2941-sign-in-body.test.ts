import { createPublicKey, X509Certificate } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startFakeOci, type FakeOci } from "./fake-oci.ts";
import { instancePrincipal, OciAuthError } from "./oci-instance-principal.ts";

/** Security review of #2941: the token request holds public material only, and its refusal tells nothing of it. */
let fake: FakeOci;
let sent: Request[];

beforeAll(async () => {
  fake = await startFakeOci();
});
afterAll(async () => {
  await fake.close();
});
beforeEach(() => {
  fake.behaviour.authStatus = 200;
  sent = [];
});

const principal = () =>
  instancePrincipal({
    imdsBase: `${fake.base}/imds`,
    authBase: () => `${fake.base}/auth`,
    now: () => new Date(fake.clock.now),
    timeoutMs: 2000,
    fetch: async (request) => {
      if (new URL(request.url).pathname === "/auth/v1/x509") sent.push(request.clone());
      return globalThis.fetch(request);
    },
  });

describe("CICD-12@cloud FR 4: the instance principal's sign-in gives no key away", () => {
  it("sec2941: the body holds the certificates, the session public key and the algorithm, nothing else", async () => {
    await principal().signingKey();
    expect(sent).toHaveLength(1);
    const body = (await sent[0]!.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      "certificate",
      "fingerprintAlgorithm",
      "intermediateCertificates",
      "publicKey",
    ]);
    // Each value parses as public material: a private key in its place would not.
    const der = (value: unknown) => Buffer.from(String(value), "base64");
    expect(() => new X509Certificate(der(body["certificate"]))).not.toThrow();
    for (const extra of body["intermediateCertificates"] as unknown[])
      expect(() => new X509Certificate(der(extra))).not.toThrow();
    expect(() => createPublicKey({ key: der(body["publicKey"]), format: "der", type: "spki" })).not.toThrow();
  });

  it("sec2941: a refused sign-in names the status only, not the request", async () => {
    fake.behaviour.authStatus = 401;
    const error = await principal()
      .signingKey()
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(OciAuthError);
    expect((error as OciAuthError).message).toBe("OCI instance principal: service answered 401");
    expect((error as OciAuthError).transient).toBe(false);
    expect((error as OciAuthError).cause).toBeUndefined();
  });
});
