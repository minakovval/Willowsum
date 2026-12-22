import { connect } from "node:net";
import {
  ScanFailure,
  type ScanFailureReason,
  type ScanVerdict,
  type VirusScanner,
} from "../../application/index.ts";
import { FILE_LIMITS } from "../../domain/index.ts";

/**
 * ClamAV on our own server (Q-115, owner 2026-12-22), over clamd's INSTREAM
 * command: the bytes go to the daemon in length-prefixed chunks and nothing is written to a shared disk. The daemon
 * listens on a Unix socket or a loopback/private TCP port — the content is not encrypted on the way. Its limits must
 * cover what the app takes (infra/local/compose.yaml): `StreamMaxLength` the largest file; `MaxFileSize`,
 * `PCREMaxFileSize` and the other per-part limits the largest unpacked part of a book; `MaxScanSize` the file plus all
 * its parts. clamd answers «OK» for a part over a per-part limit, whatever `AlertExceedsMax` says. `MaxScanTime` is
 * over this adapter's timeout: past it clamd answers «FOUND» for a clean file. Errors name no file and no content.
 */
export interface ClamdOptions {
  /** `host:port`, or the absolute path of clamd's Unix socket. */
  readonly address: string;
  /** The whole check, connection included. */
  readonly timeoutMs?: number;
  /** A larger file is not sent: it fails the check. */
  readonly maxBytes?: number;
}

/** A book of 512 MiB unpacked takes clamd 40–60 s on 4 cores, two at once about 70 s (measured, PR 2304). */
export const CLAMD_TIMEOUT_MS = 180_000;
const CHUNK_BYTES = 64 * 1024;
const ANSWER_MAX = 4096;

export function clamdScanner(options: ClamdOptions): VirusScanner {
  const timeoutMs = options.timeoutMs ?? CLAMD_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? FILE_LIMITS.fileBytes;
  const tcp = /^([^/]+):([0-9]{1,5})$/.exec(options.address);
  const target = tcp ? { host: tcp[1]!, port: Number(tcp[2]) } : { path: options.address };
  return {
    scan(bytes) {
      if (bytes.length > maxBytes)
        return Promise.reject(new ScanFailure("TooLarge", "clamd: the file is over the scan limit"));
      return new Promise<ScanVerdict>((resolve, reject) => {
        const socket = connect(target);
        let answer = "";
        let done = false;
        let connected = false;
        const settle = (end: () => void) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          socket.destroy();
          end();
        };
        const fail = (reason: ScanFailureReason, why: string) =>
          settle(() => reject(new ScanFailure(reason, `clamd: ${why}`)));
        const timer = setTimeout(() => fail("Timeout", "timed out"), timeoutMs);
        socket.setEncoding("latin1");
        socket.on("data", (data: string) => {
          answer += data;
          const end = answer.indexOf("\0");
          if (end < 0) {
            if (answer.length > ANSWER_MAX) fail("Answer", "an unexpected answer");
            return;
          }
          const line = answer.slice(0, end);
          if (line === "stream: OK") settle(() => resolve("clean"));
          else if (/^stream: [^\n]+ FOUND$/.test(line)) settle(() => resolve("infected"));
          else fail("Answer", "an unexpected answer");
        });
        // A write refused after the daemon answered still lets the answer in; without one, «close» fails the check.
        socket.on("error", () => undefined);
        socket.on("close", () =>
          connected
            ? fail("Closed", "the connection closed without an answer")
            : fail("Connect", "the connection failed"),
        );
        socket.on("connect", () => {
          connected = true;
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
