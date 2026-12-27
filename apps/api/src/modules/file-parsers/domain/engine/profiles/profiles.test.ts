// The bank format descriptions: their data, which table they fit and that they only order a card. Synthetic data.
import { describe, expect, it, vi } from "vitest";

import { digestOf, PINNED_PROFILES } from "../../../../../../test/engine-profiles.pinned.test-helper.ts";
import { sideOfHeader } from "../direction/words.ts";
import { day, input, lines, money } from "../search/fixtures.test-helper.ts";
import { readingsToShow, type Shown, type Variant } from "../search/variants.ts";
import { normalizeHeader } from "../words/roles.ts";
import type * as Words from "../words/roles.ts";
import { PROFILE_LINES, PROFILES_VERSION } from "./data.ts";
import { ENABLED } from "./enabled.ts";
import { claimsFor } from "./match.ts";
import { orderShown } from "./order.ts";
import { ENABLED_PROFILES, parseProfiles, PROFILES, type Profile } from "./table.ts";

vi.mock("../words/roles.ts", async (original) => {
  const real = await original<typeof Words>();
  return { ...real, normalizeHeader: vi.fn(real.normalizeHeader) };
});

const profile = (headers: readonly string[], more: Partial<Profile> = {}): Profile => ({
  id: "invented#0",
  institution: "Invented",
  country: "NL",
  headers,
  primaryDate: null,
  amount: null,
  balance: null,
  dateOrder: null,
  number: null,
  direction: null,
  confidence: "confirmed",
  ...more,
});

/** Numbers of a fixed seed, so that a failing file can be made again. */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

const NAMES = ["Date", "Booked", "Description", "Amount", "Debit", "Credit", "Balance", "Fee", "Qty", "Ref"];

/** A file of random columns: dates that may be read either way, whole and broken figures, pairs, texts. */
function invented(next: (below: number) => number): string[][] {
  const width = 3 + next(4);
  const headers = Array.from({ length: width }, () => NAMES[next(NAMES.length)]!);
  const kinds = Array.from({ length: width }, (_, column) => (column === 0 ? 0 : next(5)));
  const rows = Array.from({ length: 2 + next(4) }, (_, row) =>
    kinds.map((kind) => {
      if (kind === 0) return next(2) ? day(row) : `0${1 + next(9)}.0${1 + next(9)}.2026`;
      if (kind === 1) return money(next(20_000) - 10_000);
      if (kind === 2) return next(2) ? money(next(9_000)) : "";
      if (kind === 3) return `1.${100 + next(900)}`;
      return `Shop ${next(9)}`;
    }),
  );
  return [headers, ...rows];
}

/** Claims drawn with no regard to the file: most are wrong. */
function guessed(next: (below: number) => number, headers: readonly string[]): Profile {
  const column = () => (next(4) ? next(headers.length) : null);
  const [out, into] = [next(headers.length), next(headers.length - 1)];
  const pair = { out, in: into >= out ? into + 1 : into };
  return profile(headers, {
    primaryDate: column(),
    amount: next(3) ? column() : pair,
    balance: column(),
    dateOrder: ([null, "dmy", "mdy", "ymd"] as const)[next(4)]!,
    number: ([null, "dot", "comma"] as const)[next(3)]!,
    direction: ([null, "as-marked", "reversed"] as const)[next(3)]!,
  });
}

const sorted = (variants: readonly Variant[]) => variants.map((variant) => JSON.stringify(variant)).sort();

/** The card without the order of its variants. */
const unordered = (shown: Shown) => {
  if (shown.kind === "rows") return { ...shown, variants: sorted(shown.variants) };
  if (shown.kind !== "fields") return shown;
  return { ...shown, fields: shown.fields.map((own) => ({ ...own, variants: sorted(own.variants) })) };
};

const shownBy = (cells: string[][], profiles: readonly Profile[]) => {
  try {
    return readingsToShow(input(cells), profiles);
  } catch (error) {
    return (error as Error).message;
  }
};

const rows = (shown: Shown) => {
  if (shown.kind !== "rows") throw new Error(shown.kind);
  return shown.variants;
};

const CELLS = lines("Date; Description; Amount", "03.04.2026; Shop A; 12,40", "05.06.2026; Shop B; 8,10");
const HEADERS = ["Date", "Description", "Amount"];
const PAIR = lines("Date; Xa; Yb", "13.01.2026; 12,40; ", "14.01.2026; ; 8,10");

