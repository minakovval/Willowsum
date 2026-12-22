import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import {
  argon2Hasher,
  createIdentityServices,
  createSessionRevocation,
} from "../src/modules/identity/index.ts";
import { syntheticCaptchaVerifier, SYNTHETIC_CAPTCHA_PASS } from "../src/platform/adapters/captcha/index.ts";
import { syntheticMailSender } from "../src/platform/adapters/mail/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { fakeFlags } from "./http.ts";
import {
  apiDir,
  householdSpaces,
  realModules,
  setupRealModules,
  type RealModulesDatabase,
} from "./real-modules.ts";
import { syntheticBreachedPasswords } from "../src/platform/adapters/password-breach/index.ts";

/**
 * NFR-16@cloud FR 10: the operator's command `src/end-sessions.ts` as a process, with the processes' own configuration
 * and module roles, over sessions made through the real API.
 */
const run = promisify(execFile);
const WEB = "http://localhost:5173";
const PASSWORD = "synthetic lower case words";
const WRONG_PASSWORD = "a-wrong-synthetic-database-password";

let db: RealModulesDatabase;
let app: ReturnType<typeof buildServer>;
const mail = syntheticMailSender();
const pending: Promise<void>[] = [];
const flush = async () => {
  while (pending.length) await Promise.all(pending.splice(0));
};
let seq = 0;

