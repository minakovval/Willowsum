import { describe, expect, it } from "vitest";
import { ocrModule } from "./index.ts";

describe("ocr module", () => {
  it("declares its public interface", () => {
    expect(ocrModule.name).toBe("ocr");
  });
});
