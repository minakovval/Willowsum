import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it, vi } from "vitest";
import { flagOneSidedTransfers, type OneSidedDeps } from "./one-sided.ts";

/**
 * ARC-03@PoC FR 7 (#1103): the one-sided check judges «без пари протягом 4 днів» by the space's date, not Kyiv's.
 * 2026-10-20 22:30 UTC is already 21 October in Kyiv (UTC+3) and still 20 October in Los Angeles (UTC-7).
 */
const NOW = new Date("2026-10-20T22:30:00Z");
const SPACE_ZONE = "America/Los_Angeles";
const KYIV_DATE = "2026-10-21";
const SPACE_DATE = "2026-10-20";

/** Local stand-in for household's `spaceToday` (modules do not import each other): the date in `zone`, YYYY-MM-DD. */
function spaceToday(zone: string, now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

// Dated 4 days before the Kyiv date, 3 days before the space date.
const SINGLE = {
  transactionId: "t1",
  accountId: "a1",
  amount: Money.of("-300.00", "EUR"),
  date: "2026-10-17",
  counterparty: null,
  description: "Переказ на власний рахунок",
};

function run(today: OneSidedDeps["today"]) {
  const flag = vi.fn(async (_h: string, _a: string, items: readonly unknown[]) => items.length);
  const oneSided: OneSidedDeps = {
    singles: async () => [SINGLE],
    oneSided: async () => ({ items: [], count: 0 }),
    confirmed: async () => ({ items: [], count: 0 }),
    cards: async () => new Set<string>(),
    flag,
    today,
  };
  const deps = { candidates: { candidatePairs: async () => [] }, rates: async () => [] };
  return { flag, flagged: flagOneSidedTransfers(deps, oneSided, "h", "u") };
}

describe("ARC-03@PoC FR 7: the one-sided check takes «сьогодні» from today(space)", () => {
  it("ARC-03@PoC FR 7: near midnight UTC the space date and the Kyiv date differ, and the space's date decides", async () => {
    expect(spaceToday(SPACE_ZONE, NOW)).toBe(SPACE_DATE);
    expect(spaceToday("Europe/Kyiv", NOW)).toBe(KYIV_DATE);
    expect(SPACE_DATE).not.toBe(KYIV_DATE);

    // A transaction 3 days old in the space is not yet one-sided (it would be flagged on the Kyiv date).
    const inSpace = run(async () => spaceToday(SPACE_ZONE, NOW));
    expect(await inSpace.flagged).toBe(0);
    expect(inSpace.flag).not.toHaveBeenCalled();

    const onKyiv = run(async () => KYIV_DATE);
    expect(await onKyiv.flagged).toBe(1);
  });
});
