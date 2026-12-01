import { describe, expect, it } from "vitest";
import { reconciliationOf } from "./record.ts";

const review = (flags: string[], controls: string[]) => ({
  checks: { flags: flags.map((code) => ({ code })), controls: controls.map((status) => ({ status })) },
});

describe("IMP-01@PoC FR 9: the balance reconciliation state of a file in its record", () => {
  it("IMP-01@PoC FR 9: figures that agree, figures the file does not print, and a mismatch with each balance choice (IMP-17@PoC FR 5, FR 6)", () => {
    expect(reconciliationOf(review([], ["verified", "not-checked"]), null)).toBe("agrees");
    expect(reconciliationOf(review([], ["not-checked"]), null)).toBe("not-checked");
    expect(reconciliationOf(undefined, null)).toBe("not-checked");
    const mismatch = review(["checksum-mismatch"], ["mismatch"]);
    expect(reconciliationOf(mismatch, "keep")).toBe("mismatch-kept");
    expect(reconciliationOf(mismatch, "update")).toBe("mismatch-updated");
    expect(reconciliationOf(mismatch, null)).toBe("mismatch");
  });
});
