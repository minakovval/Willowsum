import { afterEach, describe, expect, it, vi } from "vitest";
import { worldToday } from "../../e2e/today.ts";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SPACE_DEFAULT_TIME_ZONE, spaceToday } from "../../../api/src/modules/household/domain/spaces.ts";

describe("ARC-03@PoC FR 7: the date of the e2e world is the API's «today» (#1010)", () => {
  afterEach(() => vi.useRealTimers());

  it("at 23:00 UTC the world's date equals the API's date, not Europe/Kyiv's next day", () => {
    const at = Date.parse("2026-12-03T23:00:00Z");
    vi.useFakeTimers({ now: at });
    const api = spaceToday(SPACE_DEFAULT_TIME_ZONE, new Date(at));
    expect(api).toBe("2026-12-03");
    expect(worldToday()).toBe(api);
    expect(SPACE_DEFAULT_TIME_ZONE).toBe("UTC");
    expect(spaceToday("Europe/Kyiv", new Date(at))).toBe("2026-12-04");
  });

  it("agrees with the API around both midnights", () => {
    for (const iso of [
      "2026-12-03T21:59:59Z",
      "2026-12-03T22:00:00Z",
      "2026-12-03T23:59:59Z",
      "2026-12-04T00:00:00Z",
    ]) {
      const at = Date.parse(iso);
      expect(worldToday(new Date(at))).toBe(spaceToday(SPACE_DEFAULT_TIME_ZONE, new Date(at)));
    }
  });

  it("no e2e file keeps a day of its own: every date comes from worldToday", () => {
    const dir = join(import.meta.dirname, "../../e2e");
    for (const name of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      expect(readFileSync(join(dir, name), "utf8"), name).not.toMatch(/kyivToday|budgetModuleToday/);
    }
  });
});
