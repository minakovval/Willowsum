import { describe, expect, it } from "vitest";
import { savedViewsModule } from "./index.ts";

describe("saved-views module", () => {
  it("declares its public interface", () => {
    expect(savedViewsModule.name).toBe("saved-views");
  });
});
