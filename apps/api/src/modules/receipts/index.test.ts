import { describe, expect, it } from "vitest";
import { receiptsModule } from "./index.ts";

describe("receipts module", () => {
  it("declares its public interface", () => {
    expect(receiptsModule.name).toBe("receipts");
  });
});
