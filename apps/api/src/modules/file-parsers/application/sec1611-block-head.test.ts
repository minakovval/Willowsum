import { describe, expect, it } from "vitest";
import { detectBlocks, inferHints } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * Security review of #1611 (IMP-15 G2 part 2): the parse now runs the accounts' detection on every table, so the
 * block-head patterns read untrusted cells. A line of mask characters with no digits after it must cost linear time.
 * Synthetic data only.
 */
const parse = (lines: readonly string[]) =>
  parseStatement(new TextEncoder().encode(lines.join("\n")), {}, {});

describe("sec1611: the block head of a table is read in linear time", () => {
  it("a separator line of asterisks does not stall the parse", () => {
    const lines = ["*".repeat(29), "Дата;Опис;Сума", "13.03.2026;Кава;-45,00", "14.03.2026;Ринок;-120,50"];
    const started = performance.now();
    const out = parse(lines);
    expect(performance.now() - started).toBeLessThan(250);
    expect(out.events.events).toHaveLength(2);
  });

  it("a masked card in a block's head is still an account", () => {
    const rows = [
      ["Картка **** **** **** 1234"],
      ["Дата", "Опис", "Сума"],
      ["13.03.2026", "Кава", "-45,00"],
      ["Картка ****5678"],
      ["Дата", "Опис", "Сума"],
      ["14.03.2026", "Ринок", "-120,50"],
    ];
    const blocks = detectBlocks(rows, inferHints(rows, 0));
    expect(blocks?.map((b) => b.key)).toEqual(["************1234", "****5678"]);
  });

  it("IMP-15@main-flows FR 1: a head line of 200 characters is read, one of 201 is never read as a block's head (the cap bounds the IBAN pattern too)", () => {
    const IBAN = "UA213223130000026007233566001";
    const head = (length: number) => {
      const tail = ` IBAN ${IBAN}`;
      return "я".repeat(length - tail.length) + tail;
    };
    const table = (first: string) => [
      [first],
      ["Дата", "Опис", "Сума"],
      ["13.03.2026", "Кава", "-45,00"],
      ["Картка ****5678"],
      ["Дата", "Опис", "Сума"],
      ["14.03.2026", "Ринок", "-120,50"],
    ];
    const read = (first: string) => {
      const rows = table(first);
      return detectBlocks(rows, inferHints(rows, 0))?.map((b) => b.key) ?? [];
    };
    expect(head(200)).toHaveLength(200);
    expect(read(head(200))).toContain(IBAN);
    expect(head(201)).toHaveLength(201);
    expect(read(head(201))).not.toContain(IBAN);
  });
});
