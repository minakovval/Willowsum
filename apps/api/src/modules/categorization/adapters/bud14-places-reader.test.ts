import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writePlacesBase } from "../../../../test/places-base.ts";
import { placesReader } from "./places.ts";

/** BUD-14@main-flows FR 11: the reader of the base of places over files written by `tools/places`. Synthetic data. */
let dir: string;
let reader: ReturnType<typeof placesReader>;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "ws-places-"));
  reader = placesReader(dir);
});
afterEach(async () => {
  await reader.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("BUD-14@main-flows AC19: every place of exactly this name in the countries", () => {
  it("finds by the name as shopKey folds it, in each country asked, among many records", async () => {
    const many = Object.fromEntries(
      Array.from({ length: 700 }, (_, i) => [`Sklep ${i}x`, ["groceries"] as const]),
    );
    await writePlacesBase(dir, {
      PL: { ...many, "Zielony Koszyk": ["cafes", "cafes"], "Duża Sieć": Array<"cafes">(1200).fill("cafes") },
      CZ: { "Zielony Koszyk": ["other"] },
    });
    expect(await reader.find("ZIELONY  KOSZYK", ["PL"])).toEqual(["cafes", "cafes"]);
    expect([...(await reader.find("Zielony Koszyk", ["PL", "CZ"]))!].sort()).toEqual([
      "cafes",
      "cafes",
      "other",
    ]);
    expect(await reader.find("Duża Sieć", ["PL"])).toHaveLength(1200);
    for (const i of [0, 350, 699]) expect(await reader.find(`Sklep ${i}x`, ["PL"])).toEqual(["groceries"]);
    expect(await reader.find("Zielony", ["PL"])).toEqual([]);
    // A country the base has no place of, and no country at all.
    expect(await reader.find("Zielony Koszyk", ["VA", "../PL"])).toEqual([]);
    expect(await reader.find("Zielony Koszyk", [])).toEqual([]);
  });

  it("narrows to a set of cells (the city, the next part)", async () => {
    await writePlacesBase(
      dir,
      { PL: { "Zielony Koszyk": ["cafes", "groceries"] } },
      { cellOfPlace: (i) => 100 + i },
    );
    expect(await reader.find("Zielony Koszyk", ["PL"], new Set([101]))).toEqual(["groceries"]);
    expect(await reader.find("Zielony Koszyk", ["PL"], new Set([7]))).toEqual([]);
  });
});

describe("BUD-14@main-flows AC23: a base that cannot answer is «not known», never a failure", () => {
  const base = { PL: { Koszyk: ["cafes"] }, CZ: { Koszyk: ["cafes"] } } as const;

  it("no directory, no index.json, an unreadable index.json", async () => {
    expect(await placesReader(path.join(dir, "absent")).find("Koszyk", ["PL"])).toBeNull();
    expect(await reader.find("Koszyk", ["PL"])).toBeNull();
    writeFileSync(path.join(dir, "index.json"), "{");
    expect(await reader.find("Koszyk", ["PL"])).toBeNull();
  });

  it("a missing, cut or foreign country file: the whole question is not known, and it is read once it is there", async () => {
    await writePlacesBase(dir, base);
    rmSync(path.join(dir, "CZ.places"));
    expect(await reader.find("Koszyk", ["PL", "CZ"])).toBeNull();
    expect(await reader.find("Koszyk", ["PL"])).toEqual(["cafes"]);
    writeFileSync(path.join(dir, "CZ.places"), "not a places file, but long enough to hold a header");
    expect(await reader.find("Koszyk", ["CZ"])).toBeNull();
    await writePlacesBase(dir, base);
    expect(await reader.find("Koszyk", ["PL", "CZ"])).toEqual(["cafes", "cafes"]);
  });

  it("a cut file and a file of another release", async () => {
    await writePlacesBase(dir, base, { label: "old" });
    const stale = readFileSync(path.join(dir, "PL.places"));
    truncateSync(path.join(dir, "PL.places"), 30);
    expect(await reader.find("Koszyk", ["PL"])).toBeNull();
    await writePlacesBase(dir, base, { label: "new" });
    writeFileSync(path.join(dir, "PL.places"), stale);
    expect(await reader.find("Koszyk", ["PL"])).toBeNull();
  });

  it("reads the new release once index.json changes", async () => {
    await writePlacesBase(dir, base, { label: "one" });
    expect(await reader.find("Koszyk", ["PL"])).toEqual(["cafes"]);
    await writePlacesBase(dir, { PL: { Koszyk: ["groceries", "groceries"] } }, { label: "release-two" });
    expect(await reader.find("Koszyk", ["PL"])).toEqual(["groceries", "groceries"]);
  });
});
