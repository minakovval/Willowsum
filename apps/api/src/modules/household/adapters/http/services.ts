import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { ProtectedContext } from "../../../../platform/http/route.ts";
import type { AuditLog } from "../../../audit/index.ts";
import type { CreateSpaceResult, ListedSpace, SpaceRenameAudit } from "../../application/index.ts";

const BRAND = Symbol("willowsum-household-services");

/** The account's spaces and a new one (household's own `HouseholdSpaces`, which needs the KMS). */
export interface AccountSpaces {
  spacesOf(accountId: string): Promise<ListedSpace[]>;
  createSpace(owner: {
    readonly accountId: string;
    readonly displayName: string;
    readonly name: string;
    readonly timeZone?: string | null;
  }): Promise<CreateSpaceResult>;
}

/**
 * What the API process wires for household's routes (src/api.ts → `ctx.services`): the space's audit log and, for
 * «several spaces» (ACC-08@accounts), the spaces and the account's name (identity) for the new space's owner person.
 */
export interface HouseholdServices {
  readonly [BRAND]: true;
  readonly audit: Pick<AuditLog, "record">;
  readonly spaces?: AccountSpaces;
  readonly displayName?: (accountId: string) => Promise<string | null>;
}

export function createHouseholdServices(options: {
  readonly audit: Pick<AuditLog, "record">;
  readonly spaces?: AccountSpaces;
  readonly displayName?: (accountId: string) => Promise<string | null>;
}): HouseholdServices {
  return { [BRAND]: true, ...options };
}

/** The services of a household route; without them (never in the API process) the route answers 500. */
export function householdServices(ctx: ProtectedContext): HouseholdServices {
  const services = ctx.services as Partial<HouseholdServices> | undefined;
  if (!services || services[BRAND] !== true) throw new ApiProblem("INTERNAL");
  return services as HouseholdServices;
}

/** The space's settings entries in its own log (П-10): the old and the new name or time zone, by the Owner's account. */
export function renameAudit(services: HouseholdServices): SpaceRenameAudit {
  return {
    async spaceRenamed(householdId, accountId, before, after) {
      await services.audit.record(householdId, {
        actor: { kind: "user", id: accountId },
        channel: "web",
        entity: { type: "household.space", id: householdId },
        action: "update",
        changes: [{ field: "name", before, after, sensitive: false }],
      });
    },
    async spaceTimeZoneChanged(householdId, accountId, before, after) {
      await services.audit.record(householdId, {
        actor: { kind: "user", id: accountId },
        channel: "web",
        entity: { type: "household.space", id: householdId },
        action: "update",
        changes: [{ field: "timeZone", before, after, sensitive: false }],
      });
    },
    async spaceIdleTimeoutChanged(householdId, accountId, before, after) {
      await services.audit.record(householdId, {
        actor: { kind: "user", id: accountId },
        channel: "web",
        entity: { type: "household.space", id: householdId },
        action: "update",
        changes: [
          { field: "idleTimeoutMinutes", before: String(before), after: String(after), sensitive: false },
        ],
      });
    },
  };
}
