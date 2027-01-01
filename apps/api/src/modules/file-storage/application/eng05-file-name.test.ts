import { describe, expect, it } from "vitest";
import { cleanFileName } from "./files.ts";

describe("ENG-05@engine AC 15: the name of a file as the server keeps it", () => {
  it.each([
    ["4111111111111111.csv", "…1111.csv"],
    ["C:\\docs\\vypyska_26001234567890.xlsx", "vypyska_…7890.xlsx"],
    ["statement_UA213223130000026007233566001.csv.gz", "statement_UA…6001.csv.gz"],
    ["Monobank 2026-01-01.csv", "Monobank 2026-01-01.csv"],
  ])("ENG-05@engine AC 15: «%s» is kept as «%s»", (name, kept) => {
    expect(cleanFileName(name)).toBe(kept);
    expect(cleanFileName(kept)).toBe(kept);
  });

  it("ENG-05@engine AC 15: a number near the end of a very long name is shortened before the name is cut", () => {
    const name = `${"а".repeat(244)} 4111111111111111.csv`;
    expect(cleanFileName(name)).not.toMatch(/\d{5}/);
    expect([...cleanFileName(name)].length).toBeLessThanOrEqual(255);
  });
});
