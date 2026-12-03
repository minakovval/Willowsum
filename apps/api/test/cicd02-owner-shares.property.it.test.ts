import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Decimal } from "@willowsum/domain-kernel";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createAccountsServices } from "../src/modules/accounts/index.ts";

/**
 * CICD-02@PoC FR 6: property tests of the owners' shares (FIN-01 business rule «сума часток на кожну дату не
 * перевищує 100 %»). Generated sequences of owner periods are written one transaction each with the module role;
 * PostgreSQL accepts a period exactly when a model of the rule does: on no date of the period the shares exceed
 * 100 %. Seeded generator, synthetic data only.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");
const DAY = 86_400_000;
const START = Date.parse("2027-01-01T00:00:00Z");
const WINDOW = 40; // days of 2027 the generated periods start and end in

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;

beforeAll(async () => {
  db = await setupRealModules(2);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts: createAccountsServices({
          walletUsage: [],
          pendingPostings: [],
          ledger: createLedger(db.databases.for("ledger")),
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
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
});

/** A new space with one account whose Owner's 100 % ends before the generated window. */
async function account(): Promise<{ householdId: string; accountId: string }> {
  const userId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId: userId, displayName: "Синтетичний" });
  const res = await app.inject({
    method: "POST",
    url: "/v1/accounts",
    headers: { origin: WEB, "content-type": "application/json", ...principalHeader({ userId, householdId }) },
    payload: JSON.stringify({
      kind: "current",
      name: "Спільний",
      institution: { name: "Synthetic Bank", country: "DE" },
      balance: { amount: "100.00", currency: "EUR" },
      balanceDate: "2026-10-01",
    }),
  });
  expect(res.statusCode).toBe(201);
  const accountId = res.json().id as string;
  await db.owner.query(
    `UPDATE accounts.account_owners SET valid_to = '2026-12-31' WHERE household_id = $1 AND account_id = $2`,
    [householdId, accountId],
  );
  return { householdId, accountId };
}

function generator(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return (max: number) => Math.floor(next() * (max + 1));
}

interface Period {
  readonly share: string;
  readonly from: number; // day index in the window
  readonly to: number | null; // exclusive; null = open
}

const iso = (day: number) => new Date(START + day * DAY).toISOString().slice(0, 10);

/** The rule: on every day of the new period the shares of the stored periods and the new one add up to ≤ 100. */
function allowed(stored: readonly Period[], added: Period): boolean {
  const end = added.to ?? WINDOW + 1;
  for (let day = added.from; day < end; day += 1) {
    const total = [...stored, added]
      .filter((p) => p.from <= day && (p.to === null || day < p.to))
      .reduce((sum, p) => sum.plus(p.share), new Decimal("0"));
    if (total.gt("100")) return false;
  }
  return true;
}

describe("CICD-02@PoC FR 6: owners' shares never exceed 100 % on any date (property tests)", () => {
  it("CICD-02@PoC FR 6: for generated owner periods, PostgreSQL accepts exactly the periods the rule allows", async () => {
    const int = generator(17);
    let accepted = 0;
    let refused = 0;
    for (let round = 0; round < 4; round += 1) {
      const { householdId, accountId } = await account();
      const stored: Period[] = [];
      for (let step = 0; step < 12; step += 1) {
        const from = int(WINDOW - 1);
        const to = int(3) === 0 ? null : from + 1 + int(WINDOW - from);
        // Shares from 0.01 to 100 with up to 2 decimals; whole tens often, so sums hit exactly 100.
        const share =
          int(1) === 0 ? String(10 * (1 + int(9))) : `${int(99)}.${String(1 + int(98)).padStart(2, "0")}`;
        const period: Period = { share, from, to };
        const expected = allowed(stored, period);
        const result = await db.databases
          .for("accounts")
          .inHousehold(householdId, (q) =>
            q.query(
              `INSERT INTO account_owners (household_id, account_id, owner_account_id, share, valid_from, valid_to)
               VALUES ($1, $2, $3, $4, $5, $6)`,
              [householdId, accountId, randomUUID(), share, iso(from), to === null ? null : iso(to)],
            ),
          )
          .then(
            () => "ok",
            (e: { code?: string }) => e.code,
          );
        expect({ period, result }).toEqual({ period, result: expected ? "ok" : "23514" });
        if (expected) {
          stored.push(period);
          accepted += 1;
        } else refused += 1;
      }
      const { rows } = await db.owner.query(
        `SELECT count(*)::int AS n FROM accounts.account_owners WHERE household_id = $1 AND account_id = $2`,
        [householdId, accountId],
      );
      expect((rows[0] as { n: number }).n).toBe(stored.length + 1); // and the Owner's closed period
    }
    // The generator exercises both outcomes.
    expect(accepted).toBeGreaterThan(5);
    expect(refused).toBeGreaterThan(5);
  }, 120_000);
});
