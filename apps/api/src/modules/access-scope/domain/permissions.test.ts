import { describe, expect, it } from "vitest";
import { can, PERMISSION_KEYS, permissionsOf, SCOPABLE_ROLES } from "./permissions.ts";

describe("access-scope: one permission check for every module (00-general §0.3, П-5, П-24)", () => {
  it.each([
    ["owner", PERMISSION_KEYS],
    [
      "admin",
      PERMISSION_KEYS.filter(
        (p) =>
          ![
            "members.assign-privileged",
            "billing.manage",
            "household.transfer",
            "household.rename",
            "household.clear-data",
            "session.timeout.manage",
          ].includes(p),
      ),
    ],
    ["editor", ["household.data.read", "household.data.write", "assets.dispose", "bank.reconciliation.undo"]],
    ["viewer", ["household.data.read"]],
    ["advisor", ["household.data.read"]],
  ] as const)("%s holds exactly the matrix row permissions", (role, expected) => {
    expect(permissionsOf({ role, scoped: false })).toEqual(expected);
  });

  it.each(SCOPABLE_ROLES.map((r) => [r]))("a scoped %s only reads, whatever the role", (role) => {
    expect(permissionsOf({ role, scoped: true })).toEqual(["household.data.read"]);
  });

  it.each([["owner"], ["admin"]] as const)(
    "scope applies only to Editor, Viewer and Advisor: a «scoped %s» is impossible and holds nothing",
    (role) => {
      expect(SCOPABLE_ROLES).not.toContain(role);
      expect(permissionsOf({ role, scoped: true })).toEqual([]);
    },
  );

  it("IMP-08@main-flows FR 8: `accounts.create` — Owner and Admin hold it, Editor (who may import) does not, a scoped member does not", () => {
    for (const role of ["owner", "admin"] as const)
      expect(can({ role, scoped: false }, "accounts.create")).toBe(true);
    for (const role of ["editor", "viewer", "advisor"] as const)
      expect(can({ role, scoped: false }, "accounts.create")).toBe(false);
    expect(can({ role: "editor", scoped: true }, "accounts.create")).toBe(false);
    expect(can({ role: "editor", scoped: false }, "household.data.write")).toBe(true);
  });

  it("IMP-07@import FR 2: `import.templates.space` — a template for the whole space is Owner's and Admin's, never an Editor's", () => {
    for (const role of ["owner", "admin"] as const)
      expect(can({ role, scoped: false }, "import.templates.space")).toBe(true);
    for (const role of ["editor", "viewer", "advisor"] as const)
      expect(can({ role, scoped: false }, "import.templates.space")).toBe(false);
    expect(can({ role: "editor", scoped: true }, "import.templates.space")).toBe(false);
  });

  it("an unknown role or permission holds nothing", () => {
    expect(can({ role: "root", scoped: false }, "household.data.read")).toBe(false);
    expect(can({ role: "owner", scoped: false }, "anything")).toBe(false);
    expect(can({ role: "owner", scoped: false }, "toString")).toBe(false);
  });
});
