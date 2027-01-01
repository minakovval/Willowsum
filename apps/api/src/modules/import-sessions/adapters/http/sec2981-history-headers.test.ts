import { expect, it } from "vitest";
import { isolatedStatementParser } from "../../../file-parsers/index.ts";
import { shownHistory } from "../../application/history-shown.ts";
import { presentRecognition } from "./history-routes.ts";

// Synthetic numbers only.
const CARD = "4111111111111111";
const ACCOUNT = "26001234567890";

const view = async (header: string) => {
  const rows = [1, 2, 3, 4].map((d) => `2026-03-0${d};Їжа;-${d}.50;-${d * 3}.20`);
  const parsed = await isolatedStatementParser().parseHistory(
    new TextEncoder().encode([header, ...rows].join("\n") + "\n"),
  );
  return presentRecognition(shownHistory(parsed).parsed, new Set(), new Map(), null, undefined);
};

it("ENG-05@engine AC 15 (sec2981): the questions about the amount and the date name no full number", async () => {
  const shown = await view(`Дата рахунку ${ACCOUNT};Категорія;Сума;Сума картки ${CARD}, UAH`);
  expect(shown.amountColumn?.variants.map((v) => v.header)).toEqual(["Сума", "Сума картки …1111, UAH"]);
  expect(shown.dateSource?.variants[0]?.headers).toEqual(["Дата рахунку …7890"]);
  expect(JSON.stringify(shown)).not.toMatch(new RegExp(`${CARD}|${ACCOUNT}`));
});
