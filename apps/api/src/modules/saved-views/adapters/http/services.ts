import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { ProtectedContext } from "../../../../platform/http/route.ts";
import { TECHNICAL_LIMITS } from "../../../../platform/http/limits.ts";
import type { AuditLog } from "../../../audit/index.ts";
import type { SavedViewsAudit, SavedViewsDeps } from "../../application/index.ts";

const BRAND = Symbol("willowsum-saved-views-services");

/** What the API process wires for the saved-views routes (src/api.ts → `ctx.services`): the audit log and ids. */
export interface SavedViewsServices {
  readonly [BRAND]: true;
  readonly deps: SavedViewsDeps;
}

export function createSavedViewsServices(options: {
  readonly audit: Pick<AuditLog, "record">;
  readonly newId: () => string;
}): SavedViewsServices {
  return {
    [BRAND]: true,
    deps: {
      audit: savedViewsAudit(options.audit),
      newId: options.newId,
      viewsPerList: TECHNICAL_LIMITS.savedViewsPerList,
    },
  };
}

/** The services of a saved-views route; without them (never in the API process) the route answers 500. */
export function savedViewsServices(ctx: ProtectedContext): SavedViewsServices {
  const services = ctx.services as Partial<SavedViewsServices> | undefined;
  if (!services || services[BRAND] !== true) throw new ApiProblem("INTERNAL");
  return services as SavedViewsServices;
}

/** An audit value holds at most 1000 characters (П-10, audit module): a longer state is cut with «…». */
const AUDIT_VALUE_MAX = 1000;
export function fit(v: string | null): string | null {
  if (v === null || v.length <= AUDIT_VALUE_MAX) return v;
  // Never half of a surrogate pair at the cut.
  return `${v.slice(0, AUDIT_VALUE_MAX - 1).replace(/[\uD800-\uDBFF]$/u, "")}…`;
}

/**
 * The views' entries in the space's own log (П-10): who, when, each field before and after — on a change only the
 * fields that changed. Names and states are kept as typed: they are the before and after the log must show.
 */
export function savedViewsAudit(audit: Pick<AuditLog, "record">): SavedViewsAudit {
  return {
    async changed(caller, entity, action, before, after) {
      await audit.record(caller.householdId, {
        actor: { kind: "user", id: caller.accountId },
        channel: "web",
        entity,
        action,
        changes: Object.keys(after ?? before ?? {})
          .filter((field) => before === null || after === null || before[field] !== after[field])
          .map((field) => ({
            field,
            before: fit(before?.[field] ?? null),
            after: fit(after?.[field] ?? null),
            sensitive: false,
          })),
      });
    },
  };
}
