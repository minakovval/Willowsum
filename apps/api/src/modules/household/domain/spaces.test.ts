import { describe, expect, it } from "vitest";
import {
  firstSpaceName,
  nextDayStart,
  SPACE_NAME_MAX,
  spaceIdleMinutes,
  spaceName,
  spaceToday,
} from "./index.ts";

describe("ACC-01 FR 7 / ACC-08 FR 1: the first space is «Родина <Прізвище>»", () => {
  it("the surname is the last word of the name", () => {
    expect(firstSpaceName("Олена Синтетична")).toBe("Родина Синтетична");
    expect(firstSpaceName("  Марія   Олена  Тестова ")).toBe("Родина Тестова");
  });

  it("ACC-08@poc EC1: a one-word name gives «Родина <Ім'я>»", () => {
    expect(firstSpaceName("Олена")).toBe("Родина Олена");
  });

  it("ACC-08 FR 5: at most 60 characters, counted as code points (a surrogate pair is never split)", () => {
    const long = firstSpaceName(`Ім'я ${"Д".repeat(100)}`);
    expect([...long]).toHaveLength(SPACE_NAME_MAX);
    expect(long.startsWith("Родина ДДД")).toBe(true);
    const emoji = firstSpaceName(`Ім'я ${"😀".repeat(80)}`);
    expect([...emoji]).toHaveLength(SPACE_NAME_MAX);
    expect(emoji).not.toMatch(/[\uD800-\uDBFF]$/);
  });
});

describe("ACC-08@poc FR 5: a new name of the space", () => {
  it("ACC-08@poc AC5: «Коваль і батьки» is saved as typed, trimmed and in NFC", () => {
    expect(spaceName("Коваль і батьки")).toBe("Коваль і батьки");
    expect(spaceName("  Коваль і батьки \n")).toBe("Коваль і батьки");
    // «й» typed as «и» + combining breve becomes the one composed character.
    expect(spaceName("Родина Гайова".replace("й", "й"))).toBe("Родина Гайова");
  });

  it("ACC-08@poc AC5: an empty name, or one of whitespace only, is not saved", () => {
    expect(spaceName("")).toBeNull();
    expect(spaceName("   \t ")).toBeNull();
  });

  it("ACC-08@poc AC5: 60 characters are saved, 61 are not (code points: an emoji is one character)", () => {
    expect(spaceName("Д".repeat(SPACE_NAME_MAX))).toBe("Д".repeat(60));
    expect(spaceName("Д".repeat(SPACE_NAME_MAX + 1))).toBeNull();
    expect(spaceName("😀".repeat(60))).toBe("😀".repeat(60));
    expect(spaceName("😀".repeat(61))).toBeNull();
  });

  it("ACC-08@poc AC5: bidi marks and tag characters are not saved; a name that looks empty is not saved either (#200)", () => {
    for (const bad of ["Коваль\u200E", "\u200FКоваль", "Ко\u061Cваль", "Коваль\u{E0041}"])
      expect(spaceName(bad), bad).toBeNull();
    for (const empty of ["\u3164", "\u2800\u2800", "\uFE0F", "\u0301", " \u3164 "])
      expect(spaceName(empty), empty).toBeNull();
    expect(spaceName("Коваль\u0301 ❤\uFE0F")).toBe("Коваль\u0301 ❤\uFE0F".normalize("NFC"));
  });

  it("a name is one line: control characters are not saved; uniqueness is not required", () => {
    expect(spaceName("Коваль\nі батьки")).toBeNull();
    expect(spaceName("Коваль\u0000")).toBeNull();
    expect(spaceName("Родина Коваль")).toBe("Родина Коваль");
  });

  it("ACC-08@poc AC5: a name of invisible characters only (zero-width space, joiners) counts as empty", () => {
    expect(spaceName("\u200B")).toBeNull();
    expect(spaceName(" \u200B\u200C\u200D\u2060 ")).toBeNull();
    // a joiner inside a visible name stays (emoji sequences, scripts that need it)
    expect(spaceName("Родина 👨\u200D👩\u200D👧")).toBe("Родина 👨\u200D👩\u200D👧");
  });

  it("ACC-08@poc FR 5: line and paragraph separators (U+2028, U+2029) break the one-line rule", () => {
    expect(spaceName("Коваль\u2028батьки")).toBeNull();
    expect(spaceName("Коваль\u2029батьки")).toBeNull();
  });

  it("ACC-08@poc FR 5: bidi controls (U+202A–202E, U+2066–2069) are not saved", () => {
    for (const cp of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]) {
      expect(spaceName(`Коваль${String.fromCodePoint(cp)}батьки`)).toBeNull();
    }
  });
});

