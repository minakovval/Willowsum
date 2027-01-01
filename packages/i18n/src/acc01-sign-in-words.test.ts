import { describe, expect, it } from "vitest";
import { CATALOGUES } from "./index.ts";

/** Words the owner chose on 2026-12-30 (#2736, groups 15–17): «пошта», «акаунт», plain sign-in errors. */
const entries = Object.entries(CATALOGUES.uk as Readonly<Record<string, string>>);
/** The statement import has its own words (the next parts of the same task). */
const IMPORT = /^(import\w*|history|reparse|reimport)\./;

describe("ACC-01: «пошта», «акаунт» and plain sign-in errors", () => {
  it("no «email» or «обліковий запис» in the app texts", () => {
    const found = entries.filter(([key, value]) => {
      if (IMPORT.test(key)) return false;
      // The sample address and the {email} placeholder are not words.
      const text = value.replaceAll("name@example.com", "").replaceAll("{email}", "");
      return /e-?mail|імейл|емейл|облікови[йхм]?[ ’а-яіїє]* запис/i.test(text);
    });
    expect(found).toEqual([]);
  });

  it("sign-in errors do not say «недійсний», «неправильний» or «невірний»", () => {
    const found = entries.filter(
      ([key, value]) => /^(auth|stepUp)\./.test(key) && /недійсн|неправильн|невірн/i.test(value),
    );
    expect(found).toEqual([]);
  });

  it("titles of the sign-in screens and messages have no full stop", () => {
    const titles = entries.filter(([key]) => /^auth\..*Title$/i.test(key));
    expect(titles.length).toBeGreaterThan(5);
    expect(titles.filter(([, value]) => value.endsWith("."))).toEqual([]);
  });
});
