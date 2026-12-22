import { connect } from "node:net";
import type { ScanVerdict, VirusScanner } from "../../application/index.ts";
import { FILE_LIMITS } from "../../domain/index.ts";

/**
 * ClamAV on the owner's own server (Q-115: its recommendation stands until the owner answers), over clamd's INSTREAM
 * command: the bytes go to the daemon in length-prefixed chunks and nothing is written to a shared disk. The daemon
 * listens on a Unix socket or a loopback/private TCP port — the content is not encrypted on the way. Its
 * `StreamMaxLength`, `MaxFileSize` and `MaxScanSize` must be at least the largest file, and `AlertExceedsMax yes`:
 * clamd otherwise answers «OK» for what it skipped. Errors name no file and no content.
 */
export interface ClamdOptions {
  /** `host:port`, or the absolute path of clamd's Unix socket. */
  readonly address: string;
  /** The whole check, connection included. */
  readonly timeoutMs?: number;
  /** A larger file is not sent: it fails the check. */
  readonly maxBytes?: number;
}

export const CLAMD_TIMEOUT_MS = 60_000;
const CHUNK_BYTES = 64 * 1024;
const ANSWER_MAX = 4096;

export function clamdScanner(options: ClamdOptions): VirusScanner {
  const timeoutMs = options.timeoutMs ?? CLAMD_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? FILE_LIMITS.fileBytes;
  const tcp = /^([^/]+):([0-9]{1,5})$/.exec(options.address);
  const target = tcp ? { host: tcp[1]!, port: Number(tcp[2]) } : { path: options.address };
  return {
    scan(bytes) {
      if (bytes.length > maxBytes) return Promise.reject(new Error("clamd: the file is over the scan limit"));
      return new Promise<ScanVerdict>((resolve, reject) => {
        const socket = connect(target);
        let answer = "";
        let done = false;
        const settle = (end: () => void) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          socket.destroy();
          end();
        };
        const fail = (why: string) => settle(() => reject(new Error(`clamd: ${why}`)));
        const timer = setTimeout(() => fail("timed out"), timeoutMs);
        socket.setEncoding("latin1");
        socket.on("data", (data: string) => {
          answer += data;
          const end = answer.indexOf("\0");
          if (end < 0) {
            if (answer.length > ANSWER_MAX) fail("an unexpected answer");
            return;
          }
          const line = answer.slice(0, end);
          if (line === "stream: OK") settle(() => resolve("clean"));
          else if (/^stream: [^\n]+ FOUND$/.test(line)) settle(() => resolve("infected"));
          else fail("an unexpected answer");
        });
        // A write refused after the daemon answered still lets the answer in; without one, «close» fails the check.
        socket.on("error", () => undefined);
        socket.on("close", () => fail("the connection closed without an answer"));
        socket.on("connect", () => {
          socket.write("zINSTREAM\0");
          for (let at = 0; at < bytes.length; at += CHUNK_BYTES) {
            const chunk = bytes.subarray(at, at + CHUNK_BYTES);
            const length = Buffer.alloc(4);
            length.writeUInt32BE(chunk.length);
            socket.write(length);
            socket.write(chunk);
          }
          socket.write(Buffer.alloc(4));
        });
      });
    },
  };
}
