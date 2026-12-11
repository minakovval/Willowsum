import { createHash, createSign, type KeyObject } from "node:crypto";

/**
 * Request signing of the OCI REST API (HTTP Signature, draft-cavage, `rsa-sha256`; ARC-06 FR 1, CICD-12 FR 4), written
 * here instead of pulling the OCI SDK in: the adapter makes three calls, and the SDK would add a large dependency
 * tree to the process that holds every space's master-key access. Signed headers: `(request-target)`, `host`, `date`;
 * for a request with a body also `x-content-sha256`, `content-type` and `content-length`. The key id is the
 * principal's («ST$token» for an instance principal's session). Nothing here logs or returns the key.
 */
export interface SigningKey {
  readonly keyId: string;
  readonly privateKey: KeyObject;
}

const BODY_HEADERS = ["x-content-sha256", "content-type", "content-length"] as const;

/** A copy of the request with `date` and (for a body) the digest and length headers, and the `authorization` header. */
export async function signRequest(request: Request, key: SigningKey, now: Date): Promise<Request> {
  const url = new URL(request.url);
  const hasBody = request.method === "POST" || request.method === "PUT";
  const body = hasBody ? await request.clone().text() : undefined;
  const headers = new Headers(request.headers);
  headers.delete("authorization");
  headers.set("date", now.toUTCString());
  if (body !== undefined) {
    headers.set("x-content-sha256", createHash("sha256").update(body, "utf8").digest("base64"));
    headers.set("content-length", String(Buffer.byteLength(body, "utf8")));
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
  }
  const names = ["(request-target)", "host", "date", ...(body !== undefined ? BODY_HEADERS : [])];
  const lines = names.map((name) => {
    if (name === "(request-target)")
      return `(request-target): ${request.method.toLowerCase()} ${url.pathname}${url.search}`;
    if (name === "host") return `host: ${url.host}`;
    return `${name}: ${headers.get(name)}`;
  });
  const signature = createSign("RSA-SHA256").update(lines.join("\n"), "utf8").sign(key.privateKey, "base64");
  headers.set(
    "authorization",
    `Signature version="1",headers="${names.join(" ")}",keyId="${key.keyId}",algorithm="rsa-sha256",signature="${signature}"`,
  );
  return new Request(request.url, {
    method: request.method,
    headers,
    redirect: "manual",
    signal: request.signal,
    ...(body !== undefined ? { body } : {}),
  });
}
