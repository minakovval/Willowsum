import { createHash } from "node:crypto";
import { ProviderError, type ProviderFailureKind } from "../errors.ts";
import { checkBaseUrl, readBodyText, type FetchFn } from "../http.ts";
import { instancePrincipal, OciAuthError } from "../kms/oci-instance-principal.ts";
import { signRequest } from "../kms/oci-signing.ts";
import { assertOutgoing } from "../outgoing.ts";
import { createProviderClient, type ProviderClientOptions } from "../provider-client.ts";
import { ERASURE_LOG_PORT, erasureLogRecord, type ErasureLog, type ErasureLogRecord } from "./port.ts";

/** A bucket that holds the log: its name and the region of its Object Storage endpoint. */
export interface ErasureLogBucket {
  readonly bucket: string;
  readonly region: string;
}

/**
 * Settings of the live log (`WS_ERASURE_LOG_NAMESPACE`, `_BUCKET`, `_REGION`; the optional pair
 * `WS_ERASURE_LOG_COPY_BUCKET`, `_COPY_REGION`). No secret among them: the server authenticates as its instance
 * principal. The rest is for tests (a fake cloud, a fixed clock).
 */
export interface LiveErasureLogOptions extends ErasureLogBucket {
  readonly namespace: string;
  /** A second bucket every record is written to as well (the other EU region, with the database copies: Q-065). */
  readonly copy?: ErasureLogBucket;
  readonly endpoint?: (region: string) => string;
  readonly imdsBase?: string;
  readonly authBase?: (region: string) => string;
  readonly fetch?: FetchFn;
  readonly now?: () => Date;
  readonly policy?: ProviderClientOptions["policy"];
}

export const ERASURE_LOG_REGION_PATTERN = /^[a-z]{2}-[a-z]+-[0-9]{1,2}$/;
export const ERASURE_LOG_NAMESPACE_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const ERASURE_LOG_BUCKET_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;

const PROVIDER = "erasure-log:oci-object-storage";
const IMDS_BASE = "http://169.254.169.254/opc/v2";
const PREFIX = "records/";
const GENESIS = "0".repeat(64);
/** A record holds ids and times only (at most 100 spaces): far below this. */
const MAX_RECORD_BYTES = 64 * 1024;
const MAX_LIST_BYTES = 1024 * 1024;
/** Attempts of an append that loses the race for a number (the API and the worker append to one log). */
export const APPEND_ATTEMPTS = 3;

type Op = keyof typeof ERASURE_LOG_PORT.operations;

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const objectName = (seq: number) => `${PREFIX}${String(seq).padStart(10, "0")}.json`;

interface Stored {
  readonly name: string;
  readonly body: string;
}

interface Chain {
  readonly records: ErasureLogRecord[];
  readonly objects: Stored[];
  readonly last: string;
}

/**
 * The live implementation: OCI Object Storage through its REST API, requests signed by the instance principal. One
 * object per record, `records/<seq>.json`, holding the same line as the local log (number, SHA-256 of the previous
 * body, record), created with `if-none-match: *` so that nothing is ever overwritten (the server holds no permission
 * to overwrite or delete either). Reading lists the prefix, reads each object in order and verifies the chain; bodies
 * already verified are kept in memory while their ETag is unchanged, so a changed object is read again and breaks the
 * chain. Every failure is a `ProviderError` naming the port and the operation only: no body, object name or account.
 */
