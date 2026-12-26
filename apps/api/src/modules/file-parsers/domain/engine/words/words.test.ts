import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { BALANCE_PHRASES, DIRECTION_MARKS, DIRECTION_WORDS, TOTAL_PHRASES } from "../table/figure-words.ts";
import { FIGURE_ADDITIONS } from "./figures-additions.ts";
import { DICTIONARIES, normalizeHeader, rolesOfHeader } from "./roles.ts";
import { PINNED } from "../../../../../../test/engine-words.pinned.test-helper.ts";
import { flatten, wordChanges } from "./words.diff.test-helper.ts";

const LANGUAGES = "en de fr es pt it nl pl cs sk ro hu el sv da nb fi uk".split(" ");
const PAGE_LINES = readFileSync(new URL("./SOURCES.md", import.meta.url), "utf8").match(/^- .*$/gm) ?? [];
const PAGES = new Map(
  PAGE_LINES.map((line) => /^- `(\w+)`: <(.+)>$/.exec(line)).map((m) => [m?.[1] ?? "", m?.[2] ?? ""]),
);
const LOCAL = ["en-GB", "en-US", "en-CA", "fr-CA"];
const all = DICTIONARIES as Readonly<Record<string, (typeof DICTIONARIES)[keyof typeof DICTIONARIES]>>;

const groups = (name: string): [string, readonly string[]][] => [
  ...Object.entries(all[name]!.headers).map(([k, v]): [string, readonly string[]] => [`headers.${k}`, v]),
  ...Object.entries(all[name]!.states).map(([k, v]): [string, readonly string[]] => [`states.${k}`, v]),
];

describe("ENG-06@engine FR 2: the dictionaries of column words", () => {
  it("ENG-06@engine FR 2: covers the 17 languages and Ukrainian, local banks apart", () => {
    expect(Object.keys(all).sort()).toEqual([...LANGUAGES, ...LOCAL].sort());
    expect(LANGUAGES.length).toBeGreaterThanOrEqual(18);
  });

  it("ENG-12@engine FR 6: no pinned table disappears", () => {
    const names = [...Object.keys(all), ...Object.keys(FIGURE_ADDITIONS).map((k) => `figures:${k}`)];
    expect(names.sort()).toEqual(Object.keys(PINNED).sort());
  });

  it.each(LANGUAGES)("ENG-06@engine FR 2: %s has a date, an amount, a description and a balance", (name) => {
    const { headers } = all[name]!;
    for (const role of ["date", "amount", "description", "balance"] as const) {
      expect(headers[role]?.length, `${name}.${role}`).toBeGreaterThan(0);
    }
  });

  it.each([...LANGUAGES, ...LOCAL])("ENG-06@engine FR 2: %s has normalised words, none twice", (name) => {
    for (const [group, words] of groups(name)) {
      expect(new Set(words).size, group).toBe(words.length);
      for (const word of words) {
        expect(word, group).toBe(word.toLowerCase());
        expect(normalizeHeader(word), group).toBe(word);
      }
    }
  });

  it("ENG-12@engine FR 6: a word marked as not seen in the sources is a word of its table", () => {
    for (const table of [...Object.values(all), ...Object.values(FIGURE_ADDITIONS)]) {
      const words = new Set(flatten(table).map((entry) => entry.slice(entry.indexOf(":") + 1)));
      for (const word of table.unverified) expect(words).toContain(word);
    }
  });

  it("ENG-06@engine FR 2: figure additions repeat nothing of the figure words", () => {
    const known = {
      balance: BALANCE_PHRASES,
      total: TOTAL_PHRASES,
      in: [...DIRECTION_WORDS.in, ...DIRECTION_MARKS.in],
      out: [...DIRECTION_WORDS.out, ...DIRECTION_MARKS.out],
      neutral: DIRECTION_MARKS.neutral,
    };
    for (const [language, added] of Object.entries(FIGURE_ADDITIONS)) {
      for (const [group, printed] of Object.entries(known)) {
        const words = added[group as keyof typeof known];
        expect(new Set(words).size, `${language}.${group}`).toBe(words.length);
        for (const word of words) {
          expect(printed, `${language}.${group}`).not.toContain(word);
          expect(normalizeHeader(word)).toBe(word);
          expect(["transfer", "balance"]).not.toContain(word);
        }
      }
    }
  });
});

