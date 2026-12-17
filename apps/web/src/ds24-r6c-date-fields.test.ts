import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));

function* sources(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* sources(p);
    else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) yield p;
  }
}

describe("DS-24@ui-base FR 1: the date field of the browser is replaced by DateField (ui-base R6)", () => {
  it('DS-24@ui-base FR 1: no page of the web app has `type="date"`; the six former places use DateField', () => {
    const raw = [...sources(SRC)].filter((f) => /type=["{]*"?date/.test(readFileSync(f, "utf8")));
    expect(raw.map((f) => relative(SRC, f))).toEqual([]);
    for (const f of [
      "recurring/NewRecurringPaymentPage.tsx",
      "debts/DebtsPlan.tsx",
      "accounts/CloseAccountDialog.tsx",
    ])
      expect(readFileSync(join(SRC, f), "utf8")).toContain("<DateField");
  });

  it("DS-24@ui-base FR 1: «Період» of the transaction filter uses FilterDateRange (CMP-32: «Від» and «До» one under the other in a narrow popup), not two DateFields in a flex row", () => {
    const text = readFileSync(join(SRC, "transactions/TransactionFilters.tsx"), "utf8");
    expect(text).toContain("<FilterDateRange");
    expect(text).not.toContain("<DateField");
    expect(text).not.toMatch(/<FilterDateRange[\s\S]*?\bm(in|ax)=/);
  });

  it("DS-24@ui-base FR 1: the former date fields neither set a `min` nor a `max` the browser field did not have", () => {
    for (const f of [
      "transactions/TransactionFilters.tsx",
      "recurring/NewRecurringPaymentPage.tsx",
      "debts/DebtsPlan.tsx",
      "accounts/CloseAccountDialog.tsx",
    ]) {
      const text = readFileSync(join(SRC, f), "utf8");
      for (const m of text.matchAll(/<DateField[\s\S]*?\/>/g)) expect(m[0]).not.toMatch(/\bm(in|ax)=/);
    }
  });
});

describe("DS-24@ui-base FR 1: the one-off row of «План погашення» gives the date its own row", () => {
  it("DS-24@ui-base FR 1: `.debts-oneoff` is two columns (amount and «Видалити») with the date field across both, no px", () => {
    const css = readFileSync(join(SRC, "debts/debts.css"), "utf8");
    const rule = /\n\.debts-oneoff \{\s*grid-template-columns:([^;]+);/.exec(css);
    expect(rule?.[1]?.trim()).toBe("minmax(0, 1fr) auto");
    expect(css).toMatch(/\.debts-oneoff > :first-child \{\s*grid-column: 1 \/ -1;\s*\}/);
  });
});
