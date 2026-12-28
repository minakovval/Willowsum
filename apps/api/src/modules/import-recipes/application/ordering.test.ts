import { describe, expect, it } from "vitest";
import { fingerprintOf, type FormatSignature } from "../../file-parsers/index.ts";
import { FULL_RECIPE } from "../domain/recipe.test-helper.ts";
import type { Recipe } from "../domain/index.ts";
import { templatesForOrdering } from "./ordering.ts";
import type { StoredRecipe } from "./recipes.ts";

const signature = (...header: string[]): FormatSignature => ({
  version: 1,
  columns: header.length,
  header,
  labels: [],
});
const FILE = signature("date", "description", "amount");
const OTHER = signature("date", "description", "amount", "note");
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const FOREIGN = "00000000-0000-4000-8000-000000000002";

const template = (name: string, over: Partial<StoredRecipe> = {}, made = FILE): StoredRecipe => ({
  id: name,
  householdId: "h",
  name,
  accountId: null,
  version: 1,
  schemaVersion: 1,
  recipe: FULL_RECIPE as unknown as Recipe,
  accountValueSealed: null,
  accountValueLast4: null,
  fingerprint: fingerprintOf(made),
  signature: made,
  useCount: 0,
  lastUsedAt: null,
  createdBy: "u",
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
  ...over,
});
const names = (found: ReturnType<typeof templatesForOrdering>) =>
  found.map((t) => (t.from.kind === "template" ? t.from.name : "library"));

describe("templates that order the card's variants", () => {
  it("IMP-07 requirement FR-1 the identified account's templates go first, then the space's, newest first", () => {
    const stored = [
      template("space old"),
      template("similar", {}, OTHER),
      template("space new", { updatedAt: new Date("2026-02-01") }),
      template("account", { accountId: ACCOUNT }),
    ];
    const found = templatesForOrdering(stored, FILE, ACCOUNT);
    expect(names(found)).toEqual(["account", "space new", "space old", "similar"]);
    expect(found.map((t) => t.sameFormat)).toEqual([true, true, true, false]);
  });

  it("IMP-07 requirement FR-1 another account's template is never used, and none of an account for an unnamed file", () => {
    const stored = [template("mine", { accountId: ACCOUNT }), template("theirs", { accountId: FOREIGN })];
    expect(names(templatesForOrdering(stored, FILE, ACCOUNT))).toEqual(["mine"]);
    expect(names(templatesForOrdering(stored, FILE, null))).toEqual([]);
  });

  it("IMP-07 requirement FR-2 a template less than half alike, or of an old schema, gives nothing", () => {
    const stored = [
      template("unlike", {}, signature("a", "b", "c", "d", "e", "f", "g")),
      template("stale", { schemaVersion: 0 }),
    ];
    expect(templatesForOrdering(stored, FILE, null)).toEqual([]);
  });
});
