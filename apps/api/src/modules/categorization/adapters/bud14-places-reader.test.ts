import type * as NodeFs from "node:fs/promises";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writePlacesBase } from "../../../../test/places-base.ts";
import { shopKey } from "../domain/known-shop-key.ts";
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

describe("BUD-14@main-flows AC26: the cities built into the product", () => {
  it("are read once, folded as the base's names, with the country, the cell and the people of each", async () => {
    const cities = await reader.cities();
    expect(await reader.cities()).toBe(cities);
    expect(cities("madrid").find((city) => city.country === "ES")).toMatchObject({
      cell: 1304 * 3600 + 1762,
    });
    for (const name of ["Київ", "Киев", "Kyiv", "Львів", "Умань"])
      expect(
        cities(shopKey(name)).map((city) => city.country),
        name,
      ).toContain("UA");
    expect(cities("valencia").length).toBeGreaterThan(1);
    expect(cities("zielony koszyk")).toEqual([]);
  });

  it("every name in the file is folded as shopKey folds a bank's text now, so the look-up can find it", () => {
    const { countries } = JSON.parse(readFileSync(new URL("./cities.json", import.meta.url), "utf8")) as {
      countries: Record<string, [string, number, number][]>;
    };
    const names = Object.values(countries).flatMap((cities) => cities.flatMap(([list]) => list.split("|")));
    expect(names.length).toBeGreaterThan(30_000);
    expect(names.filter((name) => shopKey(name) !== name)).toEqual([]);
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

  it("a file longer than index.json says, or outside the directory", async () => {
    const base = path.join(dir, "base");
    mkdirSync(base);
    const inner = placesReader(base);
    try {
      await writePlacesBase(base, { PL: { Koszyk: ["cafes"] }, CZ: { Koszyk: ["cafes"] } });
      writeFileSync(path.join(base, "PL.places"), "x", { flag: "a" });
      expect(await inner.find("Koszyk", ["PL"])).toBeNull();
      // An index that names a path as a country.
      renameSync(path.join(base, "CZ.places"), path.join(dir, "CZ.places"));
      const index = JSON.parse(readFileSync(path.join(base, "index.json"), "utf8"));
      index.countries["../CZ"] = index.countries.CZ;
      writeFileSync(path.join(base, "index.json"), JSON.stringify(index));
      expect(await inner.find("Koszyk", ["../CZ"])).toEqual([]);
    } finally {
      await inner.close();
    }
  });

  it("reads the new release once index.json changes", async () => {
    await writePlacesBase(dir, base, { label: "one" });
    expect(await reader.find("Koszyk", ["PL"])).toEqual(["cafes"]);
    await writePlacesBase(dir, { PL: { Koszyk: ["groceries", "groceries"] } }, { label: "release-two" });
    expect(await reader.find("Koszyk", ["PL"])).toEqual(["groceries", "groceries"]);
  });
});

describe("BUD-14@main-flows AC19: many imported rows asked at once", () => {
  const countries = ["PL", "CZ", "SK", "HU"];
  const base = Object.fromEntries(countries.map((cc) => [cc, { Koszyk: ["cafes" as const] }]));
  const all = ["cafes", "cafes", "cafes", "cafes"];
  const twenty = () => Array.from({ length: 20 }, () => reader.find("Koszyk", countries));

  it("the first look-ups after a start all get the answer", async () => {
    await writePlacesBase(dir, base);
    expect(await Promise.all(twenty())).toEqual(Array.from({ length: 20 }, () => all));
  });

  it("look-ups under way while a new release lands all get an answer", async () => {
    await writePlacesBase(dir, base, { label: "r0" });
    const next = path.join(dir, "next");
    for (let release = 1; release <= 5; release++) {
      mkdirSync(next);
      await writePlacesBase(next, base, { label: "r".repeat(release + 1) });
      const before = twenty();
      // As the download does it: each file renamed over the old one, here all of them at once.
      await new Promise((resolve) => setImmediate(resolve));
      for (const file of readdirSync(next)) renameSync(path.join(next, file), path.join(dir, file));
      rmSync(next, { recursive: true });
      const answers = await Promise.all([...before, ...twenty()]);
      expect(answers).toEqual(Array.from({ length: 40 }, () => all));
    }
  });
});

describe("BUD-14@main-flows AC26: cities that could not be read", () => {
  it("a failed read is not kept: the next look-up reads again", async () => {
    vi.resetModules();
    let fail = true;
    vi.doMock("node:fs/promises", async (original) => {
      const fs = await original<typeof NodeFs>();
      return {
        ...fs,
        readFile: (...args: Parameters<typeof fs.readFile>) =>
          fail ? Promise.reject(new Error("no file")) : fs.readFile(...args),
      };
    });
    try {
      const reader = (await import("./places.ts")).placesReader("/absent");
      await expect(reader.cities()).rejects.toThrow("no file");
      fail = false;
      expect((await reader.cities())(shopKey("Madrid")).length).toBeGreaterThan(0);
    } finally {
      vi.doUnmock("node:fs/promises");
    }
  });
});
