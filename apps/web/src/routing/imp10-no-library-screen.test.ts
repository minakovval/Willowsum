import { resolveRoute } from "./routes.ts";

/** IMP-10@PoC AC9 (decision of the owner, 2026-11-06): the library of the product team's templates has no screen. */
describe("IMP-10@PoC no library screens", () => {
  it("IMP-10@PoC AC9: /admin/import-templates is «not found» in the web app", () => {
    for (const path of ["/admin/import-templates", "/admin", "/admin/import-templates/synthetic-test"])
      expect(resolveRoute(path)).toEqual({ kind: "notFound" });
  });
});
