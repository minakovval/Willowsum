import { createServer, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { ApiProblem } from "./problem.ts";
import { uploadInput } from "./upload.ts";

/**
 * Security follow-up of PR #817: a request body has a bounded time to arrive. An upload whose body goes quiet is
 * answered 408 and its resources are freed; a normal upload is not affected.
 */
const PART_HEAD = '--b\r\nContent-Disposition: form-data; name="files"; filename="a.csv"\r\n\r\n';

function chunked(data: string | Buffer): Buffer {
  const body = Buffer.from(data);
  return Buffer.concat([Buffer.from(`${body.length.toString(16)}\r\n`), body, Buffer.from("\r\n")]);
}

async function withServer<T>(
  idleMs: number,
  run: (port: number, seen: { stored: number; fileError?: unknown; server: Server }) => Promise<T>,
): Promise<T> {
  const seen: { stored: number; fileError?: unknown; server: Server } = { stored: 0 } as never;
  const server = createServer((req, res) => {
    void (async () => {
      try {
        const input = uploadInput(req, req.headers, { maxFiles: 5, maxBytes: 1024 * 1024, idleMs });
        for await (const part of input.files) {
          try {
            for await (const c of part.stream) seen.stored += c.length;
          } catch (error) {
            seen.fileError = error;
            throw error;
          }
        }
        res.writeHead(201).end();
      } catch (error) {
        res.writeHead(error instanceof ApiProblem && error.code === "REQUEST_TIMEOUT" ? 408 : 500).end();
      }
    })();
  });
  seen.server = server;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await run((server.address() as AddressInfo).port, seen);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const HEAD =
  "POST / HTTP/1.1\r\nHost: x\r\nContent-Type: multipart/form-data; boundary=b\r\nTransfer-Encoding: chunked\r\n\r\n";

describe("IMP-19@PoC FR 2: a request body has a deadline (follow-up of PR 817)", () => {
  it("IMP-19@PoC FR 2: a body that goes quiet is answered 408, its file stream fails and the connection is closed", async () => {
    await withServer(300, async (port, seen) => {
      const result = await new Promise<{ head: string; closed: boolean }>((resolve) => {
        const socket = connect(port, "127.0.0.1");
        let head = "";
        socket.on("data", (c) => (head += c.toString("latin1")));
        socket.on("error", () => undefined);
        socket.on("close", () => resolve({ head, closed: true }));
        socket.write(HEAD);
        socket.write(chunked(PART_HEAD + "a,b\r\n"));
        // Then nothing more: the body never ends.
      });
      expect(result.head.startsWith("HTTP/1.1 408")).toBe(true);
      expect(result.closed).toBe(true);
      expect(seen.fileError).toBeInstanceOf(ApiProblem);
      expect((seen.fileError as ApiProblem).code).toBe("REQUEST_TIMEOUT");
      expect(seen.stored).toBeLessThan(10);
      await new Promise((r) => setTimeout(r, 20));
      expect(await new Promise<number>((r) => seen.server.getConnections((_e, n) => r(n)))).toBe(0);
    });
  }, 15_000);

  it("IMP-19@PoC FR 2: a body that keeps arriving within the idle bound is not cut off", async () => {
    await withServer(400, async (port, seen) => {
      const head = await new Promise<string>((resolve) => {
        const socket = connect(port, "127.0.0.1");
        let out = "";
        socket.on("data", (c) => (out += c.toString("latin1")));
        socket.on("error", () => undefined);
        socket.on("close", () => resolve(out));
        socket.write(HEAD);
        socket.write(chunked(PART_HEAD));
        let sent = 0;
        const timer = setInterval(() => {
          sent += 1;
          socket.write(chunked("x,y\r\n"));
          if (sent === 5) {
            clearInterval(timer);
            socket.write(chunked("\r\n--b--\r\n"));
            socket.write("0\r\n\r\n");
            socket.end();
          }
        }, 150);
      });
      expect(head.startsWith("HTTP/1.1 201")).toBe(true);
      expect(seen.stored).toBe(5 * 5);
    });
  }, 15_000);

  it("IMP-19@PoC FR 2: a body the client keeps sending is not cut while the server is the slow side (backpressure)", async () => {
    // The consumer takes 1 s per chunk, longer than the idle bound (400 ms): the request stream is paused by
    // backpressure and nothing is read meanwhile, but the client is not the one that went quiet.
    const server = createServer((req, res) => {
      void (async () => {
        try {
          const input = uploadInput(req, req.headers, {
            maxFiles: 5,
            maxBytes: 4 * 1024 * 1024,
            idleMs: 400,
          });
          let read = 0;
          for await (const part of input.files)
            for await (const c of part.stream) {
              read += c.length;
              await new Promise((r) => setTimeout(r, 1000));
            }
          res.writeHead(201).end(String(read));
        } catch (error) {
          res.writeHead(error instanceof ApiProblem && error.code === "REQUEST_TIMEOUT" ? 408 : 500).end();
        }
      })();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const head = await new Promise<string>((resolve) => {
        const socket = connect(port, "127.0.0.1");
        let out = "";
        // The first line of the answer is enough; the client keeps its side open (no half-close) until then.
        socket.on("data", (c) => {
          out += c.toString("latin1");
          if (out.includes("\r\n")) resolve(out);
        });
        socket.on("error", () => undefined);
        socket.on("close", () => resolve(out));
        socket.write(HEAD);
        socket.write(chunked(PART_HEAD));
        socket.write(chunked("x".repeat(300 * 1024)));
        socket.write(chunked("\r\n--b--\r\n"));
        socket.write("0\r\n\r\n");
      });
      expect(head.startsWith("HTTP/1.1 201")).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 60_000);
});
