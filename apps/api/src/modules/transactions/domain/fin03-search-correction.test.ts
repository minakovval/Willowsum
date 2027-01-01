import { describe, expect, it } from "vitest";
import { correctedSearches, MAX_WORD_LENGTH, MAX_WORDS, vocabularyOf } from "./search-correction.ts";

/** FIN-03@poc FR 43: the corrected query of a search that found nothing. Synthetic words only. */
const words = (...texts: (string | [string, number])[]) =>
  vocabularyOf(
    texts.map((t) => (typeof t === "string" ? { text: t, count: 1 } : { text: t[0], count: t[1] })),
  );
const first = (term: string, v: ReturnType<typeof words>) => correctedSearches(term, v)[0] ?? null;

describe("FIN-03@poc FR 43: corrected search", () => {
  const v = words(
    "Сільпо",
    "Продукти на тиждень",
    "Супермаркет",
    "Netflix",
    "Żabka",
    "АТБ",
    "McDonalds 1234",
  );

  it("FIN-03@poc AC38: one mistake from 4 letters, two from 8, none under 4", () => {
    expect(first("Сільппо", v)).toBe("Сільпо");
    expect(first("сілпо", v)).toBe("Сільпо");
    expect(first("сулпо", v)).toBeNull(); // two mistakes in 5 letters
    expect(first("супрмакет", v)).toBe("Супермаркет"); // two mistakes in 9 letters
    expect(first("супрмакт", v)).toBeNull(); // three in 8
    expect(first("атю", v)).toBeNull(); // 3 letters: no mistake allowed
    expect(first("тижден", v)).toBeNull(); // already a part of a word: nothing to correct
  });

  it("FIN-03@poc AC38: a swapped pair is one mistake", () => {
    expect(first("Сільоп", v)).toBe("Сільпо");
    expect(first("Netfilx", v)).toBe("Netflix");
  });

  it("FIN-03@poc AC39: case, diacritics, the other layout and transliteration", () => {
    expect(first("zabka", v)).toBe("Żabka");
    expect(first("cskmgj", v)).toBe("Сільпо"); // «Сільпо» typed in the English layout
    expect(first("туеадшч", v)).toBe("Netflix"); // «netflix» typed in the Ukrainian layout
    expect(first("silpo", v)).toBe("Сільпо");
    expect(first("нетфлікс", words("Netfliks"))).toBe("Netfliks");
    expect(first("fn,", v)).toBe("АТБ"); // «,» is «б»
  });

  it("FIN-03@poc AC39: the official spelling of a first є, ї, й, ю, я is no mistake", () => {
    expect(first("yohurt", words("Йогурт"))).toBe("Йогурт");
    expect(first("yohutr", words("Йогурт"))).toBe("Йогурт"); // and one mistake is still allowed
    expect(first("yuliya", words("Юлія"))).toBe("Юлія");
    expect(first("iohurt", words("Йогурт"))).toBe("Йогурт");
    expect(first("югурт", words("Yuhurt"))).toBe("Yuhurt");
  });

  it("FIN-03@poc FR 43: a very long word is neither offered nor corrected", () => {
    const long = "а".repeat(MAX_WORD_LENGTH);
    expect(first(`${long.slice(1)}б`, words(long))).toBe(long);
    expect(first(`${long}б`, words(`${long}а`))).toBeNull();
    expect(vocabularyOf([{ text: `${long}а`, count: 1 }]).size).toBe(0);
    expect(first(`${long}б`, words(long))).toBeNull();
  });

  it("FIN-03@poc EC4: й and ї are letters of their own, not diacritics", () => {
    expect(first("чаи", words("чай"))).toBeNull(); // 3 letters, one mistake
    expect(first("іжа", words("їжа"))).toBeNull();
  });

  it("FIN-03@poc AC38: fewest mistakes, then the most frequent word, then the alphabet", () => {
    expect(first("ринк", words(["ринг", 2], ["ринок", 9]))).toBe("ринок");
    expect(first("бара", words(["бари", 1], ["баре", 3]))).toBe("баре");
    expect(first("бара", words("бари", "баре"))).toBe("баре");
  });

  it("FIN-03@poc FR 43: several words are corrected one by one; a word with no match gives no correction", () => {
    expect(first("продуктти на тиждень", v)).toBe("Продукти на тиждень");
    expect(first("продуктти ххххх", v)).toBeNull();
  });

  it("FIN-03@poc FR 43: a word with digits is never corrected", () => {
    expect(first("1235", v)).toBeNull();
  });

  it("FIN-03@poc FR 43: no words, no correction; the vocabulary is capped", () => {
    expect(correctedSearches("!!!", v)).toEqual([]);
    expect(correctedSearches("Сільппо", words())).toEqual([]);
    const many = Array.from({ length: MAX_WORDS + 5 }, (_, i) => ({
      text: `w${String(i).padStart(6, "0")}`,
      count: 1,
    }));
    expect(vocabularyOf(many).size).toBe(MAX_WORDS);
  });
});
