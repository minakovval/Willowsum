import { describe, expect, it } from "vitest";
import { apiRoutes } from "../src/api.ts";
import { FEATURE_KEYS, FEATURES } from "../src/modules/plan-catalog/index.ts";

/**
 * BUD-11@PoC «немає» items on the server: what the PoC release does not have is absent from every route the API serves
 * (src/api.ts) and from the feature catalogue — no onboarding step «Вести вручну» (FR 1), no reminder «Внести витрати»
 * (FR 9), no link of a manual account to a connected bank account (FR 10). The web app's side is
 * apps/web/src/transactions/bud11-manual-mode.test.tsx.
 */
const routes = apiRoutes.map((r) => ({ path: r.path.toLowerCase(), id: r.operationId.toLowerCase() }));
const features = FEATURE_KEYS.map((key) => `${key} ${FEATURES[key]}`.toLowerCase());

const matching = (re: RegExp) => [
  ...routes.filter((r) => re.test(r.path) || re.test(r.id)).map((r) => r.path),
  ...features.filter((f) => re.test(f)),
];

describe("BUD-11@PoC: what the PoC has not", () => {
  it("BUD-11@PoC FR 1: no onboarding with a step «Вести вручну» — no onboarding route or function", () => {
    expect(matching(/onboarding|вести вручну/)).toEqual([]);
  });

  it("BUD-11@PoC FR 9: no reminder «Внести витрати» — no reminder route or function", () => {
    expect(matching(/remind|нагадуван|внести витрати/)).toEqual([]);
  });

  it("BUD-11@PoC FR 10: no link of a manual account to a connected bank account — no bank connection and no account link route or function", () => {
    expect(
      matching(
        /\/v1\/accounts\/\{accountid\}\/(link|connect)|link-?account|bank-?connection|connections|aggregat|open-?banking|зв'язати з підключеним|підключити банк/,
      ),
    ).toEqual([]);
  });
});