describe("sec429: Hangul fillers alone are not a name (mutation survivor)", () => {
  it("ACC-08@poc AC5: U+115F and U+1160 on their own are not saved", () => {
    for (const empty of ["ᅟ", "ᅠᅠ", " ᅟᅠ "]) expect(spaceName(empty), empty).toBeNull();
  });
});

describe("ARC-03@poc FR 7: «сьогодні» of a space in Pacific/Auckland across the daylight-saving switches", () => {
  const AKL = "Pacific/Auckland";
  const at = (iso: string) => spaceToday(AKL, new Date(iso));

  it("ARC-03@poc FR 7: the spring switch (2026-09-26 14:00 UTC, 02:00 → 03:00) — the day 27.09 lasts 23 hours and the date never repeats or skips", () => {
    // Midnight of 27.09 is still on NZST (UTC+12): 2026-09-26 12:00 UTC.
    expect(at("2026-09-26T11:59:59Z")).toBe("2026-09-26");
    expect(at("2026-09-26T12:00:00Z")).toBe("2026-09-27");
    // The switch moment itself and one second before it: the same date.
    expect(at("2026-09-26T13:59:59Z")).toBe("2026-09-27");
    expect(at("2026-09-26T14:00:00Z")).toBe("2026-09-27");
    // The next midnight is on NZDT (UTC+13): 2026-09-27 11:00 UTC, 23 hours after the previous one.
    expect(at("2026-09-27T10:59:59Z")).toBe("2026-09-27");
    expect(at("2026-09-27T11:00:00Z")).toBe("2026-09-28");
  });

  it("ARC-03@poc FR 7: the autumn switch (2027-04-03 14:00 UTC, 03:00 → 02:00) — the day 04.04 lasts 25 hours", () => {
    expect(at("2027-04-03T10:59:59Z")).toBe("2027-04-03");
    expect(at("2027-04-03T11:00:00Z")).toBe("2027-04-04");
    expect(at("2027-04-03T13:59:59Z")).toBe("2027-04-04");
    expect(at("2027-04-03T14:00:00Z")).toBe("2027-04-04");
    // The next midnight is on NZST (UTC+12): 2027-04-04 12:00 UTC, 25 hours later.
    expect(at("2027-04-04T11:59:59Z")).toBe("2027-04-04");
    expect(at("2027-04-04T12:00:00Z")).toBe("2027-04-05");
  });
});

describe("ACC-04@accounts FR 7: the space's idle timeout is 5 to 60 whole minutes", () => {
  it("ACC-04@accounts AC8: takes 5, 15 and 60; refuses 4, 61 and a fraction", () => {
    expect([5, 15, 60].map(spaceIdleMinutes)).toEqual([5, 15, 60]);
    expect([4, 61, 30.5, Number.NaN].map(spaceIdleMinutes)).toEqual([null, null, null, null]);
  });
});

describe("C11 part 2c (ARC-03 FR 7): the moment a space's day ends", () => {
  it.each([
    ["UTC", "2026-02-10", "2026-02-11T00:00:00.000Z"],
    ["Pacific/Kiritimati", "2026-02-10", "2026-02-10T10:00:00.000Z"],
    ["Etc/GMT+12", "2026-02-10", "2026-02-11T12:00:00.000Z"],
    // Europe/Kyiv moves its clocks on 29 March 2026: that day is 23 hours long.
    ["Europe/Kyiv", "2026-03-28", "2026-03-28T22:00:00.000Z"],
    ["Europe/Kyiv", "2026-03-29", "2026-03-29T21:00:00.000Z"],
  ])("C11 part 2c: in %s the day %s ends at %s", (zone, date, end) => {
    const at = nextDayStart(zone, date);
    expect(at.toISOString()).toBe(end);
    expect(spaceToday(zone, at) > date).toBe(true);
    expect(spaceToday(zone, new Date(at.getTime() - 1000))).toBe(date);
  });
});
