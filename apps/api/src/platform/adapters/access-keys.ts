/**
 * The public signing keys of Cloudflare Access (C9b; ACC-01, NFR-01): one GET of a public JSON document at
 * `https://<team domain>/cdn-cgi/access/certs`. Nothing about a request or a person is sent. Never follows a
 * redirect, has a time limit and a size limit; the global `fetch` (or an injected one in tests).
 */
export interface AccessJwk {
  readonly kid: string;
  readonly kty: string;
  readonly n?: string;
  readonly e?: string;
}

export type AccessKeySource = () => Promise<readonly AccessJwk[]>;

/** Most bytes of the key document read (the real one is about 1.5 KiB). */
export const ACCESS_KEYS_MAX_BYTES = 64 * 1024;
export const ACCESS_KEYS_TIMEOUT_MS = 5_000;

export function accessKeysUrl(teamDomain: string): string {
  return `https://${teamDomain}/cdn-cgi/access/certs`;
}

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error("Access key document is too large");
    }
    text += decoder.decode(value, { stream: true });
  }
}

export function fetchAccessKeys(
  teamDomain: string,
  fetchFn: (input: Request) => Promise<Response> = (r) => fetch(r),
): AccessKeySource {
  return async () => {
    const request = new Request(accessKeysUrl(teamDomain), {
      method: "GET",
      redirect: "error",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(ACCESS_KEYS_TIMEOUT_MS),
    });
    const response = await fetchFn(request);
    if (!response.ok) throw new Error(`Access key document: status ${response.status}`);
    const parsed: unknown = JSON.parse(await readCapped(response, ACCESS_KEYS_MAX_BYTES));
    const keys = (parsed as { keys?: unknown } | null)?.keys;
    if (!Array.isArray(keys)) throw new Error("Access key document has no keys");
    return keys.filter(
      (k): k is AccessJwk =>
        typeof k === "object" &&
        k !== null &&
        typeof (k as AccessJwk).kid === "string" &&
        (k as AccessJwk).kty === "RSA",
    );
  };
}
