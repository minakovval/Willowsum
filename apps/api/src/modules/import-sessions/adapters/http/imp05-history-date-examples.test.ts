import { describe, expect, it } from "vitest";
import { presentRecognition } from "./history-routes.ts";

/** IMP-05 «Бізнес-правила»: the examples of a source of the date in the history view show no full number. Synthetic. */
describe("BUD-21@poc FR 27: the examples of the date's sources", () => {
  it("IMP-05 business rule: a card number in an example cell keeps its last 4", () => {
    const parsed = {
      table: { headerRow: 1, dataRows: 0, evidence: [] },
      columns: [],
      dates: null,
      numbers: null,
      sign: null,
      currency: { mode: "unknown", code: null, evidence: [] },
      rows: [],
      reading: {
        encoding: { chosen: { encoding: "utf-8", reason: "bom" }, alternatives: [] },
        delimiter: { chosen: { delimiter: ";", reason: "header" }, alternatives: [] },
      },
      transfers: { values: [], more: 0 },
      missing: [],
      dateSource: {
        variants: [
          {
            columns: [1],
            headers: ["Дата"],
            rows: 1,
            examples: [{ cells: ["4111 1111 2222 3334"], reads: "2026-03-15" }],
          },
        ],
        system: [1],
        chosen: [1],
        user: false,
      },
      amountColumn: null,
    } as unknown as Parameters<typeof presentRecognition>[0];
    const view = presentRecognition(parsed, new Set(), new Map(), null, undefined);
    expect(view.dateSource?.variants[0]?.examples[0]?.cells).toEqual(["…3334"]);
  });
});
