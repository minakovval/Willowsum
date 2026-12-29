// The header words of every language in the search (ENG-06@engine FR 2, AC 5).
import { describe, expect, it } from "vitest";

import { HEADER_ROWS } from "../../../../../../test/engine-header-rows.test-helper.ts";
import { AMOUNTS, day, money, openFields, search, signed } from "./fixtures.test-helper.ts";

const SHORT = [-1250, -300, 50000, -4210];

/** The amounts and the balances they leave, printed. */
function chain(cents: readonly number[], start: number, scale = 1): [string, string][] {
  let balance = start;
  return cents.map((amount) => {
    balance += amount * scale;
    return [money(amount * scale), money(balance)];
  });
}

/** Another consistent pair of amount and balance columns stands before the true one. */
function decoyFile(headers: readonly string[]) {
  const truth = chain(SHORT, 100_000);
  const decoy = chain(SHORT, 500_000, 2);
  return [[...headers], ...SHORT.map((_, i) => [day(i), ...decoy[i]!, `Shop ${"ABCD"[i]}`, ...truth[i]!])];
}

const sides = (cents: number) => (cents < 0 ? [money(-cents), ""] : ["", money(cents)]);

describe.each(Object.entries(HEADER_ROWS))("%s", (language, words) => {
  it(`ENG-06@engine AC 5: a file with ${language} headers has its roles right over 20 rows`, () => {
    const rows = chain(AMOUNTS, 100_000).map(([amount, balance], i) => [
      day(i),
      amount,
      `Shop ${String.fromCharCode(65 + i)}`,
      balance,
    ]);
    const result = search([[words.date, words.amount, words.text, words.balance], ...rows]);
    expect({ amount: result.amount, balance: result.balance }).toEqual({ amount: 1, balance: 3 });
    expect(result.columns.map((rule) => rule.value)).toEqual(["date", "amount", "description", "balance"]);
    // A sign several currencies share, with no account currency to settle it, is asked about (ENG-05@engine FR 3).
    expect(openFields(result)).toEqual(/\(\p{Sc}\)/u.test(words.amount) ? ["currency"] : []);
    expect(signed(result)).toEqual(AMOUNTS.map((cents) => (cents / 100).toFixed(2)));
  });

  it(`ENG-06@engine AC 5: a file with ${language} headers puts the true columns first in a short file`, () => {
    const firstOf = (result: ReturnType<typeof search>, name: string) => {
      const field = result.open.find((open) => open.field === name);
      return field && "variants" in field ? field.variants?.[0] : undefined;
    };
    const told = search(decoyFile([words.date, "Qa", "Qb", words.text, words.amount, words.balance]));
    expect({ amount: told.amount, first: firstOf(told, "amount") }).toEqual({ amount: null, first: 4 });
    expect(firstOf(told, "balance")).toBe(5);
    const blank = search(decoyFile(["Qc", "Qa", "Qb", "Qd", "Qe", "Qf"]));
    expect(firstOf(blank, "amount")).toBe(1);
    expect(firstOf(blank, "balance")).not.toBe(5);
  });

  it.skipIf(!words.pair)(
    `ENG-06@engine AC 5: a file with ${language} headers has the side of each column of a pair right`,
    () => {
      const [out, into] = words.pair!;
      // What comes in stands first: by the places alone it would be taken for what goes out.
      const truth = chain(SHORT, 100_000);
      const decoy = chain(SHORT, 500_000, 2);
      const file = (headers: string[]) => [
        headers,
        ...SHORT.map((cents, i) => [
          day(i),
          ...sides(cents * 2),
          decoy[i]![1],
          `Shop ${"ABCD"[i]}`,
          ...sides(cents).reverse(),
          truth[i]![1],
        ]),
      ];
      const decoys = [words.date, "Qa", "Qb", "Qc", words.text];
      const result = search(file([...decoys, into, out, words.balance]));
      const field = result.open.find((open) => open.field === "amount");
      expect(field).toMatchObject({ variants: expect.any(Array) });
      expect(field!.field === "amount" && field!.variants[0]).toEqual({ out: 6, in: 5 });
      const blank = search(file([...decoys, "Qd", "Qe", "Qf"])).open.find((open) => open.field === "amount");
      expect(blank!.field === "amount" && blank!.variants[0]).not.toEqual({ out: 6, in: 5 });

      // Without a balance nothing lives, and single columns are visited before the pair.
      const bare = (headers: string[]) => {
        const rows = SHORT.map((cents, i) => [day(i), ...sides(cents).reverse(), `Shop ${"ABCD"[i]}`]);
        const open = search([headers, ...rows]).open.find((item) => item.field === "amount");
        return open?.field === "amount" ? open.variants[0] : undefined;
      };
      expect(bare([words.date, into, out, words.text])).toEqual({ out: 2, in: 1 });
      expect(bare([words.date, "Qa", "Qb", words.text])).toBe(1);
    },
  );
});