function request(method: "GET" | "POST" | "DELETE", url: string, body?: unknown, cookie?: string) {
  return app.inject({
    method,
    url,
    remoteAddress: `192.0.2.${(++seq % 250) + 1}`,
    headers: {
      origin: WEB,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

async function account(label: string): Promise<string> {
  const email = `nfr16-${label}.${++seq}@example.test`;
  await request("POST", "/v1/registrations", {
    name: "Олена Відновлена",
    email,
    password: PASSWORD,
    captchaToken: SYNTHETIC_CAPTCHA_PASS,
  });
  await flush();
  const letter = mail.sent.filter((m) => m.to === email).at(-1)!;
  const token = /\/verify\?token=([A-Za-z0-9_-]{43})/.exec(letter.text)![1]!;
  await request("POST", "/v1/email-confirmations", { token });
  return email;
}

/** Signs in; returns the session cookie. */
async function signIn(email: string): Promise<string> {
  const res = await request("POST", "/v1/sessions", { email, password: PASSWORD });
  expect(res.statusCode).toBe(200);
  await flush();
  return String(res.headers["set-cookie"]).split(";")[0]!;
}

function env(): NodeJS.ProcessEnv {
  const url = new URL(db.url);
  const password = new URL(db.context.connectionString!).password;
  return {
    PATH: process.env["PATH"],
    WS_DB_HOST: url.hostname,
    WS_DB_PORT: url.port || "5432",
    WS_DB_NAME: url.pathname.slice(1),
    WS_DB_SSL: "false",
    WS_DB_PROBE_PASSWORD: password,
    WS_DB_CONTEXT_PASSWORD: password,
    ...Object.fromEntries(
      realModules.map((m) => [`WS_DB_PASSWORD_${m.replaceAll("-", "_").toUpperCase()}`, password]),
    ),
  };
}

const command = (overrides: NodeJS.ProcessEnv = {}, args: string[] = []) =>
  run(process.execPath, [path.join(apiDir, "src/end-sessions.ts"), ...args], {
    cwd: apiDir,
    env: { ...env(), ...overrides },
  });

interface Session {
  id: string;
  account_id: string;
  ended_at: Date | null;
  end_reason: string | null;
}
const sessions = async () =>
  (
    await db.owner.query<Session>(
      `SELECT id, account_id, ended_at, end_reason FROM identity.sessions ORDER BY created_at, id`,
    )
  ).rows;
const open = async () => (await sessions()).filter((s) => s.ended_at === null);

/** Every journal entry of a session's end, over all spaces. */
async function ends() {
  const { rows } = await db.owner.query<{ changes: { field: string; after: string | null }[] }>(
    `SELECT changes FROM audit.entries WHERE entity_type = 'identity.sign-in'`,
  );
  return rows
    .map((r) => Object.fromEntries(r.changes.map((c) => [c.field, c.after])))
    .filter((e) => e["event"] === "session-ended");
}

beforeAll(async () => {
  db = await setupRealModules(4);
  const spaces = householdSpaces(db);
  const services = createIdentityServices({
    mail,
    captcha: syntheticCaptchaVerifier(),
    breaches: syntheticBreachedPasswords(),
    audit: createAuditLog(db.databases.for("audit")),
    webOrigin: WEB,
    spaces,
    hasher: argon2Hasher(),
    deliver: (task) => {
      pending.push(task());
    },
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...fakeFlags(), isEnabledForAll: async () => true },
        identity: services,
        spaces,
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

beforeEach(async () => {
  await db.owner.query(`DELETE FROM identity.sessions`);
  await db.owner.query(`DELETE FROM identity.throttle_events`);
});

describe("NFR-16@cloud FR 10: the server command ends every session after a restore", () => {
  it("NFR-16@cloud FR 10: ends every open session of every account, journals each, leaves ended ones, prints only the number; a repeat ends 0", async () => {
    const first = await account("first");
    const second = await account("second");
    const signedOut = await signIn(first);
    await request("DELETE", "/v1/session", undefined, signedOut);
    const lapsed = await signIn(first);
    const [lapsedRow] = await open();
    await db.owner.query(
      `UPDATE identity.sessions SET last_seen_at = now() - interval '1 hour' WHERE id = $1`,
      [lapsedRow!.id],
    );
    const live = [await signIn(first), await signIn(second)];
    const before = await sessions();
    const entriesBefore = (await ends()).length;

    const { stdout, stderr } = await command();
    expect(stdout).toBe("3\n");
    expect(stderr).toBe("");

    const after = await sessions();
    expect(after.filter((s) => s.ended_at === null)).toEqual([]);
    const done = before.filter((s) => s.ended_at !== null);
    expect(done.map((s) => s.end_reason)).toEqual(["signed-out"]);
    expect(after.find((s) => s.id === done[0]!.id)).toEqual(done[0]);
    const reasons = new Map(after.map((s) => [s.id, s.end_reason]));
    expect(reasons.get(lapsedRow!.id)).toBe("idle");
    expect([...reasons.values()].sort()).toEqual(["idle", "restore", "restore", "signed-out"]);

    // NFR-15 FR 29: one entry per ended session, without an address or device.
    const journal = (await ends()).slice(entriesBefore);
    expect(journal.map((e) => [e["session"], e["reason"], e["ip"], e["device"]]).sort()).toEqual(
      before
        .filter((s) => s.ended_at === null)
        .map((s) => [s.id, reasons.get(s.id), null, null])
        .sort(),
    );

    for (const cookie of [...live, lapsed]) {
      expect((await request("GET", "/v1/session", undefined, cookie)).statusCode).toBe(401);
      expect((await request("GET", "/v1/profile", undefined, cookie)).statusCode).toBe(401);
      expect((await request("POST", "/v1/session/refresh", {}, cookie)).statusCode).toBe(401);
    }
    // The browser is told to sign in: no «ended from another device» for a restore.
    expect((await request("GET", "/v1/session", undefined, live[0])).json()).toMatchObject({
      code: "SESSION_ENDED",
      sessionEndReason: "signed-out",
    });

    expect((await command()).stdout).toBe("0\n");
    expect((await ends()).length).toBe(entriesBefore + 3);
  });

  it("NFR-16@cloud FR 10: a journal failure midway ends no session; the repeat ends all and journals each once", async () => {
    const email = await account("midway");
    await signIn(email);
    await signIn(email);
    const ids = (await open()).map((s) => s.id);
    const entriesBefore = (await ends()).length;
    const audit = createAuditLog(db.databases.for("audit"));
    let calls = 0;
    const revocation = createSessionRevocation({
      db: db.databases.for("identity"),
      audit: {
        record: async (...args) => {
          if (++calls === 2) throw new Error("synthetic journal failure");
          return audit.record(...args);
        },
      },
      spaces: householdSpaces(db),
    });
    await expect(revocation.endAll()).rejects.toThrow("synthetic journal failure");
    expect((await open()).map((s) => s.id)).toEqual(ids);

    expect((await command()).stdout).toBe("2\n");
    const journal = (await ends()).slice(entriesBefore);
    expect(journal.map((e) => e["session"]).sort()).toEqual([...ids].sort());
  });

  it("NFR-16@cloud FR 10: exits non-zero and ends nothing on a database or configuration error or an argument", async () => {
    await signIn(await account("errors"));
    await expect(command({ WS_DB_PASSWORD_IDENTITY: WRONG_PASSWORD })).rejects.toMatchObject({
      code: 1,
      stdout: "",
      stderr: "sessions not ended: database\n",
    });
    await expect(command({ WS_DB_PASSWORD_AUDIT: WRONG_PASSWORD })).rejects.toMatchObject({
      code: 1,
      stdout: "",
    });
    await expect(command({ WS_DB_CONTEXT_PASSWORD: "" })).rejects.toMatchObject({
      code: 1,
      stdout: "",
      stderr: expect.stringContaining("WS_DB_CONTEXT_PASSWORD"),
    });
    await expect(command({}, ["--all"])).rejects.toMatchObject({ code: 2, stdout: "" });
    expect(await open()).toHaveLength(1);
  });
});
