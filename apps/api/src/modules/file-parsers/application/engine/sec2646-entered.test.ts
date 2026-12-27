// Security review of #2646, ENG-07@engine FR 12: what a typed balance is never offered for, and what confirms no
// start. Every figure here is invented.
import { describe, expect, it } from "vitest";

import { balanceTarget, withBalance } from "./entered.ts";
import type { EngineReading } from "./types.ts";

const ACCOUNT = "00000000-0000-4000-8000-000000000005";
const account = { id: ACCOUNT, holds: "money", currencies: ["EUR"] } as const;

const reading = (group: object = {}, operation: object = {}): EngineReading =>
  ({
    refused: null,
    open: [],
    rejected: [],
    blocks: [],
    tables: [{ operations: [{ record: 1, row: 1, date: "2026-05-13", amount: "-200.00", ...operation }] }],
    status: {
      status: "unverified",
      groups: [
        { account: null, currency: "EUR", status: "unverified", opening: null, closing: null, ...group },
      ],
    },
  }) as unknown as EngineReading;

describe("SEC-2646 ENG-07@engine FR 12: the guards of the typed balance", () => {
  it("is offered for the plain file", () => {
    expect(balanceTarget(reading(), account)).toMatchObject({ currency: "EUR", firstDay: "2026-05-13" });
  });

  it.each([
    ["a group of another account", reading({ account: "00000000-0000-4000-8000-000000000006" })],
    ["a currency the account does not hold", reading({ currency: "USD" })],
    ["an operation with no amount", reading({}, { amount: null })],
    ["an operation with no date", reading({}, { date: null })],
  ])("is not offered for %s", (_name, given) => {
    expect(balanceTarget(given, account)).toBeNull();
  });

  it("the same figure in another currency confirms no start", () => {
    const given = reading();
    const previous = { account: ACCOUNT, currency: "USD", closing: "1000", lastDate: "2026-05-12", rows: [] };
    const known = { app: "1000.00", previous };
    const got = withBalance(given, balanceTarget(given, account), { closing: "800.00" }, known);
    expect(got.entered).toEqual({ closing: "800.00", startConfirmed: false });
  });
});
