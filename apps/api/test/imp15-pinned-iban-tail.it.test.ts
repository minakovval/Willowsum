import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import {
  createImportRecipesReader,
  createImportRecipesServices,
} from "../src/modules/import-recipes/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-15@main-flows FR 4 (owner decision 2026-12-18, «5. в»): the IBAN pinned to the saved import setting of an account is
 * read back as its last 4 characters only — the fallback of the IBAN check of a file with several accounts. A setting of
 * another account, of another space or bound by a mask gives none. Real PostgreSQL; synthetic data.
 */
const WEB = "http://localhost:5173";
const clock = { now: () => Date.parse("2026-12-18T10:00:00Z") };
let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;
const known = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (h, a) => known.get(`${h}/${a}`) ?? null,
};
const IBAN = ["UA00", "0000", "0000", "0000", "0000", "0000", "4821"].join(" ");

async function newSpace() {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const mk = () => {
    const id = randomUUID();
    known.set(`${householdId}/${id}`, {
      accountId: id,
      kind: "current",
      status: "active",
      subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
    });
    return id;
  };
  return { accountId, householdId, one: mk(), two: mk() };
}

const save = (s: { accountId: string; householdId: string }, accountId: string, by: string, value: string) =>
  app.inject({
    method: "POST",
    url: "/v1/import/recipes",
    headers: {
      origin: WEB,
      "content-type": "application/json",
      ...principalHeader({ userId: s.accountId, householdId: s.householdId }),
    },
    payload: JSON.stringify({
      name: `Шаблон ${by}`,
      accountId,
      recipe: {
        schemaVersion: 1,
        columns: [
          { column: 1, role: "date" },
          { column: 2, role: "amount" },
        ],
        account: { by, value },
      },
    }),
  });

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        importRecipes: createImportRecipesServices({ keys, audit, clock, newId: randomUUID, accounts }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("IMP-15@main-flows FR 4: the IBAN pinned to an account's import setting", () => {
  it("IMP-15@main-flows FR 4: the saved setting's IBAN is read back as its last 4 characters, for its own account and space only", async () => {
    const s = await newSpace();
    const other = await newSpace();
    const saved = await save(s, s.one, "iban", IBAN);
    expect(saved.statusCode, saved.body).toBe(201);
    const reader = createImportRecipesReader(db.databases.for("import-recipes"));
    expect(await reader.pinnedIbanTail(s.householdId, s.one)).toBe("4821");
    expect(await reader.pinnedIbanTail(s.householdId, s.two)).toBeNull();
    expect(await reader.pinnedIbanTail(other.householdId, s.one)).toBeNull();
    expect(await reader.pinnedIbanTail("not-an-id", s.one)).toBeNull();
  });

  it("IMP-15@main-flows FR 4: a setting bound by a card mask is no IBAN", async () => {
    const s = await newSpace();
    const saved = await save(s, s.one, "mask", "**** 1234");
    expect(saved.statusCode, saved.body).toBe(201);
    const reader = createImportRecipesReader(db.databases.for("import-recipes"));
    expect(await reader.pinnedIbanTail(s.householdId, s.one)).toBeNull();
  });
});
