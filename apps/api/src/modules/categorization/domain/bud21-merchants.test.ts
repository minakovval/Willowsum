import { describe, expect, it } from "vitest";
import { GENERAL_PHRASE_MIN_ROWS, GENERAL_PHRASE_MIN_VALUES, rowMerchants } from "./history-merchants.ts";

/**
 * BUD-21@PoC FR 9: the merchant of a history row from its text columns — the first cleaned value, in the order
 * «контрагент, опис, інші текстові колонки», that is not empty and not a bank's general phrase. The values here are
 * already cleaned (module merchants does it); every name is synthetic.
 */
const recipients = (n: number) =>
  Array.from({ length: n }, (_, i) => `Отримувач ${String.fromCharCode(0x410 + i)}`);

describe("BUD-21@PoC FR 9: the merchant from several text columns", () => {
  it("BUD-21@PoC FR 9: the first column in order whose cleaned value is not empty is the merchant; a row with none has no merchant", () => {
    expect(
      rowMerchants([
        ["Сільпо", "Покупка", null],
        [null, "Пекарня Колосок", "нотатка"],
        [null, null, "Аптека Синтетика"],
        [null, "  ", null],
        [],
      ]),
    ).toEqual(["Сільпо", "Пекарня Колосок", "Аптека Синтетика", null, null]);
  });

  it("BUD-21@PoC FR 9: a value next to at least 5 different values of another text column in at least 10 rows is a bank's general phrase and never the merchant", () => {
    expect([GENERAL_PHRASE_MIN_ROWS, GENERAL_PHRASE_MIN_VALUES]).toEqual([10, 5]);
    const names = recipients(5);
    // 10 rows «Оплата карткою» next to 5 different recipients: the recipient is the merchant.
    const rows = Array.from({ length: 10 }, (_, i) => ["Оплата карткою", names[i % 5]!] as (string | null)[]);
    // The same phrase in another row with nothing beside it is no merchant either.
    rows.push(["оплата карткою ", null]);
    // «Netflix» stands next to one note only: it is no general phrase.
    for (let i = 0; i < 12; i++) rows.push(["Netflix", "щомісячно"]);
    expect(rowMerchants(rows)).toEqual([
      ...Array.from({ length: 10 }, (_, i) => names[i % 5]!),
      null,
      ...Array.from({ length: 12 }, () => "Netflix"),
    ]);
  });

  it("BUD-21@PoC FR 9: under 10 rows, or under 5 different values beside it, a value stays a merchant", () => {
    const names = recipients(5);
    const nine = Array.from({ length: 9 }, (_, i) => ["Оплата карткою", names[i % 5]!] as (string | null)[]);
    expect(rowMerchants(nine).every((m) => m === "Оплата карткою")).toBe(true);
    const fourValues = Array.from(
      { length: 20 },
      (_, i) => ["Оплата карткою", names[i % 4]!] as (string | null)[],
    );
    expect(rowMerchants(fourValues).every((m) => m === "Оплата карткою")).toBe(true);
  });

  it("BUD-21@PoC FR 9: the same cleaned values always give the same merchants (deterministic, the input untouched)", () => {
    const names = recipients(7);
    const rows = Array.from({ length: 42 }, (_, i) =>
      Object.freeze([i % 3 === 0 ? null : "Оплата карткою", names[i % 7]!, `деталі ${i % 2}`]),
    );
    const once = rowMerchants(rows);
    expect(rowMerchants(rows)).toEqual(once);
    expect(rowMerchants([...rows])).toEqual(once);
    expect(once.every((m) => m !== null && m.startsWith("Отримувач"))).toBe(true);
  });

  it("BUD-21@PoC FR 9: a frequent counterparty whose descriptions name it with different addresses stays the merchant", () => {
    const streets = ["Хрещатик", "Лесі Українки", "Саксаганського", "Антоновича", "Басейна", "Шевченка"];
    const rows = Array.from(
      { length: 12 },
      (_, i) => ["Сільпо", `Сільпо Київ вул. ${streets[i % 6]}`] as (string | null)[],
    );
    expect(rowMerchants(rows)).toEqual(Array.from({ length: 12 }, () => "Сільпо"));
  });
});
