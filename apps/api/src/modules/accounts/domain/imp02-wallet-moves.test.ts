import { describe, expect, it } from "vitest";
import {
  joinIssues,
  splitAccountName,
  splitIssue,
  undoable,
  undoableUntil,
  WALLET_MOVE_UNDO_MS,
} from "./index.ts";

describe("IMP-02@main-flows FR 2: «Винести в окремий рахунок» and «Приєднати рахунок як гаманець»", () => {
  it("IMP-02@main-flows AC2: the new account is named «<рахунок> · <валюта>»; a long name is cut to the 80 characters", () => {
    expect(splitAccountName("Wise", "PLN")).toBe("Wise · PLN");
    const long = splitAccountName("Д".repeat(80), "PLN");
    expect(long).toHaveLength(80);
    expect(long.endsWith(" · PLN")).toBe(true);
  });

  it("IMP-02@main-flows FR 2: the undo lasts 7 days — the whole seventh day, not a millisecond more", () => {
    const made = Date.parse("2026-11-20T10:00:00Z");
    expect(undoable(made, made + WALLET_MOVE_UNDO_MS - 1)).toBe(true);
    expect(undoable(made, made + WALLET_MOVE_UNDO_MS)).toBe(true);
    expect(undoable(made, made + WALLET_MOVE_UNDO_MS + 1)).toBe(false);
    expect(undoableUntil(made)).toBe("2026-11-27T10:00:00.000Z");
  });

  it("IMP-02@main-flows FR 2: the main wallet stays, and only a current account has wallets", () => {
    expect(splitIssue({ kind: "current" }, { position: 1 })).toBeNull();
    expect(splitIssue({ kind: "current" }, { position: 0 })).toBe("main_currency");
    expect(splitIssue({ kind: "savings" }, { position: 1 })).toBe("not_current");
  });

  it("IMP-02@main-flows FR 2: an account joins another only with one currency the other lacks, room, and the same owners", () => {
    const target = { id: "a", kind: "current", currencies: ["EUR"] } as const;
    const other = { id: "b", kind: "current", currencies: ["PLN"] } as const;
    const issue = (t: Parameters<typeof joinIssues>[0], o: Parameters<typeof joinIssues>[1], same = true) =>
      joinIssues(t, o, same)[0]?.issue ?? null;
    expect(issue(target, other)).toBeNull();
    expect(issue(target, target)).toBe("same_account");
    expect(issue({ ...target, kind: "savings" }, other)).toBe("not_current");
    expect(issue(target, { ...other, kind: "cash" })).toBe("not_current");
    expect(issue(target, { ...other, currencies: ["PLN", "UAH"] })).toBe("multi_currency");
    expect(issue(target, { ...other, currencies: ["EUR"] })).toBe("same_currency");
    expect(issue({ ...target, currencies: Array.from({ length: 10 }, (_, i) => `C0${i}`) }, other)).toBe(
      "too_many",
    );
    expect(issue(target, other, false)).toBe("owners_differ");
  });
});
