import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createDataErasure } from "../src/modules/data-erasure/index.ts";
import {
  createFileStorage,
  testVirusScanner,
  FileNotFoundError,
  linkKey,
  SIGNED_LINK_MAX_TTL_MS,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { csv } from "../src/modules/file-storage/synthetic-files.ts";
import { createSpaceKeys } from "../src/modules/household/index.ts";
import { argon2Hasher, createIdentityServices } from "../src/modules/identity/index.ts";
import { createImportSessionsServices } from "../src/modules/import-sessions/index.ts";
import { syntheticCaptchaVerifier, SYNTHETIC_CAPTCHA_PASS } from "../src/platform/adapters/captcha/index.ts";
import { localErasureLog } from "../src/platform/adapters/erasure-log/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { syntheticMailSender } from "../src/platform/adapters/mail/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { withTestErasureDatabases } from "./erasure-helpers.ts";
import { fakeFlags } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { syntheticBreachedPasswords } from "../src/platform/adapters/password-breach/index.ts";

/**
 * NFR-15@poc EC1 (wave 3 row 26) through the real API on a real PostgreSQL, with real sessions: a signed link to a
 * stored file, issued before an access change (here the PoC's one: a password reset, which ends every session of the
 * account, NFR-15 FR 3), keeps opening until the end of its own 15 minutes and not a moment longer; erasing the
 * space (NFR-12@poc FR 3) still makes it «not found» inside its 15 minutes. The link is never a credential on its own:
 * a session of the space is still needed to open it. One clock for identity, the file store and the batches; no
 * sleeps. Every address, name, password and file is synthetic.
 */
const WEB = "http://localhost:5173";
const MINUTE = 60_000;
const PASSWORD = ["synthetic", "first", "link", "phrase"].join(" ");
const NEW_PASSWORD = ["synthetic", "second", "link", "phrase"].join(" ");

let t = Date.UTC(2026, 11, 3, 10, 7, 13, 250);
let db: RealModulesDatabase;
let app: ReturnType<typeof buildServer>;
let files: FileStorage;
let dir: string;
const objects = memoryObjectStorage();
const mail = syntheticMailSender();
const queue: (() => Promise<void>)[] = [];
let ip = 0;

async function flush(): Promise<void> {
  while (queue.length > 0) await Promise.all(queue.splice(0).map((task) => task()));
}

function request(
  method: "GET" | "POST",
  url: string,
  options: { body?: unknown; cookie?: string; raw?: { payload: Buffer; type: string } } = {},
) {
  return app.inject({
    method,
    url,
    remoteAddress: `198.51.100.${(++ip % 250) + 1}`,
    headers: {
      origin: WEB,
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(options.raw ? { "content-type": options.raw.type } : {}),
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
    ...(options.raw ? { payload: options.raw.payload } : {}),
  });
}

const tokenIn = (text: string, pattern: RegExp) => {
  const m = pattern.exec(text);
  if (!m) throw new Error("no link in the letter");
  return m[1]!;
};

async function confirmed(): Promise<{ email: string; accountId: string }> {
  const email = `nfr15ec1.${randomUUID().slice(0, 8)}@example.test`;
  const res = await request("POST", "/v1/registrations", {
    body: { name: "Олена Синтетична", email, password: PASSWORD, captchaToken: SYNTHETIC_CAPTCHA_PASS },
  });
  expect(res.statusCode).toBe(200);
  await flush();
  const letter = mail.sent.filter((m) => m.to === email).at(-1)!;
  const token = tokenIn(letter.text, /\/verify\?token=([A-Za-z0-9_-]{43})/);
  expect((await request("POST", "/v1/email-confirmations", { body: { token } })).statusCode).toBe(200);
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM identity.accounts WHERE email_normalized = $1`,
    [email],
  );
  return { email, accountId: rows[0]!.id };
}

/** The account's one space (made at its first sign-in). */
async function spaceOf(accountId: string): Promise<string> {
  const { rows } = await db.owner.query<{ space_id: string }>(
    `SELECT space_id FROM household.account_spaces WHERE account_id = $1`,
    [accountId],
  );
  expect(rows).toHaveLength(1);
  return rows[0]!.space_id;
}

async function signIn(email: string, password: string): Promise<string> {
  const res = await request("POST", "/v1/sessions", { body: { email, password } });
  expect(res.statusCode, res.body).toBe(200);
  const raw = res.headers["set-cookie"];
  const all = Array.isArray(raw) ? (raw as string[]) : [raw as string];
  return all.find((c) => c.startsWith("session="))!.split(";")[0]!;
}

async function resetPassword(email: string): Promise<void> {
  expect((await request("POST", "/v1/password-resets", { body: { email } })).statusCode).toBe(200);
  await flush();
  const letter = mail.sent
    .filter((m) => m.to === email && m.subject === "Відновлення пароля у Willowsum")
    .at(-1)!;
  const token = tokenIn(letter.text, /\/#\/password\/reset\?token=([A-Za-z0-9_-]{43})/);
  const done = await request("POST", "/v1/password-resets/complete", {
    body: { token, password: NEW_PASSWORD },
  });
  expect(done.statusCode, done.body).toBe(200);
  await flush();
}

/** One accepted CSV in a new batch of the session's space; its batch and file ids. */
async function uploaded(cookie: string): Promise<{ batchId: string; fileId: string }> {
  const batch = await request("POST", "/v1/import/batches", { body: {}, cookie });
  expect(batch.statusCode, batch.body).toBe(201);
  const batchId = batch.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="privat.csv"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    ),
    csv(),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await request("POST", `/v1/import/batches/${batchId}/files`, {
    cookie,
    raw: { payload, type: `multipart/form-data; boundary=${boundary}` },
  });
  expect(res.statusCode, res.body).toBe(201);
  return { batchId, fileId: res.json().files[0].id as string };
}

async function link(cookie: string, f: { batchId: string; fileId: string }) {
  const res = await request("POST", `/v1/import/batches/${f.batchId}/files/${f.fileId}/link`, { cookie });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { token: string; expiresAt: string };
}

const open = (cookie: string, token: string) => request("GET", `/v1/import/originals/${token}`, { cookie });

beforeAll(async () => {
  db = await setupRealModules(6);
  dir = mkdtempSync(path.join(tmpdir(), "ws-nfr15ec1-"));
  const spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
    objects,
    linkKey: linkKey(randomBytes(32)),
    scanner: testVirusScanner(),
    now: () => new Date(t),
  });
  const identity = createIdentityServices({
    mail,
    captcha: syntheticCaptchaVerifier(),
    breaches: syntheticBreachedPasswords(),
    audit,
    webOrigin: WEB,
    spaces,
    now: () => t,
    hasher: argon2Hasher(),
    deliver: (task) => {
      queue.push(task);
    },
  });
  const flags = { ...fakeFlags(), isEnabledForAll: async () => true };
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags,
        identity,
        spaces,
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock: { now: () => t },
          newId: randomUUID,
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("NFR-15@poc EC1: a signed link issued before an access change lives its own 15 minutes", () => {
  it("NFR-15@poc EC1: after a password reset ends every session the link still opens for a new session of the space until its expiry, not after it; erasing the space (NFR-12) ends it early", async () => {
    const person = await confirmed();
    const before = await signIn(person.email, PASSWORD);
    const householdId = await spaceOf(person.accountId);
    const file = await uploaded(before);
    const issuedAt = t;
    const issued = await link(before, file);
    expect(Date.parse(issued.expiresAt)).toBe(issuedAt + SIGNED_LINK_MAX_TTL_MS);
    expect((await open(before, issued.token)).statusCode).toBe(200);

    // The access change: a password reset ends every session of the account (NFR-15 FR 3).
    t += 2 * MINUTE;
    await resetPassword(person.email);
    expect((await open(before, issued.token)).statusCode).toBe(401);
    // The link alone opens nothing: no session, no file.
    expect((await request("GET", `/v1/import/originals/${issued.token}`)).statusCode).toBe(401);

    // A new session of the same space: the link issued before the change still opens, to its last millisecond.
    const after = await signIn(person.email, NEW_PASSWORD);
    t = issuedAt + SIGNED_LINK_MAX_TTL_MS - 1;
    const last = await open(after, issued.token);
    expect(last.statusCode).toBe(200);
    expect(last.rawPayload.equals(csv())).toBe(true);
    expect(last.headers["content-disposition"]).toMatch(/^attachment;/);
    // …and not a moment longer: at its expiry it is «not found», like any unknown link.
    t = issuedAt + SIGNED_LINK_MAX_TTL_MS;
    const expired = await open(after, issued.token);
    expect(expired.statusCode).toBe(404);
    expect(leakText(expired.body)).not.toContain(issued.token);
    expect(leakText(expired.body)).not.toContain(file.fileId);

    // NFR-12@poc FR 3: a fresh link of the space stops opening when the space is erased, inside its 15 minutes.
    const fresh = await link(after, file);
    expect((await open(after, fresh.token)).statusCode).toBe(200);
    t += MINUTE;
    const erased = await withTestErasureDatabases(db, async (erasureDatabases) => {
      const erasure = createDataErasure({
        databases: db.databases,
        erasureDatabases,
        log: localErasureLog({ dir }),
        objects,
        now: () => t,
      });
      const req = await erasure.request({ accountId: person.accountId });
      return erasure.run(req.requestId);
    });
    expect(erased.state).toBe("completed");
    expect(Date.parse(fresh.expiresAt)).toBeGreaterThan(t);
    await expect(files.open(householdId, fresh.token)).rejects.toBeInstanceOf(FileNotFoundError);
    expect((await open(after, fresh.token)).statusCode).toBe(401);
  });
});
