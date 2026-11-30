import pg from "pg";
/** A source of «this space has new work»: `null` means any space may have (a lost connection). */
export interface Wakeups {
  subscribe(listener: (householdId: string | null) => void): () => void;
}

/** The PostgreSQL channel a queue write notifies (outbox.ts): the payload is the space's id and nothing else. */
export const WAKE_CHANNEL = "ws_queue_wake";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RECONNECT_MS = 1_000;
/** A connection that does not open in this time is dropped and tried again; the idle connection is kept alive. */
const CONNECT_TIMEOUT_MS = 5_000;
const KEEP_ALIVE_MS = 10_000;

/**
 * Wake-ups for the worker over LISTEN/NOTIFY (ARC-04): every event or job written in a transaction notifies the
 * channel when it commits, so the worker serves that space at once instead of waiting for a pass over all spaces
 * (a pass costs queries in proportion to modules × spaces). A notification is only a hint: it carries no data, a lost
 * one is made up by the worker's sweep over all spaces, and a connection that dropped asks for a sweep when it returns.
 * One connection, kept open and reopened after an error.
 */
export function pgWakeups(config: pg.ClientConfig): Wakeups & { close(): Promise<void> } {
  const listeners = new Set<(householdId: string | null) => void>();
  let client: pg.Client | undefined;
  let connecting: pg.Client | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tell = (householdId: string | null) => {
    for (const listener of listeners) listener(householdId);
  };

  const connect = async (): Promise<void> => {
    if (closed) return;
    const next = new pg.Client({
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      keepAlive: true,
      keepAliveInitialDelayMillis: KEEP_ALIVE_MS,
      ...config,
    });
    connecting = next;
    let lost = false;
    const reconnect = () => {
      if (lost) return;
      lost = true;
      if (client === next) client = undefined;
      if (connecting === next) connecting = undefined;
      next.removeAllListeners();
      next.on("error", () => undefined);
      void next.end().catch(() => undefined);
      if (closed) return;
      timer = setTimeout(() => void connect(), RECONNECT_MS);
    };
    next.on("error", reconnect);
    next.on("end", reconnect);
    next.on("notification", (message) => {
      const id = message.payload ?? "";
      tell(UUID_RE.test(id) ? id : null);
    });
    try {
      await next.connect();
      await next.query(`LISTEN ${WAKE_CHANNEL}`);
      connecting = undefined;
      if (closed) {
        // close() came while this connection was opening: it must not stay open.
        await next.end().catch(() => undefined);
        return;
      }
      client = next;
      tell(null); // anything may have been written while no connection listened
    } catch {
      reconnect();
    }
  };
  void connect();

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async close() {
      closed = true;
      if (timer) clearTimeout(timer);
      const last = client;
      const opening = connecting;
      client = undefined;
      connecting = undefined;
      await last?.end().catch(() => undefined);
      await opening?.end().catch(() => undefined);
    },
  };
}