describe("ENG-12@engine FR 6: versions, sources and the difference of an update", () => {
  const tables = {
    ...all,
    ...Object.fromEntries(Object.entries(FIGURE_ADDITIONS).map(([k, v]) => [`figures:${k}`, v])),
  };

  it.each(Object.entries(tables))("ENG-12@engine FR 6: %s has a version and 1 to 3 sources", (_, table) => {
    expect(table.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(table.sources.length).toBeGreaterThanOrEqual(1);
    expect(table.sources.length).toBeLessThanOrEqual(3);
    for (const source of table.sources) expect(PAGES.get(source), source).toMatch(/^https:\/\/\S+$/);
  });

  it("ENG-12@engine FR 6: every page of SOURCES.md is named once and used by a table", () => {
    const used = new Set(Object.values(tables).flatMap((table) => [...table.sources]));
    expect([...PAGES.keys()].sort()).toEqual([...used].sort());
    expect(PAGES.size).toBe(PAGE_LINES.length);
  });

  it.each(Object.entries(tables))("ENG-12@engine FR 6: %s is the pinned one", (name, table) => {
    const pinned = PINNED[name];
    const words = flatten(table);
    expect(pinned, `${name}: not pinned`).toBeDefined();
    const changes = wordChanges(pinned!.words, words);
    if (pinned!.version === table.version) {
      expect(changes, `${name}: words changed without a new version`).toEqual({ added: [], removed: [] });
    } else {
      expect.fail(`${name}: new version ${table.version}, pin it; ${JSON.stringify(changes)}`);
    }
  });

  it("ENG-12@engine FR 6: the difference names the added and removed words", () => {
    expect(wordChanges(["headers.date:a", "headers.date:b"], ["headers.date:b", "headers.date:c"])).toEqual({
      added: ["headers.date:c"],
      removed: ["headers.date:a"],
    });
  });
});

describe("ENG-06@engine FR 2: the roles a header can stand for", () => {
  const roles = (header: string, language: string) =>
    rolesOfHeader(header)
      .filter((m) => m.language === language)
      .map((m) => m.role)
      .sort();

  it("ENG-06@engine FR 2: gives every role of an ambiguous word", () => {
    expect(roles("Valuta", "it")).toEqual(["currency", "value"]);
    expect(roles("Valuta", "de")).toEqual(["value"]);
    expect(roles("Valuta", "nl")).toEqual(["currency"]);
    expect(roles("Buchungstext", "de")).toEqual(["description", "type"]);
  });

  it("ENG-06@engine FR 2: reads case, spaces, punctuation, diacritics and a currency in brackets", () => {
    expect(roles("  VALUE   DATE: ", "en")).toEqual(["value"]);
    expect(roles("Paid out (£)", "en-GB")).toEqual(["debit"]);
    expect(roles("Betrag [EUR]", "de")).toEqual(["amount"]);
    expect(roles("Kwota (zł)", "pl")).toEqual(["amount"]);
    expect(roles("Zustatek", "cs")).toEqual(["balance"]);
    expect(roles("Zu\u030Astatek", "cs")).toEqual(["balance"]);
    expect(roles("CAD$", "en-CA")).toEqual(["amount"]);
  });

  it("ENG-06@engine FR 2: compares the whole header only and keeps Cyrillic letters apart", () => {
    expect(rolesOfHeader("Amount of loyalty points")).toEqual([]);
    expect(rolesOfHeader("Balance (points)")).toEqual([]);
    expect(rolesOfHeader("")).toEqual([]);
    expect(roles("Залишок", "uk")).toEqual(["balance"]);
    expect(normalizeHeader("й")).not.toBe(normalizeHeader("и"));
  });

  it("ENG-06@engine FR 2: a Cyrillic letter never loses its mark in the lookup", () => {
    expect(rolesOfHeader("Дата операції")).not.toEqual([]);
    expect(rolesOfHeader("Дата операціі")).toEqual([]);
  });

  it("ENG-06@engine FR 2: gives a word only the role its sources show", () => {
    expect(roles("Αξία", "el")).toEqual(["amount"]);
    expect(roles("Ημερομηνία αξίας", "el")).toEqual(["value"]);
    expect(rolesOfHeader("Maksu")).toEqual([]);
    expect(roles("Palvelumaksu", "fi")).toEqual(["fee"]);
    expect(roles("Account type", "en-CA")).toEqual([]);
  });

  it("ENG-06@engine FR 2: reads the Ukrainian and the Latin «і» of the operation time", () => {
    expect(roles("Дата \u0456 час операції", "uk")).toEqual(["date"]);
    expect(roles("Дата i час операції", "uk")).toEqual(["date"]);
  });

  it("ENG-06@engine FR 2: drops an abbreviated currency in brackets, keeps a sign in brackets", () => {
    expect(roles("Сума (грн.)", "uk")).toEqual(["amount"]);
    expect(roles("Saldo (kr.)", "da")).toEqual(["balance"]);
    expect(normalizeHeader("Amount (-)")).toBe("amount");
    expect(normalizeHeader("Balance (pts.)")).toBe("balance pts");
  });

  it("ENG-06@engine FR 2: the caller cannot change what the next one gets", () => {
    for (const header of ["Valuta", "no such header", "a".repeat(1_001)]) {
      const matches = rolesOfHeader(header);
      expect(Object.isFrozen(matches), header.slice(0, 20)).toBe(true);
      expect(matches.every((match) => Object.isFrozen(match))).toBe(true);
    }
  });

  it("ENG-06@engine FR 2: a header longer than 1 000 signs has no role", () => {
    expect(rolesOfHeader(`date${" ".repeat(996)}`)).not.toEqual([]);
    expect(rolesOfHeader(`date${" ".repeat(997)}`)).toEqual([]);
  });

  it("ENG-06@engine FR 2: a long run of combining marks is never normalised", () => {
    const header = `a${"\u0344".repeat(16_000)}${"\u0323".repeat(15_999)}`;
    const normalize = vi.spyOn(String.prototype, "normalize");
    try {
      expect(rolesOfHeader(header)).toEqual([]);
      expect(normalize).not.toHaveBeenCalled();
    } finally {
      normalize.mockRestore();
    }
  });

  it("ENG-06@engine FR 2: a hostile header of 1 000 or 32 000 signs takes under 50 ms", () => {
    for (const unit of ["(", "( ", "a ", "a\u0301", "[eur", " .", "ß"]) {
      for (const length of [1_000, 32_000]) {
        const header = unit.repeat(length).slice(0, length);
        const started = performance.now();
        rolesOfHeader(header);
        expect(performance.now() - started, JSON.stringify(unit)).toBeLessThan(50);
      }
    }
    expect(rolesOfHeader(`date${" ".repeat(40_000)}`)).toEqual([]);
  });
});