export function ociErasureLog(options: LiveErasureLogOptions): ErasureLog {
  const targets = [options, ...(options.copy ? [options.copy] : [])];
  if (
    !ERASURE_LOG_NAMESPACE_PATTERN.test(options.namespace) ||
    targets.some(
      (t) => !ERASURE_LOG_BUCKET_PATTERN.test(t.bucket) || !ERASURE_LOG_REGION_PATTERN.test(t.region),
    )
  )
    throw new Error("The erasure log's settings are not valid");
  const endpoint = options.endpoint ?? ((region) => `https://objectstorage.${region}.oraclecloud.com`);
  const bucketUrl = (target: ErasureLogBucket) =>
    `${checkBaseUrl(endpoint(target.region)).href.replace(/\/$/, "")}/n/${options.namespace}/b/${target.bucket}/o`;
  const primary = bucketUrl(options);
  const copy = options.copy ? bucketUrl(options.copy) : undefined;

  const rawFetch: FetchFn = options.fetch ?? ((request) => globalThis.fetch(request));
  const now = options.now ?? (() => new Date());
  const principal = instancePrincipal({
    imdsBase: options.imdsBase ?? IMDS_BASE,
    authBase: options.authBase ?? ((region) => `https://auth.${region}.oraclecloud.com`),
    fetch: rawFetch,
    now,
    timeoutMs: options.policy?.timeoutMs ?? 10_000,
  });
  const client = createProviderClient({
    provider: PROVIDER,
    ...(options.policy !== undefined ? { policy: options.policy } : {}),
  });
  const failure = (kind: ProviderFailureKind, op: Op, cause?: string) =>
    new ProviderError(kind, PROVIDER, ERASURE_LOG_PORT.operations[op].name, cause);

  /** One signed request under the client's time limit; `conflict` is the 412 of a create that lost. */
  const send = (
    op: Op,
    url: string,
    init: { method: "GET" | "PUT"; body?: string; maxBytes: number },
  ): Promise<{ conflict: boolean; text: string }> =>
    client.call(ERASURE_LOG_PORT.operations[op], async (signal) => {
      let signed: Request;
      try {
        const request = new Request(url, {
          method: init.method,
          redirect: "manual",
          headers: {
            accept: "application/json",
            ...(init.body !== undefined ? { "content-type": "application/json", "if-none-match": "*" } : {}),
          },
          ...(init.body !== undefined ? { body: init.body } : {}),
          signal,
        });
        signed = await signRequest(request, await principal.signingKey(), now());
      } catch (error) {
        const transient = !(error instanceof OciAuthError) || error.transient;
        throw failure(transient ? "unavailable" : "rejected", op, "OciAuthError");
      }
      let response: Response;
      try {
        response = await rawFetch(signed);
      } catch (error) {
        throw failure("unavailable", op, error instanceof Error ? error.name : typeof error);
      }
      if (response.status === 401) principal.invalidate();
      const conflict = response.status === 412 && init.method === "PUT";
      if (conflict || !response.ok) {
        await response.body?.cancel();
        if (conflict) return { conflict, text: "" };
        const kind = response.status === 429 || response.status >= 500 ? "unavailable" : "rejected";
        throw failure(kind, op, `HTTP ${response.status}`);
      }
      try {
        return { conflict: false, text: await readBodyText(response, init.maxBytes) };
      } catch (error) {
        throw failure("invalid-response", op, error instanceof Error ? error.name : typeof error);
      }
    });

  const get = async (base: string, name: string) =>
    (
      await send("records", `${base}/${encodeURIComponent(name)}`, {
        method: "GET",
        maxBytes: MAX_RECORD_BYTES,
      })
    ).text;

  /** `false`: an object of that name exists already (nothing was written). */
  const create = async (base: string, name: string, body: string) =>
    !(
      await send("append", `${base}/${encodeURIComponent(name)}`, {
        method: "PUT",
        body,
        maxBytes: MAX_RECORD_BYTES,
      })
    ).conflict;

  /** Every object under the prefix, by name, over all pages. */
  async function list(base: string): Promise<{ name: string; etag: string }[]> {
    const found: { name: string; etag: string }[] = [];
    let start: string | undefined;
    for (;;) {
      const query = new URLSearchParams({ prefix: PREFIX, fields: "name,etag" });
      if (start !== undefined) query.set("start", start);
      const { text } = await send("records", `${base}?${query}`, { method: "GET", maxBytes: MAX_LIST_BYTES });
      let next: unknown;
      try {
        const page = JSON.parse(text) as { objects?: unknown; nextStartWith?: unknown };
        if (!Array.isArray(page.objects)) throw new Error();
        for (const object of page.objects as { name?: unknown; etag?: unknown }[]) {
          if (typeof object.name !== "string" || typeof object.etag !== "string") throw new Error();
          found.push({ name: object.name, etag: object.etag });
        }
        next = page.nextStartWith;
        // A page that does not move forward would never end.
        if (next !== undefined && next !== null && (typeof next !== "string" || next <= (start ?? "")))
          throw new Error();
      } catch {
        throw failure("invalid-response", "records", "BadListing");
      }
      if (typeof next !== "string") return found.sort((a, b) => (a.name < b.name ? -1 : 1));
      start = next;
    }
  }

  const verified = new Map<string, { etag: string; body: string }>();
  /** The longest chain this process has seen: a shorter one means objects were removed from its end. */
  let seen = 0;

  async function readChain(): Promise<Chain> {
    const floor = seen;
    const listed = await list(primary);
    const broken = () => failure("invalid-response", "records", "ChainBroken");
    if (listed.length < floor) throw broken();
    const records: ErasureLogRecord[] = [];
    const objects: Stored[] = [];
    let last = GENESIS;
    for (const [index, { name, etag }] of listed.entries()) {
      if (name !== objectName(index + 1)) throw broken();
      const cached = verified.get(name);
      const body = cached?.etag === etag ? cached.body : await get(primary, name);
      try {
        const line = JSON.parse(body) as { seq?: unknown; prev?: unknown; record?: unknown };
        if (line.seq !== index + 1 || line.prev !== last) throw new Error();
        records.push(erasureLogRecord.parse(line.record));
      } catch {
        throw broken();
      }
      verified.set(name, { etag, body });
      objects.push({ name, body });
      last = digest(body);
    }
    seen = Math.max(seen, listed.length);
    return { records, objects, last };
  }

  /**
   * Writes the new record to the copy, and before it every record the copy lacks (an earlier copy write that failed,
   * or a copy that was configured after the log had records).
   */
  async function writeCopy(base: string, earlier: readonly Stored[], added: Stored): Promise<void> {
    const present = new Set((await list(base)).map((o) => o.name));
    for (const { name, body } of [...earlier.filter((o) => !present.has(o.name)), added]) {
      if (await create(base, name, body)) continue;
      if ((await get(base, name)) !== body) throw failure("rejected", "append", "CopyDiffers");
    }
  }

  async function append(record: ErasureLogRecord): Promise<void> {
    const parsed = erasureLogRecord.safeParse(record);
    if (!parsed.success) throw failure("rejected", "append", "InvalidRecord");
    for (let attempt = 0; attempt < APPEND_ATTEMPTS; attempt += 1) {
      const chain = await readChain();
      const seq = chain.objects.length + 1;
      const line = { seq, prev: chain.last, record: parsed.data };
      assertOutgoing(PROVIDER, ERASURE_LOG_PORT.operations.append, line);
      const added = { name: objectName(seq), body: JSON.stringify(line) };
      if (!(await create(primary, added.name, added.body))) continue;
      seen = Math.max(seen, seq);
      if (copy !== undefined) await writeCopy(copy, chain.objects, added);
      return;
    }
    throw failure("unavailable", "append", "AppendConflict");
  }

  /** Callers see the port and the operation they asked for, never the adapter's inner step. */
  const guarded = async <T>(op: Op, run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      const known = error instanceof ProviderError;
      throw new ProviderError(
        known ? error.kind : "invalid-response",
        ERASURE_LOG_PORT.name,
        op,
        known ? error.causeName : undefined,
      );
    }
  };

  return {
    append: (record) => guarded("append", () => append(record)),
    records: () => guarded("records", async () => (await readChain()).records),
  };
}

/**
 * The fail-closed implementation of a process that was not given the live log's settings (a deployed process never
 * gets the local file): it records no erasure and therefore runs none — an erasure that a restore could undo is never
 * made.
 */
export function unavailableErasureLog(_options?: unknown): ErasureLog {
  void _options;
  const fail = (op: Op) => () => Promise.reject(new ProviderError("unavailable", ERASURE_LOG_PORT.name, op));
  return { append: fail("append"), records: fail("records") };
}
