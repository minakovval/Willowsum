import { describe, expect, it } from "vitest";
import { accountState, countsInGroup, countsInNetWorth, displayChange } from "./state.ts";

/**
 * FIN-12@accounts FR 10, FR 11 (FIN-01@accounts FR 22 refers here; owner decision 2026-12-04, item 6 а): the state of an
 * account comes only from what the user did — closing and «Приховати» — and decides what it counts in.
 */
describe("FIN-12@accounts FR 11: the state is the user's alone", () => {
  it("FIN-12@accounts FR 11, FIN-01@accounts FR 22: «Активний», «Прихований», «Закритий» from the two stored facts; closed wins over hidden", () => {
    expect(accountState({ status: "active", hidden: false })).toBe("active");
    expect(accountState({ status: "active", hidden: true })).toBe("hidden");
    expect(accountState({ status: "closed", hidden: false })).toBe("closed");
    expect(accountState({ status: "closed", hidden: true })).toBe("closed");
  });

  it("FIN-12@accounts FR 11: nothing else is an input — no age of the last transaction, so there is no «Неактивний»", () => {
    // The function's only parameters are the status and the flag; any extra fact is ignored by its type.
    const old = { status: "active" as const, hidden: false, lastTransactionOn: "2026-01-01" };
    expect(accountState(old)).toBe("active");
  });
});

describe("FIN-12@accounts FR 10: «Показ» flags and what a hidden account counts in", () => {
  const current = { favourite: false, hidden: false, inNetWorth: true };

  it("FIN-12@accounts FR 10: a field the request leaves out keeps its value; only real changes are reported", () => {
    expect(displayChange(current, { hidden: true })).toEqual({
      flags: { favourite: false, hidden: true, inNetWorth: true },
      changes: [{ field: "hidden", before: false, after: true }],
    });
    expect(displayChange(current, { includeInNetWorth: false, favourite: false })).toEqual({
      flags: { favourite: false, hidden: false, inNetWorth: false },
      changes: [{ field: "includeInNetWorth", before: true, after: false }],
    });
    expect(displayChange(current, { hidden: false, includeInNetWorth: true }).changes).toEqual([]);
    expect(displayChange(current, {}).changes).toEqual([]);
  });

  it("FIN-12@accounts FR 10: hidden — out of its group and «Гроші разом», still in net worth by default; the switch takes any account out", () => {
    expect(countsInGroup({ status: "active", hidden: false })).toBe(true);
    expect(countsInGroup({ status: "active", hidden: true })).toBe(false);
    expect(countsInGroup({ status: "closed", hidden: false })).toBe(false);
    expect(countsInNetWorth({ status: "active", inNetWorth: true })).toBe(true);
    expect(countsInNetWorth({ status: "active", inNetWorth: false })).toBe(false);
    // A closed account leaves the current net worth (FIN-12 FR 8) whatever its switch.
    expect(countsInNetWorth({ status: "closed", inNetWorth: true })).toBe(false);
  });
});
