import { describe, expect, it } from "vitest";
import { parseStatement } from "../../file-parsers/application/parse-statement.ts";
import { checksWithout } from "../adapters/http/routes.ts";
import { joinFiles } from "./account-join.ts";
import { maskedChecks } from "./decisions.ts";
import { checkedDetected } from "./parse.ts";
import type { FileReview } from "./review.ts";

/** IMP-08@main-flows FR 21, review of #2413: real parses, not hand-made checks. Synthetic files and numbers. */
const review = (n: number, month: string, opening: number, head: readonly string[]): FileReview => {
  const lines = [
    "Банк;Приклад Банк",
    ...head,
    "Дата;Опис;Сума;Валюта;Залишок",
    `02.${month}.2026;Кава;10,00;EUR;${opening + 10},00`,
    `03.${month}.2026;Чай;20,00;EUR;${opening + 30},00`,
  ];
  const { checks } = parseStatement(new TextEncoder().encode(lines.join("\n")), { delimiter: ";" });
  return {
    batchFileId: `f${n}`,
    accountId: null,
    checks: maskedChecks({ ...checks, detected: checkedDetected(checks, []) }),
  } as unknown as FileReview;
};
const join = (january: readonly string[], february: readonly string[]) => {
  const files = [review(1, "01", 1000, january), review(2, "02", 1030, february)];
  return joinFiles(files, [], new Map(files.map((f) => [f.batchFileId, "form"])));
};
const card = (last4: string, mark = "****") => `Картка;5168 ${mark} ${mark} ${last4}`;

describe("IMP-08@main-flows FR 21: numbers the file prints but the parse does not name (#2413)", () => {
  it("IMP-08@main-flows FR 21: two files with different cards printed in full are not proven", () => {
    const groups = join([card("1111", "1234")], [card("2222", "1234")]);
    expect(groups).toMatchObject([{ status: "offered", reasons: ["number-mismatch"] }]);
  });

  it("IMP-08@main-flows FR 21: two files with different sets of masked cards are not proven", () => {
    const groups = join([card("1111"), card("3333")], [card("2222"), card("4444")]);
    expect(groups).toMatchObject([{ status: "offered", reasons: ["number-mismatch"] }]);
  });

  it("IMP-08@main-flows FR 21: the same numbers, or none, still prove one account", () => {
    expect(join([card("1111", "1234")], [card("1111", "1234")])[0]!.status).toBe("proven");
    expect(join([card("1111"), card("3333")], [card("3333"), card("1111")])[0]!.status).toBe("proven");
    expect(join([], [])[0]!.status).toBe("proven");
  });

  it("IMP-08@main-flows FR 21: a full number is kept only as its last 4 characters", () => {
    const { detected } = review(1, "01", 1000, [card("1111", "1234")]).checks;
    expect(detected!.numbers).toEqual(["…1111"]);
  });
});

describe("IMP-08@main-flows FR 21: the border-day figures stay on the server (#2413)", () => {
  it("IMP-08@main-flows FR 21: the parse's answer has the bounds without the day's amounts and balance", () => {
    const { checks } = review(1, "01", 1000, []);
    expect(checks.bounds).toMatchObject({ beforeLastDay: "1010.00", lastDayAmounts: ["20.00"] });
    expect((checksWithout(checks) as { bounds: object }).bounds).toEqual({
      start: "2026-01-02",
      end: "2026-01-03",
      opening: "1000.00",
      closing: "1030.00",
      currency: "EUR",
    });
  });

  it("IMP-08@main-flows FR 21: a day of more than 200 operations keeps no amounts, one of 200 does", () => {
    const day = (count: number) => {
      const rows = Array.from({ length: count }, (_, i) => `02.01.2026;Кава;1,00;EUR;${1001 + i},00`);
      const text = ["Дата;Опис;Сума;Валюта;Залишок", ...rows].join("\n");
      return parseStatement(new TextEncoder().encode(text), { delimiter: ";" }).checks.bounds;
    };
    expect(day(200).lastDayAmounts).toHaveLength(200);
    expect(day(201)).toMatchObject({ beforeLastDay: "1000.00" });
    expect(day(201).firstDayAmounts).toBeUndefined();
    expect(day(201).lastDayAmounts).toBeUndefined();
  });
});
