import { existsSync, readFileSync } from "node:fs";
import { isCurrencyCode } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { PINNED } from "../../../../../../test/engine-reference.pinned.test-helper.ts";
import { readContents } from "./contents.test-helper.ts";
import { rowChanges, tableProblem } from "./diff.test-helper.ts";
import { REFERENCE_TABLES, type ReferenceTableName } from "./tables.ts";

const CONTENTS = readContents();
const NAMES = Object.keys(REFERENCE_TABLES) as ReferenceTableName[];
const PAGE_LINES = readFileSync(new URL("./SOURCES.md", import.meta.url), "utf8").match(/^- `.*$/gm) ?? [];
const PAGES = new Map(
  PAGE_LINES.map((line) => /^- `(\w+)`: <(.+)>$/.exec(line)).map((m) => [m?.[1] ?? "", m?.[2] ?? ""]),
);
const REPOSITORY = new URL("../../../../../../../../", import.meta.url);

describe("ENG-12@engine FR 6: versions and sources of the tables of rules", () => {
  it("ENG-12@engine FR 6: every table is read and pinned", () => {
    expect(Object.keys(CONTENTS)).toEqual(NAMES);
    expect(Object.keys(PINNED)).toEqual(NAMES);
  });

  it.each(NAMES)("ENG-12@engine FR 6: %s has a version and a source", (name) => {
    const { version, sources } = REFERENCE_TABLES[name];
    expect(version).not.toBe("");
    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources) {
      const address = PAGES.get(source) ?? "";
      expect(address.startsWith("https://") || existsSync(new URL(address, REPOSITORY)), source).toBe(true);
    }
  });

  it("ENG-12@engine FR 6: every page of SOURCES.md is named once and used by a table", () => {
    const used = new Set(NAMES.flatMap((name) => [...REFERENCE_TABLES[name].sources]));
    expect([...PAGES.keys()].sort()).toEqual([...used].sort());
    expect(PAGES.size).toBe(PAGE_LINES.length);
  });

  it.each(NAMES)("ENG-12@engine FR 6: %s is the pinned one", (name) => {
    const table = { version: REFERENCE_TABLES[name].version, rows: CONTENTS[name] };
    expect(tableProblem(name, PINNED[name], table)).toBeNull();
  });

  it("ENG-12@engine FR 6: the codes left out of ISO 4217 are unknown, the kept ones are known", () => {
    const { leftOut, kept } = REFERENCE_TABLES.currencies;
    for (const [code, reason] of Object.entries(leftOut)) {
      expect(isCurrencyCode(code), code).toBe(false);
      expect(reason, code).not.toBe("");
    }
    for (const [code, reason] of Object.entries(kept)) {
      expect(CONTENTS.currencies, code).toHaveProperty(code);
      expect(reason, code).not.toBe("");
    }
  });
});

describe("ENG-12@engine AC 6: an update of the ISO 4217 table", () => {
  const before = { version: "2026-01-01", rows: { AAA: "2", BBB: "0", CCC: "3" } };
  const rows = { AAA: "2", BBB: "2", DDD: "0" };
  const list = "added DDD: 0; removed CCC: 3; BBB: 0 → 2";

  it("ENG-12@engine AC 6: lists the added, removed and changed currencies under a new version", () => {
    expect(tableProblem("currencies", before, { version: "2026-02-01", rows })).toBe(
      `currencies: new version 2026-02-01, pin it; ${list}`,
    );
  });

  it("ENG-12@engine AC 6: lists them when the version was not changed", () => {
    expect(tableProblem("currencies", before, { version: before.version, rows })).toBe(
      `currencies: changed without a new version; ${list}`,
    );
  });

  it("ENG-12@engine AC 6: names the changed currencies of our own table", () => {
    const updated = Object.fromEntries(
      Object.entries(CONTENTS.currencies).filter(([code]) => code !== "XCG"),
    );
    expect(rowChanges(CONTENTS.currencies, { ...updated, JPY: "2", QQQ: "2" })).toEqual([
      "added QQQ: 2",
      "removed XCG: 2",
      "JPY: 0 → 2",
    ]);
  });

  it("ENG-12@engine FR 6: a new version alone is pinned too", () => {
    expect(tableProblem("currencies", before, { ...before, version: "2026-02-01" })).toBe(
      "currencies: new version 2026-02-01, pin it; no change of contents",
    );
    expect(tableProblem("currencies", before, before)).toBeNull();
  });
});
