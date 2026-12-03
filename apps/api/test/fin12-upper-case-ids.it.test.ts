import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createAccountsServices } from "../src/modules/accounts/index.ts";

/**
 * FIN-12@PoC FR 7 (follow-up of #920, issue #923): «Перенести на інший рахунок» with account ids in upper case, through
 * the real API on a real PostgreSQL. Every name and amount is synthetic.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-10-17";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(space: Space, method: "GET" | "POST", url: string, body?: unknown) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

async function createAccount(space: Space, body: { kind: string; name: string; amount: string }) {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: body.kind,
    name: body.name,
    balance: { amount: body.amount, currency: "EUR" },
    balanceDate: "2024-10-01",
  });
  expect(res.statusCode).toBe(201);
  return { id: res.json().id as string };
}

const balance = async (space: Space, accountId: string) =>
  (await call(space, "GET", `/v1/accounts/${accountId}`)).json().currencies[0].balance;

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const services = createAccountsServices({
    walletUsage: [],
    pendingPostings: [],
    ledger,
    liabilities: createLiabilities(db.databases.for("liabilities"), audit),
    keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
    fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
    audit,
    clock: { now: () => NOW },
    newId: randomUUID,
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts: services,
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("FIN-12@PoC FR 7: closing an account with ids in upper case", () => {
  it("FIN-12@PoC FR 7 (#501 item 1): «Перенести на інший рахунок» to the account itself, its id in upper case, is refused same_account (400); nothing is closed", async () => {
    const space = await newSpace();
    const current = await createAccount(space, { kind: "current", name: "Поточний", amount: "430.00" });
    const res = await call(space, "POST", `/v1/accounts/${current.id}/close`, {
      closedOn: TODAY,
      settlement: { kind: "transfer", toAccountId: current.id.toUpperCase() },
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().errors).toEqual([
      expect.objectContaining({ path: "settlement.toAccountId", issue: "same_account" }),
    ]);
    expect(await balance(space, current.id)).toEqual({ amount: "430", currency: "EUR" });
  });

  it("FIN-12@PoC FR 7 (#501 item 2): the target named in upper case — the closing's audit entry keeps its id in lower case", async () => {
    const space = await newSpace();
    const current = await createAccount(space, { kind: "current", name: "Поточний", amount: "430.00" });
    const savings = await createAccount(space, { kind: "savings", name: "Ощадний", amount: "1000.00" });
    const res = await call(space, "POST", `/v1/accounts/${current.id}/close`, {
      closedOn: TODAY,
      settlement: { kind: "transfer", toAccountId: savings.id.toUpperCase() },
    });
    expect(res.statusCode, res.body).toBe(200);
    const [entry] = (
      await audit.entriesFor(space.householdId, { type: "accounts.account", id: current.id })
    ).slice(-1);
    const to = entry!.changes.find((c) => c.field === "settlement.toAccountId");
    expect(to?.after).toBe(savings.id.toLowerCase());
  });
});
