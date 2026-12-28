import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { checksWithout } from "../adapters/http/routes.ts";
import { joinFiles } from "./account-join.ts";
import { maskedChecks } from "./decisions.ts";
import { checkedDetected } from "./parse.ts";
import type { FileReview } from "./review.ts";

/** IMP-08@main-flows FR 21, review of #2413: real parses, not hand-made checks. Synthetic files and numbers. */
type Parsed = ReturnType<ReturnType<typeof isolatedStatementParser>["parse"]>;
// Each parse starts a fresh worker (~0.5 s, twice that under CI's coverage) and depends on the text alone: the same text
// is parsed once in this file and copied to each test.
const parses = new Map<string, Parsed>();
const parse = async (text: string): Parsed => {
  if (!parses.has(text))
    parses.set(text, isolatedStatementParser().parse(new TextEncoder().encode(text), { delimiter: ";" }));
  return structuredClone(await parses.get(text)!);
};
const review = async (
  n: number,
  month: string,
  opening: number,
  head: readonly string[],
): Promise<FileReview> => {
  const lines = [
    "Банк;Приклад Банк",
    ...head,
    "Дата;Опис;Сума;Валюта;Залишок",
    `02.${month}.2026;Кава;10,00;EUR;${opening + 10},00`,
    `03.${month}.2026;Чай;20,00;EUR;${opening + 30},00`,
  ];
  const { checks } = await parse(lines.join("\n"));
  return {
    batchFileId: `f${n}`,
    accountId: null,
    checks: maskedChecks({ ...checks, detected: checkedDetected(checks, []) }),
  } as unknown as FileReview;
};
const join = async (january: readonly string[], february: readonly string[]) => {
  const files = [await review(1, "01", 1000, january), await review(2, "02", 1030, february)];
  return joinFiles(files, [], new Map(files.map((f) => [f.batchFileId, "form"])));
};
const card = (last4: string, mark = "****") => `Картка;5168 ${mark} ${mark} ${last4}`;

describe("IMP-08@main-flows FR 21: numbers the file prints but the parse does not name (#2413)", () => {
  it("IMP-08@main-flows FR 21: two files with different cards printed in full are not proven", async () => {
    const groups = await join([card("1111", "1234")], [card("2222", "1234")]);
    expect(groups).toMatchObject([{ status: "offered", reasons: ["number-mismatch"] }]);
  });

  it("IMP-08@main-flows FR 21: two files with different sets of masked cards are not proven", async () => {
    const groups = await join([card("1111"), card("3333")], [card("2222"), card("4444")]);
    expect(groups).toMatchObject([{ status: "offered", reasons: ["number-mismatch"] }]);
  });

  it("IMP-08@main-flows FR 21: the same masked card beside a different full card is not proven", async () => {
    const groups = await join([card("1111"), card("2222", "1234")], [card("1111"), card("3333", "1234")]);
    expect(groups).toMatchObject([{ status: "offered", reasons: ["number-mismatch"] }]);
  });

  it.each([
    ["one card in full", [card("1111", "1234")], [card("1111", "1234")]],
    ["the same masked cards in another order", [card("1111"), card("3333")], [card("3333"), card("1111")]],
    ["none", [], []],
  ])(
    "IMP-08@main-flows FR 21: the same numbers, or none, still prove one account: %s",
    async (_name, january, february) => {
      expect((await join(january, february))[0]!.status).toBe("proven");
    },
  );

  it("IMP-08@main-flows FR 21: a full number is kept only as its last 4 characters", async () => {
    const { detected } = (await review(1, "01", 1000, [card("1111", "1234")])).checks;
    expect(detected!.numbers).toEqual(["…1111"]);
  });
});

describe("IMP-08@main-flows FR 21: the border-day figures stay on the server (#2413)", () => {
  it("IMP-08@main-flows FR 21: the parse's answer has the bounds without the day's amounts and balance", async () => {
    const { checks } = await review(1, "01", 1000, []);
    expect(checks.bounds).toMatchObject({ beforeLastDay: "1010.00", lastDayAmounts: ["20.00"] });
    expect((checksWithout(checks) as { bounds: object }).bounds).toEqual({
      start: "2026-01-02",
      end: "2026-01-03",
      opening: "1000.00",
      closing: "1030.00",
      currency: "EUR",
    });
  });

  it("IMP-08@main-flows FR 21: a day of more than 200 operations keeps no amounts, one of 200 does", async () => {
    const day = async (count: number) => {
      const rows = Array.from({ length: count }, (_, i) => `02.01.2026;Кава;1,00;EUR;${1001 + i},00`);
      const text = ["Дата;Опис;Сума;Валюта;Залишок", ...rows].join("\n");
      return (await parse(text)).checks.bounds;
    };
    expect((await day(200)).lastDayAmounts).toHaveLength(200);
    expect(await day(201)).toMatchObject({ beforeLastDay: "1000.00" });
    expect((await day(201)).firstDayAmounts).toBeUndefined();
    expect((await day(201)).lastDayAmounts).toBeUndefined();
  });
});
