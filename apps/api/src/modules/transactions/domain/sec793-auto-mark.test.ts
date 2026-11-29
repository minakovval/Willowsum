import { describe, expect, it } from "vitest";
import { autoMarkedOneSided } from "./one-sided.ts";

describe("SEC-793 IMP-03@PoC FR 15 (marking only): the system's mark of a known own source", () => {
  it("SEC-793: a dismissed («Це не переказ») or flagged transaction is never marked by the system", () => {
    expect(autoMarkedOneSided({ state: "dismissed", evidence: [] } as never, ["card-payment"])).toBeNull();
    expect(
      autoMarkedOneSided({ state: "flagged", evidence: ["card-payment"] } as never, ["card-payment"]),
    ).toBeNull();
    expect(autoMarkedOneSided(null, ["card-payment", "own-account-number"])).toEqual({
      state: "marked",
      evidence: ["card-payment", "own-account-number"],
    });
  });
});
