import { createPrivateKey, generateKeyPairSync, X509Certificate, type KeyObject } from "node:crypto";
import { signRequest, type SigningKey } from "./oci-signing.ts";

/**
 * Instance-principal authentication (CICD-12 FR 4; infra/start-owner/access.tf): the server proves what it is with the
 * certificate its instance metadata service (IMDS) hands out, exchanges it for a short-lived session token of the
 * dynamic group, and signs the KMS requests with a session key made in memory. Nothing is stored: no API key, no
 * secret in the repository, the environment or a file; the token and the session key live in this process and are
 * renewed before the token expires. Every failure is an `OciAuthError`; its message never holds a response.
 */
export class OciAuthError extends Error {
  /** A try later may help (the metadata service or the token service was not reached, or answered 5xx / 429). */
  readonly transient: boolean;
  constructor(reason: string, transient: boolean) {
    super(`OCI instance principal: ${reason}`);
    this.name = "OciAuthError";
    this.transient = transient;
  }
}

export interface InstancePrincipalOptions {
  /** The metadata service's base URL: `http://169.254.169.254/opc/v2` in the cloud. */
  readonly imdsBase: string;
  /** The token service's base URL for a region (`https://auth.<region>.oraclecloud.com` in the cloud). */
  readonly authBase: (region: string) => string;
  readonly fetch: (input: Request) => Promise<Response>;
  readonly now: () => Date;
  /** Time limit of each call to the metadata and token services. */
  readonly timeoutMs: number;
}

export interface InstancePrincipal {
  /** The session signing key; asks the token service only when there is none or it is about to expire. */
  signingKey(): Promise<SigningKey>;
  /** Forget the session (the cloud refused it): the next request federates again. */
  invalidate(): void;
}

/** A token is renewed when less than this is left of its life. */
export const RENEW_BEFORE_MS = 5 * 60_000;
const MAX_BODY_BYTES = 64 * 1024;
const REGION_RE = /^[a-z]{2}-[a-z]+-[0-9]{1,2}$/;
const TOKEN_RE = /^[A-Za-z0-9._-]{20,8192}$/;

async function readLimited(response: Response): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new OciAuthError("response too large", false);
    }
    text += decoder.decode(value, { stream: true });
  }
}

function pemBody(pem: string): string {
  return pem.replace(/-----(BEGIN|END) [A-Z ]+-----/g, "").replace(/\s+/g, "");
}

/** `exp` (seconds) of a JWT session token; anything else about it is not read. */
function expiryMs(token: string): number {
  const parts = token.split(".");
  if (parts.length !== 3) throw new OciAuthError("session token has an unexpected shape", false);
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as { exp?: unknown };
    if (typeof payload.exp === "number" && Number.isFinite(payload.exp) && payload.exp > 0)
      return payload.exp * 1000;
  } catch {
    // falls through to the refusal below
  }
  throw new OciAuthError("session token has no expiry", false);
}

export function instancePrincipal(options: InstancePrincipalOptions): InstancePrincipal {
  let session: { readonly key: SigningKey; readonly expires: number } | undefined;
  let pending: Promise<SigningKey> | undefined;

  async function call(request: Request): Promise<string> {
    let response: Response;
    try {
      response = await options.fetch(request);
    } catch {
      throw new OciAuthError("service not reached", true);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new OciAuthError(
        `service answered ${response.status}`,
        response.status === 429 || response.status >= 500,
      );
    }
    try {
      return await readLimited(response);
    } catch (error) {
      if (error instanceof OciAuthError) throw error;
      throw new OciAuthError("response not read", true);
    }
  }

  const imds = (path: string) =>
    call(
      new Request(`${options.imdsBase.replace(/\/$/, "")}/${path}`, {
        headers: { authorization: "Bearer Oracle" },
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs),
      }),
    );

  async function federate(): Promise<SigningKey> {
    const [region, leafPem, leafKeyPem, intermediatePem] = [
      (await imds("instance/canonicalRegionName")).trim(),
      await imds("identity/cert.pem"),
      await imds("identity/key.pem"),
      await imds("identity/intermediate.pem"),
    ];
    if (!REGION_RE.test(region)) throw new OciAuthError("region of the instance is not valid", false);
    let leafKey: KeyObject;
    let tenancy: string | undefined;
    let fingerprint: string;
    try {
      leafKey = createPrivateKey(leafKeyPem);
      const cert = new X509Certificate(leafPem);
      fingerprint = cert.fingerprint256;
      tenancy = /(?:^|\n)OU=opc-tenant:([^\n]+)/.exec(cert.subject)?.[1];
    } catch {
      throw new OciAuthError("instance certificate or key is not usable", false);
    }
    if (tenancy === undefined) throw new OciAuthError("instance certificate names no tenancy", false);

    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const intermediates = (
      intermediatePem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? []
    ).map(pemBody);
    const body = JSON.stringify({
      certificate: pemBody(leafPem),
      publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
      intermediateCertificates: intermediates,
      // The key id below carries a SHA-256 fingerprint and the token service refuses the request (401) unless the
      // body says so.
      fingerprintAlgorithm: "SHA256",
    });
    const unsigned = new Request(`${options.authBase(region).replace(/\/$/, "")}/v1/x509`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    const signed = await signRequest(
      unsigned,
      { keyId: `${tenancy}/fed-x509-sha256/${fingerprint}`, privateKey: leafKey },
      options.now(),
    );
    let token: unknown;
    try {
      token = (JSON.parse(await call(signed)) as { token?: unknown }).token;
    } catch (error) {
      if (error instanceof OciAuthError) throw error;
      throw new OciAuthError("token answer is not JSON", false);
    }
    if (typeof token !== "string" || !TOKEN_RE.test(token))
      throw new OciAuthError("token answer has no token", false);
    const expires = expiryMs(token);
    if (expires <= options.now().getTime()) throw new OciAuthError("session token is already expired", false);
    session = { key: { keyId: `ST$${token}`, privateKey }, expires };
    return session.key;
  }

  return {
    async signingKey() {
      if (session !== undefined && session.expires - options.now().getTime() > RENEW_BEFORE_MS)
        return session.key;
      // One federation at a time: concurrent requests wait for the same answer.
      pending ??= federate().finally(() => {
        pending = undefined;
      });
      return pending;
    },
    invalidate() {
      session = undefined;
    },
  };
}
