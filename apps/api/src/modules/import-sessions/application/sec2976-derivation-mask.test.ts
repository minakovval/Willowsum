import { describe, expect, it } from "vitest";
import { derivationRows, type HistoryTx } from "./history.ts";

/**
 * ENG-05@engine FR 6: the derivation keeps the texts of these rows in the conditions and tags of its suggestions
 * (`history_suggestions`, then `rules`), outside the sealed parse. Every number is synthetic.
 */
const CARD = ["4111", "1111", "2222", "3334"].join(" ");
const IBAN = `UA21${"3223130000026007233566001"}`;
const plain = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

const row = {
  row: 2,
  date: "2026-03-01",
  amount: "-10.00",
  currency: "EUR",
  category: `Картка ${CARD}`,
  subcategory: null,
  transferMark: "так",
  account: null,
  counterparty: IBAN,
  description: `Оплата садочок ${CARD} вересень`,
  texts: [IBAN, `Оплата садочок ${CARD} вересень`, CARD],
  tags: CARD,
};
const tx = {
  findBatch: () => Promise.resolve({ id: "b" }),
  historyParse: () =>
    Promise.resolve({
      batchFileId: "f",
      parseId: "p",
      confirmedAt: new Date(0),
      parseSealed: plain({ rows: [row], transfers: { values: [] } }),
      answersSealed: plain({ v: 1, transferValues: ["так"], accounts: [], labels: [] }),
    }),
} as unknown as HistoryTx;

describe("ENG-05@engine FR 6: the rows the derivation of rules works on", () => {
  it("ENG-05@engine AC 15: hold no full card or account number in any text or tag", async () => {
    const rows = await derivationRows(
      tx,
      (_purpose, sealed) => Promise.resolve(sealed),
      "b",
      () => Promise.resolve(null),
    );
    expect(rows).toHaveLength(1);
    const [read] = rows!;
    expect(read!.counterparty).toBe("…6001");
    expect(read!.description).toBe("Оплата садочок …3334 вересень");
    expect(read!.texts).toEqual(["…6001", "Оплата садочок …3334 вересень", "…3334"]);
    expect(read!.tags).toEqual(["…3334", "Картка …3334"]);
  });
});
