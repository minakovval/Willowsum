/**
 * The smoke test after a release switch (CICD-05@cloud FR 4): sign-in, Home, a new transaction in the test space and
 * the background job that follows it. Run by `scripts/smoke.ts` in the new image, against the new slot. It only uses
 * the smoke account of the test space (WS_SMOKE_EMAIL, WS_SMOKE_PASSWORD from smoke.env): a synthetic account with its
 * own synthetic accounts and nothing real. It prints step names and the HTTP status, never a password, a cookie or a
 * response body. The transaction it makes is deleted at the end.
 */
export interface SmokeOptions {
  readonly baseUrl: string;
  readonly email: string;
  readonly password: string;
  /** The release's commit (7 or more lower-case hex characters): `/health/live` must name a commit that starts with it. */
  readonly expectCommit?: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly log?: (line: string) => void;
}

/** The background job of a new transaction (its hand-off to the journal) is done within this time. */
export const JOB_WAIT_MS = 30_000;
const JOB_POLL_MS = 1_000;
const REQUEST_TIMEOUT_MS = 10_000;
const SMOKE_AMOUNT = "0.01";

class SmokeFailure extends Error {}

const object = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** Runs the four checks in order; resolves when all pass and throws `SmokeFailure`-like Error on the first failure. */
export async function runSmoke(options: SmokeOptions): Promise<void> {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = options.log ?? ((line) => console.log(line));
  const base = options.baseUrl.replace(/\/+$/, "");
  const cookies = new Map<string, string>();

  async function call(
    step: string,
    method: string,
    path: string,
    expected: number,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Record<string, unknown>> {
    const sent: Record<string, string> = { accept: "application/json", ...headers };
    if (cookies.size > 0) sent["cookie"] = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (body !== undefined) sent["content-type"] = "application/json";
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        headers: sent,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new SmokeFailure(`${step}: no answer from the new slot`);
    }
    for (const line of res.headers.getSetCookie?.() ?? []) {
      const [pair = ""] = line.split(";");
      const eq = pair.indexOf("=");
      if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    if (res.status !== expected) throw new SmokeFailure(`${step}: HTTP ${res.status}, expected ${expected}`);
    return object(await res.json().catch(() => ({})));
  }

  // 0. The version (CICD-05 FR4: the slot runs the release being released): `/health/live` names the build's commit.
  if (options.expectCommit !== undefined) {
    const live = await call("version", "GET", "/health/live", 200);
    const commit = live["commit"];
    if (typeof commit !== "string" || !commit.startsWith(options.expectCommit)) {
      throw new SmokeFailure("version: the slot runs another commit than the release");
    }
    log("smoke: version ok");
  }

  // 1. Sign-in: the session cookie is set.
  const signedIn = await call("sign-in", "POST", "/v1/sessions", 200, {
    email: options.email,
    password: options.password,
  });
  if (signedIn["status"] !== "signed-in" || cookies.size === 0) throw new SmokeFailure("sign-in: no session");
  log("smoke: sign-in ok");

  // 2. Home: «Гроші разом», the data Home opens with.
  const summary = await call("home", "GET", "/v1/accounts/summary", 200);
  if (!("moneyTogether" in summary)) throw new SmokeFailure("home: no totals in the answer");
  log("smoke: home ok");

  // 3. A new transaction on an open account of the test space (the first one the account sees).
  const list = await call("accounts", "GET", "/v1/accounts?includeClosed=false", 200);
  const accounts = Array.isArray(list["items"]) ? (list["items"] as unknown[]).map(object) : [];
  const account = accounts.find((a) => a["closedOn"] === null && Array.isArray(a["currencies"]));
  const wallet = account && object((account["currencies"] as unknown[])[0]);
  const currency = wallet && typeof wallet["currency"] === "string" ? wallet["currency"] : undefined;
  if (!account || typeof account["id"] !== "string" || !currency) {
    throw new SmokeFailure("record: the test space has no open account");
  }
  const accountId = account["id"];
  const balance = async (step: string): Promise<string> => {
    const one = await call(step, "GET", `/v1/accounts/${accountId}`, 200);
    const w = (Array.isArray(one["currencies"]) ? one["currencies"] : [])
      .map(object)
      .find((c) => c["currency"] === currency);
    // GET /v1/accounts/{accountId}: currencies[] = { currency, balance: { amount, currency }, … } (accountSchema).
    const amount = object(w?.["balance"])["amount"];
    if (typeof amount !== "string") throw new SmokeFailure(`${step}: no balance in ${currency}`);
    return amount;
  };
  const before = await balance("record");
  const created = await call(
    "record",
    "POST",
    "/v1/transactions",
    201,
    {
      accountId,
      amount: { amount: SMOKE_AMOUNT, currency },
      date: now().toISOString().slice(0, 10),
      description: "smoke test",
    },
    { "idempotency-key": crypto.randomUUID() },
  );
  const transactionId = created["id"];
  if (typeof transactionId !== "string") throw new SmokeFailure("record: no id in the answer");
  log("smoke: record ok");

  // 4. The background job: the hand-off of the new transaction to the journal changes the balance.
  let done = false;
  try {
    for (let waited = 0; waited <= JOB_WAIT_MS && !done; waited += JOB_POLL_MS) {
      if (waited > 0) await sleep(JOB_POLL_MS);
      done = (await balance("job")) !== before;
    }
  } finally {
    // The test record goes either way, so the test space does not fill up.
    await call("cleanup", "DELETE", `/v1/transactions/${transactionId}`, 200).catch((e: unknown) => {
      // Fixed texts only (step and HTTP status), never a body.
      log(`smoke: cleanup failed (${e instanceof SmokeFailure ? e.message : "no answer"})`);
    });
  }
  if (!done) throw new SmokeFailure(`job: the balance did not change within ${JOB_WAIT_MS / 1000} s`);
  log("smoke: job ok");

  await call("sign-out", "DELETE", "/v1/session", 200).catch(() => undefined);
}

export { SmokeFailure };
