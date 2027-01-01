import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  createVerify,
  randomBytes,
  X509Certificate,
  type KeyObject,
} from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A fake Oracle cloud for tests (no network, nothing real): the instance metadata service, the token service and
 * the vault's crypto and management endpoints and Object Storage (`/os/<region>`: create with `if-none-match`, get,
 * list) on one local port, under `/imds`, `/auth`, `/crypto`, `/mgmt`, `/os`. It
 * checks every signature the way the cloud does (the token request against the instance certificate's key, the
 * vault requests against the session key it registered), so a request signed wrongly is refused. The instance
 * certificate is made at run time with `openssl` into a temporary folder that is removed on close: no key is
 * committed. Names and ids are synthetic.
 */
export const FAKE_KEY_ID = "ocid1.key.test.synthetic-master";
const TENANCY = "tenancy-synthetic-test";

export interface FakeOci {
  readonly base: string;
  readonly keyId: string;
  /** What was received, in order: `imds`, `auth`, `kms` or `os` with the method, path and whether the signature held. */
  readonly requests: { area: string; method: string; path: string; signed: boolean }[];
  /** Object Storage: the objects by «region/namespace/bucket», then by name (tests read and tamper with them). */
  readonly buckets: Map<string, Map<string, { body: string; etag: string }>>;
  /** Behaviour switches of Object Storage; `failWith` answers a status for a request it matches. */
  readonly storage: {
    pageSize: number;
    failWith: ((request: { method: string; bucket: string; name: string }) => number | undefined) | undefined;
    /** Runs before a create is applied (to lose a race on purpose). */
    beforePut: ((bucket: string, name: string) => void) | undefined;
  };
  /** The raw bodies and headers of the vault requests (to look for secrets in what is stored or logged). */
  readonly kmsBodies: string[];
  readonly secretStrings: () => string[];
  readonly versions: string[];
  currentVersion(): string;
  /** A new key version becomes current (a rotation in the vault); returns its id. */
  rotate(): string;
  /** The vault stops decrypting with a version (disabled or scheduled for deletion). */
  retire(version: string): void;
  federations(): number;
  /** Behaviour switches. */
  readonly behaviour: {
    authStatus: number;
    kmsStatus: number;
    imdsDown: boolean;
    tokenLifetimeSeconds: number;
    delayMs: number;
    keyState: string;
    plaintextBytes: number | undefined;
    noTenancy: boolean;
    bigBody: boolean;
    /** The vault answers 401 to the next N vault requests. */
    kmsUnauthorized: number;
  };
  clock: { now: number };
  close(): Promise<void>;
}

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString("base64url");
}

