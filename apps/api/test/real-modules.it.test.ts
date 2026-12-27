import pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { setupRealModules } from "./real-modules.ts";

/**
 * #222: a test file whose `beforeAll` failed inside `setupRealModules` had nothing to close in `afterAll`, and its
 * database stayed in the cluster (two were found there hours later, each with a failed migration as its only trace).
 */
// Any error of the preparation: the first step after the database is made and connected to.
vi.mock("../src/platform/db/migrate.ts", async (original) => ({
  ...(await original<object>()),
  enableModuleLogin: () => Promise.reject(new Error("the preparation fails")),
}));

async function testDatabases(): Promise<string[]> {
  const admin = new pg.Client({ connectionString: process.env["DATABASE_URL"] });
  await admin.connect();
  try {
    const { rows } = await admin.query<{ datname: string }>(
      "SELECT datname FROM pg_database WHERE datname LIKE 'ws\\_it\\_%' ORDER BY 1",
    );
    return rows.map((r) => r.datname);
  } finally {
    await admin.end();
  }
}

describe("integration setup: setupRealModules (#222)", () => {
  it("a setup that fails drops the database it created", async () => {
    const before = await testDatabases();
    await expect(setupRealModules()).rejects.toThrow("the preparation fails");
    expect(await testDatabases()).toEqual(before);
  });
});
