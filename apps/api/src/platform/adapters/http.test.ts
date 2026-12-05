import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OutgoingFieldError, ProviderError } from "./errors.ts";
import { DEFAULT_RESPONSE_MAX_BYTES, checkBaseUrl, createProviderHttp } from "./http.ts";
import { outgoingFieldViolations, requestFields } from "./outgoing.ts";
import { defineProviderPort } from "./port.ts";
import { createProviderClient } from "./provider-client.ts";
import { jsonResponse, recordingFetch } from "./testing.ts";

const PORT = defineProviderPort("prices", {
  quote: { idempotent: true, fields: ["symbol"], path: "quote" },
  history: { idempotent: true, fields: ["symbol", "day"], path: "history/{day}" },
});
const OP = PORT.operations.quote;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup(answer: (r: Request) => Response | Promise<Response>) {
  const recorder = recordingFetch(answer);
  const client = createProviderClient({ provider: "prices:http", random: () => 0 });
  const http = createProviderHttp({ baseUrl: "https://prices.test/api", client, fetch: recorder.fetch });
  return { recorder, client, http };
}

describe("ARC-05: HTTP transport of working adapters", () => {
  it("sends a GET with the declared query, passes the call's signal and returns the JSON body", async () => {
    const { recorder, http } = setup(() => jsonResponse({ price: "1.5" }));
    await expect(http.getJson(OP, { symbol: "XAU" })).resolves.toEqual({ price: "1.5" });
    expect(recorder.requests.map((r) => r.url)).toEqual(["https://prices.test/api/quote?symbol=XAU"]);
  });

  it("ARC-05 FR 5: refuses an undeclared field before any request is made, and never counts it", async () => {
    const { recorder, http, client } = setup(() => jsonResponse({}));
    for (let i = 0; i < 6; i += 1)
      await expect(http.getJson(OP, { symbol: "XAU", account: "123" })).rejects.toBeInstanceOf(
        OutgoingFieldError,
      );
    expect(recorder.requests).toEqual([]);
    expect(client.breakerState()).toBe("closed");
  });

  it("ARC-05 FR 5: data in the path only through the operation's template, whose placeholders are declared fields", async () => {
    const { recorder, http } = setup(() => jsonResponse({}));
    await http.getJson(PORT.operations.history, { symbol: "XAU", day: "2026-11-06" });
    expect(recorder.requests.map((r) => r.url)).toEqual([
      "https://prices.test/api/history/2026-11-06?symbol=XAU",
    ]);
    expect(await outgoingFieldViolations(PORT.operations.history, recorder.requests)).toEqual([]);
    // A request whose path does not follow the template is reported.
    const other = new Request("https://prices.test/api/history/2026-11-06/owner/jane?symbol=XAU");
    expect(await outgoingFieldViolations(PORT.operations.history, [other])).toEqual(["<undeclared path>"]);
    expect(await requestFields(recorder.requests[0]!, PORT.operations.history)).toEqual(["symbol", "day"]);
    expect(() =>
      defineProviderPort("prices", { q: { idempotent: true, fields: ["symbol"], path: "x/{owner}" } }),
    ).toThrow(/not a declared field/);
  });

  it("ARC-05 FR 3: a transport failure (connection refused, DNS) is «unavailable» without its message", async () => {
    const { http, recorder } = setup(() => {
      throw new TypeError("fetch failed for https://x.test/?email=someone@example.com");
    });
    const result = http.getJson(OP, { symbol: "XAU" }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    const error = (await result) as ProviderError;
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe("unavailable");
    expect(error.causeName).toBe("TypeError");
    expect(error.message).not.toContain("someone@example.com");
    expect(recorder.requests).toHaveLength(3);
  });

  it("ARC-05 FR 3: an answer refused by `parse` is «invalid-response» and counts towards the breaker", async () => {
    const { http, client, recorder } = setup(() => jsonResponse({ unexpected: true }));
    const parse = (body: unknown) => {
      if (!(body as { price?: string }).price) throw new Error("shape");
      return body;
    };
    for (let i = 0; i < 5; i += 1)
      await expect(http.getJson(OP, { symbol: "XAU" }, parse)).rejects.toMatchObject({
        kind: "invalid-response",
      });
    expect(client.breakerState()).toBe("open");
    await expect(http.getJson(OP, { symbol: "XAU" }, parse)).rejects.toMatchObject({ kind: "circuit-open" });
    expect(recorder.requests).toHaveLength(5);
  });

  it("ARC-05 FR 3: 5xx and 429 are retried as «unavailable»; another 4xx is «rejected» and not retried", async () => {
    let calls = 0;
    const flaky = setup(() =>
      ++calls < 3 ? new Response("", { status: calls === 1 ? 503 : 429 }) : jsonResponse({ ok: 1 }),
    );
    const result = flaky.http.getJson(OP, { symbol: "XAU" });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(result).resolves.toEqual({ ok: 1 });
    expect(calls).toBe(3);

    const refused = setup(() => new Response("no", { status: 404 }));
    await expect(refused.http.getJson(OP, { symbol: "XAU" })).rejects.toMatchObject({
      kind: "rejected",
    });
    expect(refused.recorder.requests).toHaveLength(1);
  });

  it("a body that is not JSON is «invalid-response»", async () => {
    const { http } = setup(() => new Response("<html>", { status: 200 }));
    await expect(http.getJson(OP, { symbol: "XAU" })).rejects.toMatchObject({
      kind: "invalid-response",
    });
  });

  it("ARC-05 FR 3: a hanging provider is cut off at 10 s through the request's AbortSignal", async () => {
    let signal: AbortSignal | null = null;
    const { http } = setup(
      (request) =>
        new Promise<Response>(() => {
          signal = request.signal;
        }),
    );
    const result = http.getJson(OP, { symbol: "XAU" }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((signal as AbortSignal | null)?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await result).toMatchObject({ kind: "timeout" });
  });

  it("the base URL is https (plain http only for localhost)", () => {
    expect(checkBaseUrl("https://x.test").href).toBe("https://x.test/");
    expect(checkBaseUrl("http://localhost:8080").href).toBe("http://localhost:8080/");
    expect(() => checkBaseUrl("http://x.test")).toThrow(/https/);
    expect(() => checkBaseUrl("not a url")).toThrow(/not a URL/);
    expect(() => checkBaseUrl("https://x.test/?key=1")).toThrow(/query/);
    expect(() => checkBaseUrl("https://user:pw@x.test/")).toThrow(/credentials/);
  });
});

describe("ARC-05 FR 5: POST with a JSON body (ACC-01: mail and CAPTCHA adapters)", () => {
  const POST_PORT = defineProviderPort("notes", {
    create: { idempotent: false, fields: ["title", "book"], path: "books/{book}/notes" },
  });

  it("fills only path placeholders from pathValues, sends the body as JSON, checks every field first", async () => {
    const { recorder, http } = setup(() => jsonResponse({ id: "n1" }));
    const op = POST_PORT.operations.create;
    expect(await http.postJson(op, { book: "b1" }, { title: "Synthetic" })).toEqual({ id: "n1" });
    const request = recorder.requests[0]!;
    expect(request.method).toBe("POST");
    expect(request.url).toBe("https://prices.test/api/books/b1/notes");
    expect(await request.clone().json()).toEqual({ title: "Synthetic" });
    await expect(
      http.postJson(op, { book: "b1" }, { title: "x", email: "nobody@example.test" }),
    ).rejects.toThrow(OutgoingFieldError);
    // A path value that is not a placeholder would land in the query: refused, nothing sent.
    await expect(http.postJson(op, { book: "b1", title: "x" }, {})).rejects.toThrow(/body, not in the query/);
    expect(recorder.requests).toHaveLength(1);
  });

  it("a write is not retried after a failure", async () => {
    const { recorder, http } = setup(() => new Response("", { status: 503 }));
    const error = await http
      .postJson(POST_PORT.operations.create, { book: "b1" }, { title: "x" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(recorder.requests).toHaveLength(1);
  });
});

/**
 * A body streamed in chunks of `chunk` bytes (the last one shorter) up to `total` bytes. It records how many
 * bytes the reader pulled and whether the stream was cancelled.
 */
function streamedBody(total: number, chunk: number, fill = 0x20) {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= total) {
        controller.close();
        return;
      }
      const size = Math.min(chunk, total - state.pulled);
      state.pulled += size;
      controller.enqueue(new Uint8Array(size).fill(fill));
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { state, stream };
}

/** `{"a":"xxx…"}` of exactly `total` bytes as a stream of `chunk`-byte pieces. */
function jsonOfSize(total: number, chunk: number) {
  const text = `{"a":"${"x".repeat(total - 8)}"}`;
  const bytes = new TextEncoder().encode(text);
  expect(bytes.byteLength).toBe(total);
  const state = { cancelled: false };
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + chunk));
      offset += chunk;
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { state, stream, text };
}

function setupWithLimit(answer: (r: Request) => Response | Promise<Response>, maxBytes?: number) {
  const recorder = recordingFetch(answer);
  const client = createProviderClient({ provider: "prices:http", random: () => 0 });
  const http = createProviderHttp({
    baseUrl: "https://prices.test/api",
    client,
    fetch: recorder.fetch,
    ...(maxBytes !== undefined ? { maxBytes } : {}),
  });
  return { recorder, client, http };
}

describe("ARC-05: response size limit of outgoing HTTP calls", () => {
  const MiB = 1024 * 1024;
  const PORT_POST = defineProviderPort("mail", {
    send: { idempotent: false, fields: ["to"], path: "send" },
  });

  it("the default limit is 1 MiB", () => {
    expect(DEFAULT_RESPONSE_MAX_BYTES).toBe(MiB);
  });

  it("a streamed 2 MiB body is «invalid-response», the stream is cancelled and not read to the end", async () => {
    const { state, stream } = streamedBody(2 * MiB, 64 * 1024);
    const { http, recorder } = setupWithLimit(() => new Response(stream, { status: 200 }));
    const error = await http.getJson(OP, { symbol: "XAU" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: "invalid-response", causeName: "ResponseTooLarge" });
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThan(2 * MiB);
    // Not retried: the answer arrived, it is the wrong shape.
    expect(recorder.requests).toHaveLength(1);
  });

  it("getText is bounded the same way", async () => {
    const { state, stream } = streamedBody(2 * MiB, 64 * 1024);
    const { http } = setupWithLimit(() => new Response(stream, { status: 200 }));
    await expect(http.getText(OP, { symbol: "XAU" }, (t) => t)).rejects.toMatchObject({
      kind: "invalid-response",
      causeName: "ResponseTooLarge",
    });
    expect(state.cancelled).toBe(true);
  });

  it("an oversized body counts towards the breaker like any other «invalid-response»", async () => {
    const { http, client } = setupWithLimit(() => new Response(streamedBody(4096, 1024).stream), 1024);
    for (let i = 0; i < 5; i += 1)
      await expect(http.getJson(OP, { symbol: "XAU" })).rejects.toMatchObject({ kind: "invalid-response" });
    expect(client.breakerState()).toBe("open");
  });

  it("a streamed body under the limit still parses (JSON and text)", async () => {
    const json = jsonOfSize(512 * 1024, 64 * 1024);
    const { http } = setupWithLimit(() => new Response(json.stream, { status: 200 }));
    const body = await http.getJson(OP, { symbol: "XAU" });
    expect(body).toEqual(JSON.parse(json.text));
    expect(json.state.cancelled).toBe(false);

    const text = jsonOfSize(1000, 100);
    const t = setupWithLimit(() => new Response(text.stream, { status: 200 }));
    await expect(t.http.getText(OP, { symbol: "XAU" }, (s) => s)).resolves.toBe(text.text);
  });

  it("multi-byte UTF-8 split across chunks is decoded as `response.text()` would", async () => {
    const text = `{"name":"Гривня ${"ї".repeat(100)}"}`;
    const bytes = new TextEncoder().encode(text);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // Odd chunk size: every Cyrillic letter (2 bytes) is split at some boundary.
        for (let i = 0; i < bytes.byteLength; i += 7) controller.enqueue(bytes.slice(i, i + 7));
        controller.close();
      },
    });
    const { http } = setupWithLimit(() => new Response(stream, { status: 200 }));
    await expect(http.getText(OP, { symbol: "XAU" }, (s) => s)).resolves.toBe(text);
  });

  it("a body of exactly the limit passes; one byte more is «invalid-response»", async () => {
    const limit = 4096;
    const exact = jsonOfSize(limit, 1000);
    const atLimit = setupWithLimit(() => new Response(exact.stream, { status: 200 }), limit);
    await expect(atLimit.http.getJson(OP, { symbol: "XAU" })).resolves.toEqual(JSON.parse(exact.text));

    const over = jsonOfSize(limit + 1, 1000);
    const overLimit = setupWithLimit(() => new Response(over.stream, { status: 200 }), limit);
    await expect(overLimit.http.getJson(OP, { symbol: "XAU" })).rejects.toMatchObject({
      kind: "invalid-response",
      causeName: "ResponseTooLarge",
    });
    // (The byte past the limit is in the last chunk, so the stream may already be closed: cancelling is checked
    // with the 2 MiB body above.)

    // The same boundary with a body that is not streamed (a plain string answer).
    const plain = setupWithLimit(() => jsonResponse({ a: "x".repeat(limit - 8) }), limit);
    await expect(plain.http.getJson(OP, { symbol: "XAU" })).resolves.toEqual({ a: "x".repeat(limit - 8) });
    const plainOver = setupWithLimit(() => jsonResponse({ a: "x".repeat(limit - 7) }), limit);
    await expect(plainOver.http.getJson(OP, { symbol: "XAU" })).rejects.toMatchObject({
      kind: "invalid-response",
    });
  });

  it("a port may raise its own limit", async () => {
    const json = jsonOfSize(2 * MiB, 256 * 1024);
    const { http } = setupWithLimit(() => new Response(json.stream, { status: 200 }), 3 * MiB);
    await expect(http.getJson(OP, { symbol: "XAU" })).resolves.toEqual(JSON.parse(json.text));
  });

  it("a POST answer is bounded too", async () => {
    const { state, stream } = streamedBody(8192, 1024);
    const { http } = setupWithLimit(() => new Response(stream, { status: 200 }), 2048);
    await expect(http.postJson(PORT_POST.operations.send, {}, { to: "a" })).rejects.toMatchObject({
      kind: "invalid-response",
      causeName: "ResponseTooLarge",
    });
    expect(state.cancelled).toBe(true);
  });

  it("an empty body is read as empty text (and is not JSON)", async () => {
    const { http } = setupWithLimit(() => new Response(null, { status: 200 }));
    await expect(http.getText(OP, { symbol: "XAU" }, (s) => s)).resolves.toBe("");
    await expect(http.getJson(OP, { symbol: "XAU" })).rejects.toMatchObject({ kind: "invalid-response" });
  });

  it("a stream that fails mid-body is «invalid-response» with the failure's class name", async () => {
    let sent = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(new TextEncoder().encode('{"a":'));
          return;
        }
        controller.error(new TypeError("connection reset for someone@example.com"));
      },
    });
    const { http } = setupWithLimit(() => new Response(stream, { status: 200 }));
    const error = (await http.getJson(OP, { symbol: "XAU" }).catch((e: unknown) => e)) as ProviderError;
    expect(error).toMatchObject({ kind: "invalid-response", causeName: "TypeError" });
    expect(error.message).not.toContain("someone@example.com");
  });

  it("a cancel that fails while refusing an oversized body still ends as «invalid-response»", async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(1024));
      },
      cancel() {
        throw new RangeError("cancel failed");
      },
    });
    const { http } = setupWithLimit(() => new Response(stream, { status: 200 }), 2048);
    await expect(http.getJson(OP, { symbol: "XAU" })).rejects.toMatchObject({
      kind: "invalid-response",
      causeName: "ResponseTooLarge",
    });
  });

  it("a limit that is not a positive whole number of bytes is refused when the port is built", () => {
    const client = createProviderClient({ provider: "prices:http", random: () => 0 });
    for (const maxBytes of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => createProviderHttp({ baseUrl: "https://prices.test", client, maxBytes })).toThrow(
        /maxBytes/,
      );
  });
});