describe("bank format descriptions", () => {
  it("ENG-12@engine AC20: 254 descriptions with unique ids, 103 confirmed and 151 from memory, as pinned", () => {
    expect(PROFILES).toHaveLength(254);
    expect(new Set(PROFILES.map((own) => own.id)).size).toBe(254);
    expect(PROFILES.filter((own) => own.confidence === "confirmed")).toHaveLength(103);
    expect(PROFILES.filter((own) => own.confidence === "memory")).toHaveLength(151);
    expect({ version: PROFILES_VERSION, sha256: digestOf(PROFILE_LINES) }).toEqual(PINNED_PROFILES);
  });

  it("ENG-12@engine AC20: every claimed role names a column of its description, a pair two of them", () => {
    for (const own of PROFILES) {
      const pair = typeof own.amount === "object" && own.amount;
      const claimed = [own.primaryDate, own.balance, ...(pair ? [pair.out, pair.in] : [own.amount])];
      for (const column of claimed) {
        if (column !== null) expect(own.headers[column as number]).toBeTypeOf("string");
      }
      if (pair) expect(pair.out).not.toBe(pair.in);
      if (pair || own.amount === null) expect(own.direction).toBeNull();
    }
    expect(() => parseProfiles('["a","b","NL",["x"],1,null,null,null,null,null,"memory"]')).toThrow();
    expect(() => parseProfiles('["a","b","NL",["x","y"],0,[1,1],null,null,null,null,"memory"]')).toThrow();
  });

  it("ENG-12@engine AC20: the enabled ids are ids of descriptions", () => {
    const ids = new Set(PROFILES.map((own) => own.id));
    expect(ENABLED.filter((id) => !ids.has(id))).toEqual([]);
    expect(ENABLED_PROFILES.map((own) => own.id).sort()).toEqual([...ENABLED].sort());
  });

  it("ENG-12@engine AC20: each description that is off leaves the card as without it", () => {
    const off = PROFILES.filter((own) => !ENABLED.includes(own.id));
    expect(off.length).toBeGreaterThan(0);
    for (const own of off) {
      const cells = [
        [...own.headers],
        own.headers.map((_, i) => (i === 0 ? "03.04.2026" : "12,40")),
        own.headers.map((_, i) => (i === 0 ? "05.06.2026" : "8,10")),
      ];
      // An enabled description of the same header line still acts on such a file; without one, nothing does.
      const namesake = claimsFor(own.headers, ENABLED_PROFILES) !== null;
      expect(readingsToShow(input(cells)), own.id).toEqual(
        readingsToShow(input(cells), namesake ? ENABLED_PROFILES : []),
      );
    }
  }, 60_000);

  it("ENG-12@engine FR 8: any description, also a wrong one, changes nothing but the order", () => {
    const next = random(7);
    let moved = 0;
    for (let file = 0; file < 250; file++) {
      const cells = invented(next);
      const own = guessed(next, cells[0]!);
      const plain = shownBy(cells, []);
      const ordered = shownBy(cells, [own]);
      if (typeof plain === "string" || typeof ordered === "string") {
        expect(ordered).toEqual(plain);
        continue;
      }
      expect(unordered(ordered), JSON.stringify([cells, own])).toEqual(unordered(plain));
      if (JSON.stringify(ordered) !== JSON.stringify(plain)) moved++;
    }
    // Else the check above proves nothing.
    expect(moved).toBeGreaterThan(5);
  }, 60_000);

  it("ENG-12@engine FR 8: the variant the description agrees with stands first", () => {
    const first = (more: Partial<Profile>) => {
      const own = profile(HEADERS, { primaryDate: 0, amount: 2, ...more });
      const [variant] = rows(readingsToShow(input(CELLS), [own]));
      return [variant!.reads[0]!.date, variant!.reads[0]!.amount!.toFixed(2)];
    };
    expect(first({ dateOrder: "dmy", direction: "reversed" })).toEqual(["2026-04-03", "-12.40"]);
    expect(first({ dateOrder: "mdy", direction: "as-marked" })).toEqual(["2026-03-04", "12.40"]);
    expect(first({ dateOrder: "mdy", direction: "reversed" })).toEqual(["2026-03-04", "-12.40"]);
  });

  it("ENG-12@engine FR 8: a pair stands before the single columns, its direction by which side is which", () => {
    for (const [amount, expected] of [
      [{ out: 1, in: 2 }, "-12.40"],
      [{ out: 2, in: 1 }, "12.40"],
    ] as const) {
      const own = profile(["Date", "Xa", "Yb"], { amount });
      const open = readingsToShow(input(PAIR), [own]);
      if (open.kind !== "fields") throw new Error(open.kind);
      expect(open.fields[0]!.variants[0]!.answers.roles!.amount).toEqual({ out: 1, in: 2 });
      const asked = input(PAIR);
      const roles = { amount: { out: 1, in: 2 }, balance: null };
      const answers = { table: asked.table.firstRecord, roles };
      const [first] = rows(readingsToShow({ ...asked, answers }, [own]));
      expect(first!.reads[0]!.amount!.toFixed(2)).toBe(expected);
    }
  });

  it("ENG-12@engine FR 8: the same headers in another order are found, each role by its name", () => {
    const own = profile(HEADERS, { primaryDate: 0, amount: 2, direction: "as-marked" });
    expect(claimsFor(["AMOUNT", "date", "Description"], [own])).toEqual({
      primaryDate: 1,
      amount: 0,
      direction: "as-marked",
    });
  });

  it("ENG-12@engine FR 8: other headers, one more or one fewer column, or fewer than 3 names never fit", () => {
    const own = profile(HEADERS, { amount: 2 });
    for (const headers of [
      ["Date", "Description", "Sum"],
      ["Date", "Description", "Amount", "Balance"],
      ["Date", "Amount"],
      ["Date", "Amount", "Amount"],
    ]) {
      expect(claimsFor(headers, [own])).toBeNull();
    }
    expect(claimsFor(["Date", "Amount"], [profile(["Date", "Amount"], { amount: 1 })])).toBeNull();
    expect(claimsFor(["Date", "", "Amount"], [profile(["Date", "", "Amount"], { amount: 2 })])).toBeNull();
  });

  it("ENG-12@engine FR 8: a repeated or empty name holds its role only in the very same order", () => {
    const own = profile(["Date", "Amount", "Amount", "", "Note"], { primaryDate: 0, amount: 1, balance: 3 });
    expect(claimsFor(["Date", "Amount", "Amount", "", "Note"], [own])).toEqual({
      primaryDate: 0,
      amount: 1,
      balance: 3,
    });
    expect(claimsFor(["Note", "Date", "Amount", "Amount", ""], [own])).toEqual({ primaryDate: 1 });
  });

  it("ENG-12@engine FR 8: of several descriptions of one header line only what all say alike acts", () => {
    const one = profile(HEADERS, { amount: 2, dateOrder: "dmy", number: "comma" });
    const two = profile(HEADERS, { amount: 2, dateOrder: "mdy" });
    expect(claimsFor(HEADERS, [one, two])).toEqual({ amount: 2 });
  });

  it("ENG-12@engine FR 8: descriptions that name a pair differently say neither the pair nor its direction", () => {
    const headers = ["Date", "Debit", "Credit"];
    const one = profile(headers, { primaryDate: 0, amount: { out: 1, in: 2 } });
    const other = profile(headers, { primaryDate: 0, amount: { out: 2, in: 1 } });
    expect(claimsFor(headers, [one, other])).toEqual({ primaryDate: 0 });
    const single = profile(headers, { primaryDate: 0, amount: 1, direction: "as-marked" });
    expect(claimsFor(headers, [one, single])).toEqual({ primaryDate: 0 });
    expect(claimsFor(headers, [single, one])).toEqual({ primaryDate: 0 });
  });

  it("ENG-12@engine FR 8: a table is looked up, and a header of 32000 characters is not even normalized", () => {
    const list = PROFILES.slice();
    claimsFor(HEADERS, list);
    vi.mocked(normalizeHeader).mockClear();
    claimsFor(HEADERS, list);
    expect(normalizeHeader).toHaveBeenCalledTimes(HEADERS.length);
    vi.mocked(normalizeHeader).mockClear();
    expect(claimsFor(["Date", "a".repeat(32_000), "Amount"], list)).toBeNull();
    expect(
      claimsFor(
        Array.from({ length: 32_000 }, () => "Date"),
        list,
      ),
    ).toBeNull();
    expect(normalizeHeader).not.toHaveBeenCalled();
  });

  it("ENG-12@engine FR 8: no enabled pair stands the other way round than its headers name", () => {
    const turned = ENABLED_PROFILES.filter(
      ({ headers, amount }) =>
        amount !== null &&
        typeof amount === "object" &&
        (sideOfHeader(headers[amount.out]!) === "in" || sideOfHeader(headers[amount.in]!) === "out"),
    );
    expect(turned.map(({ id }) => id)).toEqual([]);
  });

  it("ENG-12@engine FR 8: trailing empty headers over empty columns do not matter", () => {
    const own = profile(HEADERS, { primaryDate: 0, amount: 2 });
    const headers = [...HEADERS, "", " "];
    expect(claimsFor(headers, [own], () => false)).toEqual({ primaryDate: 0, amount: 2 });
    // A column that holds data may be another format of the same bank: the description is not used.
    expect(claimsFor(headers, [own], (column) => column === 3)).toBeNull();
    expect(claimsFor(headers, [own])).toBeNull();
    const ends = profile([...HEADERS, ""], { amount: 2 });
    expect(claimsFor(HEADERS, [ends], () => false)).toEqual({ amount: 2 });
    expect(claimsFor([...HEADERS, ""], [ends], () => true)).toEqual({ amount: 2 });
  });

  it("ENG-12@engine FR 8: a card of a file with a trailing delimiter is ordered by its description", () => {
    const own = profile(HEADERS, { primaryDate: 0, amount: 2, dateOrder: "mdy" });
    const file = (last: string) =>
      lines("Date; Description; Amount;", "03.04.2026; Shop A; 12,40;", `05.06.2026; Shop B; 8,10; ${last}`);
    const first = (cells: string[][]) => rows(readingsToShow(input(cells), [own]))[0]!.answers.dateOrder;
    expect(first(file(""))).toBe("mdy");
    expect(first(file("x"))).toBe("dmy");
  });

  it("ENG-12@engine FR 8: a description does not pass a variant that the balance supports better", () => {
    const own = profile(["Date", "Type", "Description", "Amount", "Balance"], {
      amount: 3,
      balance: 4,
      direction: "as-marked",
    });
    // The file prints its signs the other way round, and only that reading adds up.
    const cells = lines(
      "Date; Type; Description; Amount; Balance",
      "13.01.2026; Card; Shop A; 12,50; 987,50",
      "14.01.2026; Card; Shop B; 3,00; 984,50",
      "15.01.2026; Card; Shop C; -500,00; 1484,50",
    );
    const [plain] = rows(readingsToShow(input(cells), []));
    const [first] = rows(readingsToShow(input(cells), [own]));
    expect(plain!.reads[0]!.amount!.isNegative()).toBe(true);
    expect(first).toEqual(plain);
  });

  it("ENG-12@engine FR 8: a description does not pass a variant that the dates support better", () => {
    const own = profile(HEADERS, { primaryDate: 0, amount: 2, dateOrder: "mdy" });
    const cells = lines(
      "Date; Description; Amount",
      "05.01.2026; Shop A; 12,40",
      "03.02.2026; Shop B; 8,10",
      "04.03.2026; Shop C; 9,10",
    );
    expect(rows(readingsToShow(input(cells), [own]))[0]!.answers.dateOrder).toBe("dmy");
  });

  it("ENG-12@engine FR 8: an agreeing variant moves only past those that are not better supported", () => {
    const variants = ["a", "b", "c", "d"].map((number) => ({
      answers: { table: 0, number: number === "d" || number === "b" ? "dot" : "comma" },
      settles: ["number" as const],
      doubts: [],
      name: number,
    }));
    const strong = new Set(["a"]);
    const shown = orderShown(
      { kind: "rows", variants: variants as never[] },
      { number: "dot" },
      (x, y) =>
        strong.has((x as unknown as { name: string }).name) &&
        !strong.has((y as unknown as { name: string }).name),
    );
    expect(shown.variants!.map((v) => (v as unknown as { name: string }).name)).toEqual(["a", "b", "d", "c"]);
  });

  it("ENG-12@engine FR 8: with a balance that adds up the set of variants is the same with a description", () => {
    const next = random(11);
    let moved = 0;
    for (let file = 0; file < 150; file++) {
      let balance = 100_000;
      const flip = next(2) ? 1 : -1;
      const table = Array.from({ length: 2 + next(4) }, () => {
        const amount = (1 + next(9_000)) * (next(3) ? -1 : 1);
        balance += amount;
        const date = `0${1 + next(9)}.0${1 + next(9)}.2026`;
        return [date, `Shop ${next(9)}`, money(flip * amount), money(balance)];
      });
      const headers = ["Date", "Description", "Amount", "Balance"];
      const own = guessed(next, headers);
      const cells = [headers, ...table];
      const plain = shownBy(cells, []);
      const ordered = shownBy(cells, [own]);
      if (typeof plain === "string" || typeof ordered === "string") {
        expect(ordered).toEqual(plain);
        continue;
      }
      expect(unordered(ordered), JSON.stringify([cells, own])).toEqual(unordered(plain));
      if (JSON.stringify(ordered) !== JSON.stringify(plain)) moved++;
    }
    expect(moved).toBeGreaterThan(5);
  }, 60_000);
});
