import { describe, expect, it } from "vitest";
import { nameFromStem, shortFileName } from "./index.ts";

// ENG-05@engine AC 15: the name of a person's file keeps an account or card number by its last 4 digits only.
describe("shortFileName", () => {
  it.each([
    ["4111 1111 1111 1111.csv", "…1111.csv"],
    ["vypyska_26001234567890.xlsx", "vypyska_…7890.xlsx"],
    ["statement_UA213223130000026007233566001.csv.gz", "statement_UA…6001.csv.gz"],
    ["4111-1111-1111-1111_2024-01-01.csv", "…1111_2024-01-01.csv"],
    ["26001234567890", "…7890"],
    ["a.26001234567890", "a.…7890"],
    // Groups in parentheses are no copy suffix while the number goes on.
    ["4111111 (1) 111111 (1) 1.csv", "…1111.csv"],
    // The copy suffix a browser adds is not a part of the number.
    ["4111111111111111 (2).csv", "…1111 (2).csv"],
    ["statement_UA213223130000026007233566001 (1).csv", "statement_UA…6001 (1).csv"],
    ["vypyska_26001234567890 (1).csv", "vypyska_…7890 (1).csv"],
    ["vypyska-zhovten 2024.csv", "vypyska-zhovten 2024.csv"],
    ["statement_2024-01-01_2024-02-01.csv", "statement_2024-01-01_2024-02-01.csv"],
    ["0b0c9a52-1111-2222-3333-444455556666.csv", "0b0c9a52-1111-2222-3333-444455556666.csv"],
  ])("ENG-05@engine AC 15: «%s»", (name, short) => {
    expect(shortFileName(name)).toBe(short);
    expect(shortFileName(short)).toBe(short);
  });

  it("ENG-05@engine AC 15: a shortened name shortened again is the same, for any mix of numbers, years, dates and signs", () => {
    const pieces = ["4111", "11111111", "123456789012", "2024", "1999", "2024-01-31", "31.12.2024", "202401"];
    const other = ["…", "…1111", "a", "Ж", ".csv", "."];
    const signs = [" ", "-", "_", ".", "", " - "];
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const all = [...pieces, ...other];
    for (let i = 0; i < 20000; i++) {
      let name = "";
      for (let k = 1 + next(6); k > 0; k--) name += all[next(all.length)]! + signs[next(signs.length)]!;
      const once = shortFileName(name);
      expect(shortFileName(once), name).toBe(once);
      expect(nameFromStem(nameFromStem(name)), name).toBe(nameFromStem(name));
    }
  });
});
