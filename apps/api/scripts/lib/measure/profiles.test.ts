// The check of the bank format descriptions (ENG-12@engine AC4, AC20, AC21). Invented banks and files.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import {
  ENABLED,
  PROFILES,
  type Profile,
} from "../../../src/modules/file-parsers/domain/engine/profiles/index.ts";
import { cardDifference, checkProfiles, PROFILE_FILES, profileTable } from "./profiles.ts";

const folders: string[] = [];
afterAll(() => folders.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

type Operations = readonly (readonly [string, string])[];

const TRUTH: Operations = [
  ["2026-01-13", "-12.40"],
  ["2026-01-14", "8.15"],
  ["2026-01-15", "-3.05"],
];
const SIGNED = ["Date;Description;Amount", "13.01.2026;a;-12,40", "14.01.2026;b;8,15", "15.01.2026;c;-3,05"];
const PAIR = [
  "Date;Description;Debit;Credit",
  "13.01.2026;a;12,40;",
  "14.01.2026;b;;8,15",
  "15.01.2026;c;3,05;",
];

const profile = (more: Partial<Profile> = {}): Profile => ({
  id: "invented-bank#0",
  institution: "Invented",
  country: "NL",
  headers: ["Date", "Description", "Amount"],
  primaryDate: 0,
  amount: 2,
  balance: null,
  dateOrder: "dmy",
  number: "comma",
  direction: "as-marked",
  confidence: "confirmed",
  ...more,
});

const paired = (more: Partial<Profile> = {}): Profile =>
  profile({
    headers: ["Date", "Description", "Debit", "Credit"],
    amount: { out: 2, in: 3 },
    direction: null,
    ...more,
  });

function folder(lines: readonly string[] | null = SIGNED, operations = TRUTH, stem = "invented-bank.0") {
  const dir = mkdtempSync(join(tmpdir(), "profiles-"));
  folders.push(dir);
  writeFileSync(join(dir, "SOURCES.md"), "| Ключ | Банк |\n| --- | --- |\n| help | Invented |\n");
  if (lines) {
    writeFileSync(join(dir, `${stem}.csv`), `${lines.join("\n")}\n`);
    const expected = {
      source: "help",
      uploadedOn: "2026-12-26",
      operations: operations.map(([date, amount]) => ({ date, amount })),
    };
    writeFileSync(join(dir, `${stem}.expected.json`), JSON.stringify(expected));
  }
  return dir;
}

const problems = (own: Profile, dir = folder()) => checkProfiles(dir, [own], [own.id]).problems;

describe("check of the bank format descriptions", () => {
  it("ENG-12@engine AC4: a description that reads its file right passes, a single column and a pair", () => {
    expect(problems(profile())).toEqual([]);
    expect(problems(paired(), folder(PAIR))).toEqual([]);
  });

  it.each([
    ["the date order", profile({ dateOrder: "mdy" }), SIGNED],
    ["the amount column", profile({ amount: 1 }), SIGNED],
    [
      "the sides of a pair",
      paired({ headers: ["Date", "Description", "Xa", "Yb"], amount: { out: 3, in: 2 } }),
      ["Date;Description;Xa;Yb", ...PAIR.slice(1)],
    ],
    ["the direction", profile({ direction: "reversed" }), SIGNED],
    ["the decimal mark", profile({ number: "dot" }), SIGNED],
  ])(
    "ENG-12@engine AC4: a silent error in %s makes the check red and names the description",
    (_, own, file) => {
      const [first, ...rest] = problems(own, folder(file));
      expect(first).toContain("invented-bank#0");
      expect(first).toContain("не проходить");
      expect(rest).toEqual([]);
    },
  );

  it("ENG-12@engine AC4: a file that could not refute a statement is red and names it", () => {
    const whole = ["Date;Description;Amount", "13.01.2026;a;-12", "14.01.2026;b;8", "15.01.2026;c;-3"];
    const truth: Operations = [
      ["2026-01-13", "-12"],
      ["2026-01-14", "8"],
      ["2026-01-15", "-3"],
    ];
    expect(problems(profile(), folder(whole, truth))).toEqual([
      "Опис invented-bank#0: не проходить: файл не перевіряє десятковий знак",
    ]);
  });

  it("ENG-12@engine AC4: a file of other headers and a file of no description are red", () => {
    const other = folder(["Date;Text;Amount", ...SIGNED.slice(1)]);
    expect(problems(profile(), other)[0]).toContain("заголовки файлу");
    const unknown = folder(SIGNED, TRUTH, "nobody.0");
    expect(checkProfiles(unknown, [profile()], []).problems).toEqual([
      "Опис nobody.0: не проходить: файл без опису з таким id",
    ]);
  });

  it("ENG-12@engine AC20: a description that is off is told and never red; the real folder is green", () => {
    const off = checkProfiles(folder(), [profile({ direction: "reversed" })], []);
    expect(off.problems).toEqual([]);
    expect(off.lines[0]).toContain("invented-bank#0 (вимкнений): не проходить");
    expect(profileTable(folder(), [profile()])).toEqual({ "invented-bank#0": { ok: true } });
    expect(checkProfiles().problems).toEqual([]);
    expect(PROFILES).toHaveLength(254);
  });

  it("ENG-12@engine AC4: a column lost because the columns moved under a repeated name is red", () => {
    const own = profile({ headers: ["Date", "Description", "Amount", "Amount"] });
    const moved = [
      "Description;Date;Amount;Amount",
      "a;13.01.2026;-12,40;x",
      "b;14.01.2026;8,15;y",
      "c;15.01.2026;-3,05;z",
    ];
    expect(problems(own, folder(moved))).toEqual([
      "Опис invented-bank#0: не проходить: колонку опису не визначено в такому порядку колонок: сума",
    ]);
  });

  it("ENG-12@engine AC4: the enabled descriptions are exactly those whose files are here and pass", () => {
    const table = profileTable();
    expect(Object.keys(table).sort()).toEqual([...ENABLED].sort());
    expect(Object.values(table).filter((verdict) => !verdict.ok)).toEqual([]);
  });

  // At run time all enabled ones act together: of one header line only what they say alike.
  it.each([...ENABLED])("ENG-12@engine FR 8: with all enabled descriptions %s reads right", (id) => {
    const stem = join(PROFILE_FILES, id.replace("#", "."));
    const expected = JSON.parse(readFileSync(`${stem}.expected.json`, "utf8"));
    expect(cardDifference(readFileSync(`${stem}.csv`), expected)).toBeNull();
  });

  it("ENG-12@engine AC21: an enabled description without its check file is red and named", () => {
    expect(problems(profile(), folder(null))).toEqual([
      "Опис invented-bank#0: увімкнений без файлу перевірки",
    ]);
  });
});
