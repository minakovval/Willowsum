import { ProviderError } from "../errors.ts";
import { createProviderHttp, type FetchFn } from "../http.ts";
import { createProviderClient, type ProviderClient, type ProviderClientOptions } from "../provider-client.ts";
import { instancePrincipal, OciAuthError } from "./oci-instance-principal.ts";
import { signRequest } from "./oci-signing.ts";
import { checkDataKey, DATA_KEY_BYTES, KMS_PORT, type KeyManagement, type WrappedKey } from "./port.ts";

/**
 * Settings of the live KMS adapter (OCI Vault; ARC-06 FR 1, CICD-12 FR 4). The three identify the master key and the
 * vault's two endpoints; none of them is a secret, and there is no credential here: the server authenticates as its
 * instance principal. The rest is for tests (a fake cloud, a fixed clock); the process passes only the three.
 */
export interface LiveKmsOptions {
  /** OCID of the master key (`WS_KMS_KEY_ID`). */
  readonly keyId: string;
  /** The vault's crypto endpoint (`WS_KMS_CRYPTO_ENDPOINT`): encrypt and decrypt. */
  readonly cryptoEndpoint: string;
  /** The vault's management endpoint (`WS_KMS_MANAGEMENT_ENDPOINT`): the key's current version. */
  readonly managementEndpoint: string;
  readonly imdsBase?: string;
  readonly authBase?: (region: string) => string;
  readonly fetch?: FetchFn;
  readonly now?: () => Date;
  readonly policy?: ProviderClientOptions["policy"];
}

const PROVIDER = "key-management:oci-vault";
const KEY_ID_RE = /^ocid1\.key\.[A-Za-z0-9._-]{1,200}$/;
/** What a key version looks like; also the shape stored as `masterKeyVersion` (≤ 200 characters in the database). */
const VERSION_RE = /^ocid1\.keyversion\.[A-Za-z0-9._-]{1,170}$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_CIPHERTEXT_BYTES = 4096;
/** The answers are small JSON documents. */
const MAX_RESPONSE_BYTES = 64 * 1024;
const IMDS_BASE = "http://169.254.169.254/opc/v2";

const refusedBy = (op: string) => new ProviderError("rejected", KMS_PORT.name, op);
const invalid = (op: string) => new ProviderError("invalid-response", PROVIDER, op);

function object(body: unknown, op: string): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw invalid(op);
  return body as Record<string, unknown>;
}

function base64(value: unknown, op: string, maxBytes: number): Buffer {
  if (typeof value !== "string" || value === "" || !BASE64_RE.test(value) || value.length % 4 !== 0)
    throw invalid(op);
  const bytes = Buffer.from(value, "base64");
  if (bytes.length === 0 || bytes.length > maxBytes) throw invalid(op);
  return bytes;
}

/**
 * The live implementation: OCI Vault through its REST API with requests signed by the instance principal. Wraps pin the
 * key version they were made with (`keyVersionId`) and the version is stored beside the wrap, so after a rotation the
 * old wraps still open with their own version, a retired or wrong version is refused by the vault, and the daily
 * rewrap moves wraps to the current version (ARC-06 FR 3). Fails closed: any failure to authenticate, reach the
 * vault or read its answer is a `ProviderError` and never an empty or partial key. Nothing about keys, wraps,
 * tokens or answers is logged; errors name the operation and the kind of failure only.
 */
export function ociVaultKeyManagement(options: LiveKmsOptions): KeyManagement {
  if (!KEY_ID_RE.test(options.keyId)) throw new Error("The KMS key id is not a key OCID");
  const rawFetch: FetchFn = options.fetch ?? ((request) => globalThis.fetch(request));
  const now = options.now ?? (() => new Date());
  const principal = instancePrincipal({
    imdsBase: options.imdsBase ?? IMDS_BASE,
    authBase: options.authBase ?? ((region) => `https://auth.${region}.oraclecloud.com`),
    fetch: rawFetch,
    now,
    timeoutMs: options.policy?.timeoutMs ?? 10_000,
  });

  // The transport the provider HTTP layer uses: it signs, and turns an authentication failure into a status the layer
  // classifies (503 → «unavailable», retried; 401 → «rejected», not retried), so no error text travels.
  const signingFetch: FetchFn = async (request) => {
    let signed: Request;
    try {
      signed = await signRequest(request, await principal.signingKey(), now());
    } catch (error) {
      const transient = !(error instanceof OciAuthError) || error.transient;
      return new Response(null, { status: transient ? 503 : 401 });
    }
    const response = await rawFetch(signed);
    if (response.status === 401) principal.invalidate();
    return response;
  };

  const client: ProviderClient = createProviderClient({
    provider: PROVIDER,
    ...(options.policy !== undefined ? { policy: options.policy } : {}),
  });
  const http = (baseUrl: string) =>
    createProviderHttp({ baseUrl, client, fetch: signingFetch, maxBytes: MAX_RESPONSE_BYTES });
  const crypto = http(options.cryptoEndpoint);
  const management = http(options.managementEndpoint);
  const ops = KMS_PORT.operations;
  const { keyId } = options;

  const currentVersion = () =>
    management.getJson(ops.currentVersion, { keyId }, (body) => {
      const key = object(body, "currentVersion");
      const version = key["currentKeyVersion"];
      // The key must be the one asked for, enabled, with a version of the expected shape.
      if (key["id"] !== keyId || key["lifecycleState"] !== "ENABLED") throw invalid("currentVersion");
      if (typeof version !== "string" || !VERSION_RE.test(version)) throw invalid("currentVersion");
      return version;
    });

  return {
    currentVersion,
    async wrap(dataKey, context): Promise<WrappedKey> {
      checkDataKey(dataKey);
      const version = await currentVersion();
      const ciphertext = await crypto.postJson(
        ops.wrap,
        {},
        {
          keyId,
          keyVersionId: version,
          plaintext: Buffer.from(dataKey).toString("base64"),
          associatedData: { space: context.space },
        },
        (body) => base64(object(body, "wrap")["ciphertext"], "wrap", MAX_CIPHERTEXT_BYTES),
      );
      return { masterKeyVersion: version, ciphertext };
    },
    async unwrap(wrapped, context): Promise<Uint8Array> {
      if (!VERSION_RE.test(wrapped.masterKeyVersion) || wrapped.ciphertext.length === 0)
        throw refusedBy("unwrap");
      if (wrapped.ciphertext.length > MAX_CIPHERTEXT_BYTES) throw refusedBy("unwrap");
      return crypto.postJson(
        ops.unwrap,
        {},
        {
          keyId,
          keyVersionId: wrapped.masterKeyVersion,
          ciphertext: Buffer.from(wrapped.ciphertext).toString("base64"),
          associatedData: { space: context.space },
        },
        (body) => {
          const key = base64(object(body, "unwrap")["plaintext"], "unwrap", DATA_KEY_BYTES);
          if (key.length !== DATA_KEY_BYTES) throw invalid("unwrap");
          return key;
        },
      );
    },
  };
}

/**
 * The fail-closed implementation of a deployed process that was not given the live one (the configuration refuses
 * that, so this is the second lock, ARC-06 FR 1; security review of #141): every call is «unavailable», so no space
 * is created without a key and no sealed value is opened.
 */
export function unavailableKeyManagement(_options?: unknown): KeyManagement {
  void _options;
  const fail = (op: keyof typeof KMS_PORT.operations) => () =>
    Promise.reject(new ProviderError("unavailable", KMS_PORT.name, op));
  return { currentVersion: fail("currentVersion"), wrap: fail("wrap"), unwrap: fail("unwrap") };
}
