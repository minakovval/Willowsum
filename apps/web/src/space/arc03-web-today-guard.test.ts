import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * ARC-03@PoC FR 7, П-27 (web part; the server's guard is apps/api/test/arc03-space-today-guard.test.ts of #965): no
 * screen of the web computes «сьогодні» by itself — no `Europe/Kyiv` (or `Europe/Kiev`) literal, no Kyiv date helper
 * (`kyivToday`, `kyivDate`), no date read off the device's clock (`new Date().toISOString()`, `.getDate()` and the like)
 * and no device zone. The one place that turns a moment into a space's date is `spaceToday` in space/today.tsx, fed with
 * the zone of `GET /v1/space`. Comments may name the zone; test files and their helpers are not app code; the e2e
 * helpers (apps/web/e2e) are outside this check.
 */
const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The helper the rule points to: the only allowed place. */
const HELPER = "space/today.tsx";
/** Also allowed: the default zone of a space whose `household.space-settings` is off (404 of `GET /v1/space`; migration 0006). */
const DEFAULT_ZONE_OWNER = "space/api.ts";

/** Files that use the device's zone for something that is not «сьогодні» of a space; each with its reason. */
const NOT_A_SPACE_DAY: Readonly<Record<string, string>> = {
  "import/DraftBanner.tsx":
    "the moment the import draft was last touched and the day it is deleted, in the reader's zone",
  // The time of an event (a batch applied, a change of a transaction) shown in the reader's own zone: a moment, not a day.
  "import/resultModel.ts": "the moment a batch was applied, in the reader's zone",
  "importHistory/HistoryTab.tsx": "the moment a batch was applied, in the reader's zone",
  "transactions/TransactionHistoryPage.tsx": "the moment of a change, in the reader's zone",
};

/** The file's code without its comments: a comment may name the zone. */
function codeOf(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** Whether a piece of web code computes a date of its own: in the Kyiv zone, the device's zone or off the device's clock. */
function computesOwnToday(text: string): boolean {
  const code = codeOf(text);
  return (
    /["'`]Europe\/(?:Kyiv|Kiev)["'`]/.test(code) ||
    /\bkyiv(?:Today|Date)\b/.test(code) ||
    /new Date\(\s*(?:Date\.now\(\))?\s*\)\s*\.\s*(?:toISOString|toJSON|toLocaleDateString|toDateString|get(?:UTC)?(?:FullYear|Month|Date|Day))\b/.test(
      code,
    ) ||
    /resolvedOptions\(\)\s*\.\s*timeZone/.test(code)
  );
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && !/^test-|testing\.tsx?$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );
}

const offenders = (): string[] =>
  sources(SRC)
    .map((file) => relative(SRC, file).split("\\").join("/"))
    .filter(
      (file) =>
        file !== HELPER &&
        file !== DEFAULT_ZONE_OWNER &&
        computesOwnToday(readFileSync(join(SRC, file), "utf8")),
    )
    .sort();

describe("ARC-03@PoC FR 7: no web screen computes «сьогодні» by itself", () => {
  it("ARC-03@PoC FR 7: the check flags a Kyiv date, the device's date and zone, and not a comment or a space's zone", () => {
    // The old code of the screens, and the shapes a new screen could take.
    expect(computesOwnToday(`export function RecurringPage({ today = kyivToday() }) {`)).toBe(true);
    expect(computesOwnToday(`const d = kyivDate(now);`)).toBe(true);
    expect(
      computesOwnToday(`new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(new Date())`),
    ).toBe(true);
    expect(computesOwnToday(`const zone = 'Europe/Kiev';`)).toBe(true);
    expect(computesOwnToday(`const today = new Date().toISOString().slice(0, 10);`)).toBe(true);
    expect(computesOwnToday(`const day = new Date(Date.now()).getDate();`)).toBe(true);
    expect(computesOwnToday(`new Date().toLocaleDateString("en-CA")`)).toBe(true);
    expect(computesOwnToday(`const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;`)).toBe(true);
    expect(
      computesOwnToday(`// once kyivToday(), "Europe/Kyiv", new Date().toISOString()\nconst x = 1;`),
    ).toBe(false);
    expect(computesOwnToday(`/** was kyivToday */\nconst day = useSpaceToday();`)).toBe(false);
    expect(computesOwnToday(`spaceToday(zone.timeZone)`)).toBe(false);
    // A date that is already a calendar day (an ISO string) is not «сьогодні».
    expect(computesOwnToday(`new Date(Date.parse(\`\${iso}T00:00:00Z\`) - 86_400_000).toISOString()`)).toBe(
      false,
    );
  });

  it("ARC-03@PoC FR 7: only space/today.tsx turns a moment into a date; recurring/data.ts has no kyivToday any more", () => {
    expect(offenders()).toEqual(Object.keys(NOT_A_SPACE_DAY).sort());
    expect(readFileSync(join(SRC, "recurring/data.ts"), "utf8")).not.toMatch(/kyivToday/);
  });

  it("ARC-03@PoC FR 7: the recurring, transactions and goals screens take «сьогодні» from space/today.tsx", () => {
    for (const file of [
      "recurring/RecurringPage.tsx",
      "recurring/NewRecurringPaymentPage.tsx",
      "transactions/NewTransactionDialog.tsx",
      "planning/GoalsPage.tsx",
      "planning/BudgetPage.tsx",
    ])
      expect(codeOf(readFileSync(join(SRC, file), "utf8")), file).toMatch(
        /from "\.\.\/(?:\.\.\/)?space\/today\.tsx"/,
      );
  });
});