function parseAuthorization(
  header: string | undefined,
): { headers: string[]; keyId: string; signature: string } | undefined {
  const m =
    /^Signature version="1",headers="([^"]+)",keyId="([^"]+)",algorithm="rsa-sha256",signature="([A-Za-z0-9+/=]+)"$/.exec(
      header ?? "",
    );
  return m ? { headers: m[1]!.split(" "), keyId: m[2]!, signature: m[3]! } : undefined;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export async function startFakeOci(): Promise<FakeOci> {
  const dir = mkdtempSync(join(tmpdir(), "ws-fake-oci-"));
  const run = (args: string[]) => execFileSync("openssl", args, { stdio: "pipe" });
  const subject = (tenancy: boolean) =>
    tenancy ? `/OU=opc-tenant:${TENANCY}/CN=instance-synthetic` : "/CN=instance-synthetic";
  const make = (name: string, tenancy: boolean) => {
    run([
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-subj",
      subject(tenancy),
      "-days",
      "2",
      "-keyout",
      join(dir, `${name}.key`),
      "-out",
      join(dir, `${name}.pem`),
    ]);
    return {
      cert: readFileSync(join(dir, `${name}.pem`), "utf8"),
      key: readFileSync(join(dir, `${name}.key`), "utf8"),
    };
  };
  const leaf = make("leaf", true);
  const bare = make("bare", false);
  const intermediate = make("intermediate", true);
  rmSync(dir, { recursive: true, force: true });
  const leafPublic = createPublicKey(leaf.cert);
  const fingerprint = new X509Certificate(leaf.cert).fingerprint256;

  const clock = { now: Date.UTC(2026, 11, 11, 12, 0, 0) };
  const behaviour: FakeOci["behaviour"] = {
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
  };
  const versions: string[] = [];
  const keys = new Map<string, Buffer>();
  const retired = new Set<string>();
  const sessions = new Map<string, KeyObject>();
  const requests: FakeOci["requests"] = [];
  const buckets: FakeOci["buckets"] = new Map();
  const storage: FakeOci["storage"] = { pageSize: 1000, failWith: undefined, beforePut: undefined };
  let etags = 0;
  const kmsBodies: string[] = [];
  let federated = 0;
  const addVersion = () => {
    const id = `ocid1.keyversion.test.synthetic-v${versions.length + 1}`;
    versions.push(id);
    keys.set(id, randomBytes(32));
    return id;
  };
  addVersion();

  function verify(
    req: IncomingMessage,
    body: string,
    publicKey: KeyObject,
    expectedKeyId: (id: string) => boolean,
  ): boolean {
    const auth = parseAuthorization(req.headers["authorization"]);
    if (!auth || !expectedKeyId(auth.keyId)) return false;
    const post = req.method === "POST" || req.method === "PUT";
    const wanted = [
      "(request-target)",
      "host",
      "date",
      ...(post ? ["x-content-sha256", "content-type", "content-length"] : []),
    ];
    if (auth.headers.join(" ") !== wanted.join(" ")) return false;
    if (post && req.headers["x-content-sha256"] !== createHash("sha256").update(body).digest("base64"))
      return false;
    if (post && req.headers["content-length"] !== String(Buffer.byteLength(body))) return false;
    const text = auth.headers
      .map((h) =>
        h === "(request-target)"
          ? `(request-target): ${req.method!.toLowerCase()} ${req.url}`
          : `${h}: ${req.headers[h]}`,
      )
      .join("\n");
    return createVerify("RSA-SHA256").update(text).verify(publicKey, auth.signature, "base64");
  }

  const send = (res: ServerResponse, status: number, body?: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      if (behaviour.delayMs > 0) await new Promise((r) => setTimeout(r, behaviour.delayMs));
      const url = req.url ?? "";
      if (url.startsWith("/imds/")) {
        requests.push({ area: "imds", method: req.method!, path: url, signed: false });
        if (behaviour.imdsDown) return void res.destroy();
        if (req.headers["authorization"] !== "Bearer Oracle") return send(res, 404);
        const answers: Record<string, string> = {
          "/imds/instance/canonicalRegionName": "eu-test-1",
          "/imds/identity/cert.pem": behaviour.noTenancy ? bare.cert : leaf.cert,
          "/imds/identity/key.pem": behaviour.noTenancy ? bare.key : leaf.key,
          "/imds/identity/intermediate.pem": intermediate.cert,
        };
        const answer = answers[url];
        if (answer === undefined) return send(res, 404);
        if (behaviour.bigBody && url.endsWith("cert.pem")) return send(res, 200, "x".repeat(70 * 1024));
        res.writeHead(200, { "content-type": "text/plain" });
        return void res.end(answer);
      }
      if (url === "/auth/v1/x509" && req.method === "POST") {
        const signed = verify(
          req,
          body,
          leafPublic,
          (id) => id === `${TENANCY}/fed-x509-sha256/${fingerprint}`,
        );
        requests.push({ area: "auth", method: "POST", path: url, signed });
        if (behaviour.authStatus !== 200) return send(res, behaviour.authStatus);
        if (!signed) return send(res, 401);
        const parsed = JSON.parse(body) as {
          fingerprintAlgorithm?: string;
          publicKey?: string;
          certificate?: string;
          intermediateCertificates?: string[];
        };
        // The key id names a SHA-256 fingerprint; as Oracle, refuse a request that does not say so.
        if (parsed.fingerprintAlgorithm !== "SHA256") return send(res, 401);
        if (
          typeof parsed.publicKey !== "string" ||
          typeof parsed.certificate !== "string" ||
          !Array.isArray(parsed.intermediateCertificates)
        )
          return send(res, 400);
        const session = createPublicKey({
          key: Buffer.from(parsed.publicKey, "base64"),
          format: "der",
          type: "spki",
        });
        federated += 1;
        const exp = Math.floor(clock.now / 1000) + behaviour.tokenLifetimeSeconds;
        const token = `${b64url('{"alg":"RS256"}')}.${b64url(JSON.stringify({ exp, n: federated }))}.${b64url(randomBytes(24))}`;
        sessions.set(`ST$${token}`, session);
        return send(res, 200, { token });
      }
      if (url.startsWith("/crypto/") || url.startsWith("/mgmt/")) {
        const auth = parseAuthorization(req.headers["authorization"]);
        const session = auth ? sessions.get(auth.keyId) : undefined;
        const signed = session !== undefined && verify(req, body, session, (id) => sessions.has(id));
        requests.push({ area: "kms", method: req.method!, path: url, signed });
        if (body !== "") kmsBodies.push(body);
        if (behaviour.kmsUnauthorized > 0) {
          behaviour.kmsUnauthorized -= 1;
          return send(res, 401);
        }
        if (!signed) return send(res, 401);
        if (behaviour.kmsStatus !== 200) return send(res, behaviour.kmsStatus);
        return kms(url, body, res);
      }
      if (url.startsWith("/os/")) {
        const auth = parseAuthorization(req.headers["authorization"]);
        const session = auth ? sessions.get(auth.keyId) : undefined;
        const signed = session !== undefined && verify(req, body, session, (id) => sessions.has(id));
        requests.push({ area: "os", method: req.method!, path: url, signed });
        if (!signed) return send(res, 401);
        return objectStorage(req, url, body, res);
      }
      send(res, 404);
    })().catch(() => send(res, 500));
  });

  function objectStorage(req: IncomingMessage, url: string, body: string, res: ServerResponse) {
    const parsed = new URL(url, "http://fake.invalid");
    const m = /^\/os\/([^/]+)\/n\/([^/]+)\/b\/([^/]+)\/o(?:\/([^/]+))?$/.exec(parsed.pathname);
    if (!m) return send(res, 404);
    const key = `${m[1]}/${m[2]}/${m[3]}`;
    const name = m[4] === undefined ? "" : decodeURIComponent(m[4]);
    const forced = storage.failWith?.({ method: req.method!, bucket: m[3]!, name });
    if (forced !== undefined) return send(res, forced, { message: `synthetic refusal of ${name}` });
    const objects = buckets.get(key) ?? new Map<string, { body: string; etag: string }>();
    buckets.set(key, objects);
    if (req.method === "PUT" && name !== "") {
      storage.beforePut?.(m[3]!, name);
      // The server may only create: an overwrite without the condition would be refused by the policy.
      if (req.headers["if-none-match"] !== "*") return send(res, 403);
      if (objects.has(name)) return send(res, 412, { code: "IfNoneMatchFailed" });
      objects.set(name, { body, etag: `etag-${++etags}` });
      return send(res, 200);
    }
    if (req.method === "GET" && name !== "") {
      const object = objects.get(name);
      return object ? send(res, 200, object.body) : send(res, 404);
    }
    if (req.method === "GET") {
      const prefix = parsed.searchParams.get("prefix") ?? "";
      const start = parsed.searchParams.get("start") ?? "";
      const names = [...objects.keys()].filter((n) => n.startsWith(prefix) && n >= start).sort();
      const page = names.slice(0, storage.pageSize);
      const next = names[storage.pageSize];
      return send(res, 200, {
        objects: page.map((n) => ({ name: n, etag: objects.get(n)!.etag })),
        ...(next !== undefined ? { nextStartWith: next } : {}),
      });
    }
    return send(res, 405);
  }

  function kms(url: string, body: string, res: ServerResponse) {
    if (url === `/mgmt/20180608/keys/${FAKE_KEY_ID}`)
      return send(res, 200, {
        id: FAKE_KEY_ID,
        lifecycleState: behaviour.keyState,
        currentKeyVersion: versions[versions.length - 1],
      });
    const { keyId, keyVersionId, plaintext, ciphertext, associatedData } = JSON.parse(body) as {
      keyId?: string;
      keyVersionId?: string;
      plaintext?: string;
      ciphertext?: string;
      associatedData?: Record<string, string>;
    };
    if (
      keyId !== FAKE_KEY_ID ||
      typeof keyVersionId !== "string" ||
      !keys.has(keyVersionId) ||
      retired.has(keyVersionId)
    )
      return send(res, 404);
    const aad = Buffer.from(JSON.stringify(associatedData ?? {}));
    const index = versions.indexOf(keyVersionId);
    if (url === "/crypto/20180608/encrypt") {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", keys.get(keyVersionId)!, iv);
      cipher.setAAD(aad);
      const sealed = Buffer.concat([cipher.update(Buffer.from(plaintext ?? "", "base64")), cipher.final()]);
      return send(res, 200, {
        ciphertext: Buffer.concat([Buffer.from([index]), iv, cipher.getAuthTag(), sealed]).toString("base64"),
      });
    }
    if (url === "/crypto/20180608/decrypt") {
      const raw = Buffer.from(ciphertext ?? "", "base64");
      // The ciphertext names the version that made it; a request naming another one is refused (as the cloud does).
      if (raw.length < 30 || raw[0] !== index) return send(res, 400);
      try {
        const decipher = createDecipheriv("aes-256-gcm", keys.get(keyVersionId)!, raw.subarray(1, 13));
        decipher.setAAD(aad);
        decipher.setAuthTag(raw.subarray(13, 29));
        const key = Buffer.concat([decipher.update(raw.subarray(29)), decipher.final()]);
        const out = behaviour.plaintextBytes === undefined ? key : randomBytes(behaviour.plaintextBytes);
        return send(res, 200, { plaintext: out.toString("base64") });
      } catch {
        return send(res, 400);
      }
    }
    return send(res, 404);
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    base: `http://127.0.0.1:${port}`,
    keyId: FAKE_KEY_ID,
    requests,
    buckets,
    storage,
    kmsBodies,
    secretStrings: () => [
      leaf.key,
      ...[...keys.values()].map((k) => k.toString("base64")),
      ...sessions.keys(),
    ],
    versions,
    currentVersion: () => versions[versions.length - 1]!,
    rotate: addVersion,
    retire: (version) => void retired.add(version),
    federations: () => federated,
    behaviour,
    clock,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
