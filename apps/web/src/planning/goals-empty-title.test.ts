import { CATALOGUES } from "@willowsum/i18n";

/** CMP-23@poc AC1 (#2736): the empty «Цілі» is titled like the other empty pages («… ще немає»). */
describe("CMP-23@poc AC1: the title of the empty «Цілі»", () => {
  it("reads «Цілей ще немає» / «No goals yet», in the gallery sample too", () => {
    for (const key of ["planning.goals.empty.title", "gallery.templates.emptyTitle"] as const) {
      expect(CATALOGUES.uk[key]).toBe("Цілей ще немає");
      expect(CATALOGUES.en[key]).toBe("No goals yet");
    }
  });
});
