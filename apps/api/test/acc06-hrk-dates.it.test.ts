import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { buildServer } from "../src/platform/process/server.ts";
import { principalHeader } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createSpaceTodays, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * ACC-06@accounts AC6, owner decision 2026-12-04 («1а»): HRK amounts are accepted only for dates before 2023-01-01 —
 * a new account's balance, a transaction and «Оновити залишок» (dated today), through the API on a real PostgreSQL.
 * Synthetic names and amounts only.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-16T10:00:00Z");
/** The server's clock; one test moves it to the boundary days and puts it back. */
let current = now;

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({
    accountId,
    displayName: "Марія Синтетична",
    timeZone: "Europe/Kyiv",
  });
  return { accountId, householdId };
}

function call(space: Space, url: string, body: unknown) {
  return app.inject({
    method: "POST",
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": "application/json",
    },
    payload: JSON.stringify(body),
  });
}

const openHrk = (space: Space, balanceDate: string) =>
  call(space, "/v1/accounts", {
    kind: "current",
    name: "Синтетичний рахунок у кунах",
    balance: { amount: "1000.00", currency: "HRK" },
    balanceDate,
  });

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  const clock = { now: () => current };
  const parts = testParts(db, { clock });
  app = testServer(db, {
    accounts: parts.accounts(),
    transactions: parts.transactions({
      spaceToday: createSpaceTodays(db.databases.for("household"), clock.now),
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("ACC-06@accounts AC6 (owner decision 2026-12-04, «1а»): HRK amounts only for dates before 2023-01-01", () => {
  it("ACC-06@accounts AC6: a HRK account with its balance on 2022-12-31 is accepted; on 2023-01-01 and later it is refused as an invalid currency", async () => {
    const space = await newSpace();
    const ok = await openHrk(space, "2022-12-31");
    expect(ok.statusCode, ok.body).toBe(201);
    for (const date of ["2023-01-01", "2024-06-15"]) {
      const refused = await openHrk(space, date);
      expect(refused.statusCode, date).toBe(400);
      expect(refused.json().errors).toEqual([{ in: "body", path: "balance.currency", issue: "invalid" }]);
    }
  });

  it("ACC-06@accounts AC6: a HRK transaction dated 2022-12-31 is accepted; dated 2023-01-01 and later it is refused as an invalid amount", async () => {
    const space = await newSpace();
    const opened = await openHrk(space, "2022-12-01");
    expect(opened.statusCode, opened.body).toBe(201);
    const accountId = opened.json().id as string;
    const add = (date: string) =>
      call(space, "/v1/transactions", { accountId, amount: { amount: "-12.30", currency: "HRK" }, date });
    const ok = await add("2022-12-31");
    expect(ok.statusCode, ok.body).toBe(201);
    for (const date of ["2023-01-01", "2026-11-16"]) {
      const refused = await add(date);
      expect(refused.statusCode, date).toBe(400);
      expect(refused.json().errors).toEqual([{ in: "body", path: "amount", issue: "invalid" }]);
    }
    const { rows } = await db.owner.query(
      `SELECT occurred_on::text AS date FROM transactions.transactions WHERE household_id = $1`,
      [space.householdId],
    );
    expect(rows.map((r: { date: string }) => r.date)).toEqual(["2022-12-31"]);
  });

  it("ACC-06@accounts AC6: «Оновити залишок» of a HRK account (dated today) is accepted on 2022-12-31; on 2023-01-01 and later it is refused as an invalid currency", async () => {
    const space = await newSpace();
    const opened = await openHrk(space, "2022-12-01");
    expect(opened.statusCode, opened.body).toBe(201);
    const accountId = opened.json().id as string;
    const update = (amount: string) =>
      call(space, `/v1/accounts/${accountId}/balance`, { balance: { amount, currency: "HRK" } });
    try {
      current = Date.parse("2022-12-31T10:00:00Z");
      const ok = await update("1100.00");
      expect(ok.statusCode, ok.body).toBe(200);
      expect(ok.json().changed).toBe(true);
      for (const day of ["2023-01-01T10:00:00Z", "2026-11-16T10:00:00Z"]) {
        current = Date.parse(day);
        const refused = await update("1200.00");
        expect(refused.statusCode, day).toBe(400);
        expect(refused.json().errors).toEqual([{ in: "body", path: "balance.currency", issue: "invalid" }]);
      }
    } finally {
      current = now;
    }
  });
});
