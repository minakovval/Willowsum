import { describe, expect, it } from "vitest";
import { translate } from "@willowsum/i18n";
import { bannersOf, type ReviewFile } from "../import/reviewModel.ts";
import type { Readiness } from "../import/api.ts";
import { categorySourceKey } from "../transactions/TransactionDetailPage.tsx";
import { conditionText, type Condition } from "./api.ts";

const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("en", key, params);

describe("ARC-07@poc FR 3: a value of a /v1 response enum this build does not know is shown safely", () => {
  it("ARC-07@poc FR 3: a rule condition with an unknown operator reads as the API names it, not as a key", () => {
    const c = { field: "merchant", operator: "startsWith", value: "Silpo" } as unknown as Condition;
    const text = conditionText(t, "en", c, [], true);
    expect(text).toBe("Merchant startsWith Silpo");
    expect(text).not.toContain("rules.cond");
    const known = { field: "merchant", operator: "contains", value: "Silpo" } as Condition;
    expect(conditionText(t, "en", known, [], true)).toBe("Merchant contains “Silpo”");
  });

  it("ARC-07@poc FR 3: a readiness refusal with an unknown code adds no banner and does not throw", () => {
    const file = { fileId: "f1", flags: [] } as unknown as ReviewFile;
    const readiness = {
      ready: false,
      refusals: [{ code: "file-account", message: { uk: "x", en: "x" }, files: [] }],
      codes: ["file-account"],
      files: [],
    } as unknown as Readiness;
    expect(bannersOf(file, readiness)).toEqual([]);
  });

  it("ARC-07@poc FR 3: a category source this build does not know has no label and no raw key", () => {
    expect(categorySourceKey("from-the-future" as never)).toBeUndefined();
    expect(categorySourceKey("toString" as never)).toBeUndefined();
    expect(categorySourceKey("rule")).toBe("txDetail.source.rule");
    expect(categorySourceKey("file")).toBe("txDetail.source.file");
  });
});
