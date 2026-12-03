import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import type { LibraryFile } from "../domain/index.ts";
import { checkLibrarySource, regressSample } from "./index.ts";
import { readTemplateSources, sampleFor } from "../../../../scripts/lib/import-library.ts";

/**
 * IMP-10@PoC FR 11 (and FR 3, its auto-apply part): before the release the library holds published templates of the
 * statements of every bank of the family — monobank, Revolut, BBVA and Raiffeisen Україна — one per CSV or Excel format
 * the bank gives, auto-apply on, valid on the release day; each has a synthetic sample (tools/synthetic family.ts) in the
 * CI regression that reads with 0 silent critical errors. The files are the repository's own; no database.
 */
const RELEASE_DAY = "2026-12-03";
const FAMILY_BANKS = ["monobank", "Revolut", "BBVA", "Raiffeisen Bank Ukraine"] as const;

const templates: LibraryFile[] = readTemplateSources().map((source) => {
  const checked = checkLibrarySource(source);
  if (!checked.ok) throw new Error(`${source.file} is invalid`);
  return checked.checked.file;
});
const ofBank = (bank: string) => templates.filter((t) => t.institution === bank);
const parser = isolatedStatementParser();

describe("IMP-10@PoC FR 11: the family's banks in the library", () => {
  it("IMP-10@PoC FR 11: each of monobank, Revolut, BBVA and Raiffeisen Україна has a published template valid on the release day, with auto-apply on", () => {
    for (const bank of FAMILY_BANKS) {
      const live = ofBank(bank).filter(
        (t) =>
          t.status === "published" &&
          !t.withdrawn &&
          t.validFrom <= RELEASE_DAY &&
          (t.validTo === null || t.validTo >= RELEASE_DAY),
      );
      expect(live.length, bank).toBeGreaterThan(0);
      // FR 3 (owner's decision 2026-11-20): auto-apply is on for these four banks' templates.
      for (const t of live) expect(t.autoApply, t.key).toBe(true);
    }
  });

  it("IMP-10@PoC FR 11: one template per format a bank gives — monobank CSV, Revolut CSV, BBVA Excel (account and loan), Raiffeisen CSV — each a format of its own", () => {
    const formats = (bank: string) =>
      ofBank(bank)
        .map((t) => t.key.split(".").pop())
        .sort();
    expect(formats("monobank")).toEqual(["csv"]);
    expect(formats("Revolut")).toEqual(["csv"]);
    expect(formats("BBVA")).toEqual(["xlsx", "xlsx"]);
    expect(formats("Raiffeisen Bank Ukraine")).toEqual(["csv"]);
    const fingerprints = FAMILY_BANKS.flatMap((bank) => ofBank(bank).map((t) => t.fingerprint));
    expect(new Set(fingerprints).size).toBe(fingerprints.length);
  });

  it("IMP-10@PoC AC10: the CI regression holds a synthetic sample of each bank's template, and each reads with 0 silent critical errors", async () => {
    for (const bank of FAMILY_BANKS) {
      for (const t of ofBank(bank)) {
        const sample = sampleFor(t.key);
        expect(sample?.expected?.rows.length, t.key).toBeGreaterThan(0);
        const result = await regressSample(
          parser,
          t,
          new Uint8Array(readFileSync(sample!.path)),
          sample!.expected!,
        );
        expect(result, t.key).toEqual({ problems: [], silent: 0 });
      }
    }
  }, 60_000);
});
