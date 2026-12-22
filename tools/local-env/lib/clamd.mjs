// The local virus checker (service `clamav` of infra/local/compose.yaml; IMP-19@import FR 6). Only what the tool needs:
// is clamd ready, a scan for the smoke test, and the address `pnpm local:dev` hands to the API. Nothing here relaxes
// the check: while clamd does not answer, the API refuses every upload.
import net from 'node:net';

export const CLAMD_LOADING =
  'ClamAV is not ready: it is still loading its virus databases (a minute or two; longer on the first run). ' +
  'File uploads are refused until it is ready. Check with `pnpm local:status`.';

/** Sends one z-command (and, for INSTREAM, the bytes); resolves with clamd's answer line. */
function command(port, name, bytes, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let answer = '';
    const timer = setTimeout(() => socket.destroy(new Error('clamd timeout')), timeoutMs);
    socket.setEncoding('latin1');
    socket.on('connect', () => {
      socket.write(`z${name}\0`);
      if (!bytes) return;
      const length = Buffer.alloc(4);
      length.writeUInt32BE(bytes.length);
      socket.write(length);
      socket.write(bytes);
      socket.write(Buffer.alloc(4));
    });
    socket.on('data', (data) => {
      answer += data;
      const end = answer.indexOf('\0');
      if (end < 0) return;
      clearTimeout(timer);
      socket.destroy();
      resolve(answer.slice(0, end));
    });
    socket.on('error', reject);
    socket.on('close', () => {
      clearTimeout(timer);
      reject(new Error('clamd closed the connection without an answer'));
    });
  });
}

/** True only when clamd answers PING: the port alone is open before the databases are loaded. */
export async function clamdReady(port, timeoutMs = 3000) {
  try {
    return (await command(port, 'PING', undefined, timeoutMs)) === 'PONG';
  } catch {
    return false;
  }
}

export const clamdScan = (port, bytes) => command(port, 'INSTREAM', bytes, 60_000);

/** Asks until clamd is ready or `waitMs` passed. */
export async function waitForClamd(port, waitMs, { ready = clamdReady, intervalMs = 2000 } = {}) {
  const until = Date.now() + waitMs;
  for (;;) {
    if (await ready(port)) return true;
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** The environment `pnpm local:dev` adds for the API: nothing when the person already chose a checker. */
export function localDevScannerEnv(env, values) {
  if (env.WS_CLAMD_ADDRESS || env.WS_FILE_SCANNER) return {};
  return { WS_CLAMD_ADDRESS: `127.0.0.1:${values.WS_LOCAL_CLAMD_PORT}` };
}
