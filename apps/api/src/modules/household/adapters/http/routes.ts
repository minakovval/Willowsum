import { z } from "zod";
import { DATA_REGIONS } from "../../../../platform/db/isolation.ts";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import { changeSpaceIdleTimeout, changeSpaceTimeZone, renameSpace } from "../../application/index.ts";
import {
  SPACE_IDLE_MINUTES_DEFAULT,
  SPACE_IDLE_MINUTES_MAX,
  SPACE_IDLE_MINUTES_MIN,
  SPACE_NAME_MAX,
  SPACE_REPORTING_CURRENCY,
  SPACE_ROLES,
  SPACES_OWNED_MAX,
  spaceName,
  spaceTimeZone,
} from "../../domain/index.ts";
import { spaceSettingsTx } from "../db/store.ts";
import { householdServices, renameAudit } from "./services.ts";

/**
 * The space's settings (ACC-08@PoC FR 2, FR 5; «Налаштування → Простір», S-200). The space is the session's
 * (П-5): no route takes a space id, so another space can be neither read nor renamed. Behind the release flag
 * `household.space-settings` (ships off) under `household.core`.
 */
const MODULE = "household";
const FEATURE = "household.core";
const FLAG = "household.space-settings";

const settingsSchema = z.object({
  /** The space's name, 1–60 characters (ACC-08 FR 5). */
  name: z.string().min(1),
  /** The data region, fixed when the space was created (ARC-03 FR 3). */
  dataRegion: z.enum(DATA_REGIONS).meta({ "x-extensible-enum": true }),
  /**
   * The space's reporting currency, ISO 4217 (ACC-06@PoC FR 1, FR 2): EUR for every space in this release, with no
   * choice — no route changes it. Later releases may add currencies.
   */
  reportingCurrency: z.enum([SPACE_REPORTING_CURRENCY]).meta({ "x-extensible-enum": true }),
  /** The space's time zone, an IANA name (ACC-08@PoC FR 5); `UTC` when the browser gave none. */
  timeZone: z.string().min(1),
  /** ACC-04@accounts FR 7: the web session idle timeout of the space's users, minutes (15 by default). */
  idleTimeoutMinutes: z.number().int().min(SPACE_IDLE_MINUTES_MIN).max(SPACE_IDLE_MINUTES_MAX),
});

export const getSpaceRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/space",
  operationId: "getSpace",
  summary: "The current space: its name (shown in the profile), data region and reporting currency",
  access: { permission: "household.data.read", feature: FEATURE, flag: FLAG },
  response: { status: 200, description: "The caller's space", schema: settingsSchema },
  handler: async (_input, ctx) => {
    const settings = await ctx.inHousehold((q) => spaceSettingsTx(q).settings(ctx.principal.householdId));
    // The session's space always has its record (the login → space row references it; an erasure deletes both in
    // one transaction): a missing record is a broken invariant, not an answer about another space.
    if (!settings) throw new ApiProblem("INTERNAL");
    return settings as z.input<typeof settingsSchema>;
  },
});

export const renameSpaceRoute = defineRoute({
  module: MODULE,
  method: "PATCH",
  path: "/v1/space",
  operationId: "renameSpace",
  summary: "Rename the current space, change its time zone or session idle timeout (Owner)",
  access: { permission: "household.rename", feature: FEATURE, flag: FLAG },
  bodyLimitBytes: 4 * 1024,
  request: {
    body: z
      .object({
        /**
         * The new name: 1–60 characters after trimming, one line; uniqueness is not required (ACC-08 FR 5). The bound
         * of 4 UTF-16 units per character only caps the body; the 60 characters are counted as code points.
         */
        name: z
          .string()
          .max(SPACE_NAME_MAX * 4)
          .refine((n) => spaceName(n) !== null, { error: "invalid_space_name" })
          .optional(),
        /** The new time zone, a name of the IANA database (ACC-08@PoC AC8, AC9); not an offset, not empty. */
        timeZone: z
          .string()
          .max(64)
          .refine((z) => spaceTimeZone(z) !== null, { error: "invalid_time_zone" })
          .optional(),
        /**
         * The web session idle timeout in whole minutes, 5–60 (ACC-04@accounts FR 7, AC8). A user of several spaces
         * gets the shortest.
         */
        idleTimeoutMinutes: z
          .number()
          .int()
          .min(SPACE_IDLE_MINUTES_MIN)
          .max(SPACE_IDLE_MINUTES_MAX)
          .optional(),
      })
      .refine((b) => b.name !== undefined || b.timeZone !== undefined || b.idleTimeoutMinutes !== undefined, {
        error: "nothing_to_change",
      }),
  },
  response: { status: 200, description: "The space with its new name", schema: settingsSchema },
  handler: async ({ body }, ctx) => {
    const audit = renameAudit(householdServices(ctx));
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold(async (q) => {
      const tx = spaceSettingsTx(q);
      let last = body.name !== undefined ? await renameSpace(tx, audit, caller, body.name) : null;
      if (body.timeZone !== undefined && (last === null || last.kind === "renamed"))
        last = await changeSpaceTimeZone(tx, audit, caller, body.timeZone);
      if (body.idleTimeoutMinutes !== undefined && (last === null || last.kind === "renamed"))
        last = await changeSpaceIdleTimeout(tx, audit, caller, body.idleTimeoutMinutes);
      return last!;
    });
    if (result.kind === "invalid") throw new ApiProblem("VALIDATION_FAILED");
    if (result.kind === "not-found") throw new ApiProblem("INTERNAL");
    return result.settings as z.input<typeof settingsSchema>;
  },
});

const SPACES_FLAG = "household.spaces";

const listedSpaceSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  role: z.enum(SPACE_ROLES).meta({ "x-extensible-enum": true }),
  /** The space this request works in: the one `Willowsum-Space` names, else the account's earliest. */
  current: z.boolean(),
});

function accountSpaces(ctx: ProtectedContext) {
  const { spaces, displayName } = householdServices(ctx);
  if (!spaces || !displayName) throw new ApiProblem("INTERNAL");
  return { spaces, displayName };
}

export const listSpacesRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/spaces",
  operationId: "listSpaces",
  summary: "Every space of the account, the earliest first (the space switcher)",
  access: { permission: "household.data.read", feature: FEATURE, flag: SPACES_FLAG },
  response: {
    status: 200,
    description:
      "The account's spaces. To work in one of them send its id as the `Willowsum-Space` header on a request of the API: without the header the account's earliest space is used; an id of a space the account does not belong to, or of none, is 404 NOT_FOUND. A space holds at most its own data: no request returns another space's",
    schema: z.object({ spaces: z.array(listedSpaceSchema) }),
  },
  handler: async (_input, ctx) => {
    const list = await accountSpaces(ctx).spaces.spacesOf(ctx.principal.userId);
    return {
      spaces: list.map(({ householdId, name, role }) => ({
        id: householdId,
        name,
        role,
        current: householdId === ctx.principal.householdId,
      })),
    };
  },
});

export const createSpaceRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/spaces",
  operationId: "createSpace",
  summary: "Create a new empty space of the account, its Owner (at most 10 owned spaces)",
  access: { permission: "household.create", feature: FEATURE, flag: SPACES_FLAG },
  create: true,
  idempotencyScope: "account",
  problems: ["LIMIT_REACHED", "SPACE_CLEARING"],
  bodyLimitBytes: 4 * 1024,
  request: {
    body: z.object({
      /** 1–60 characters after trimming, one line; uniqueness is not required. */
      name: z
        .string()
        .max(SPACE_NAME_MAX * 4)
        .refine((n) => spaceName(n) !== null, { error: "invalid_space_name" }),
      /** The browser's IANA time zone (FR 8); missing or not a name of the IANA database: `UTC`. */
      timeZone: z.string().max(64).optional(),
    }),
  },
  response: {
    status: 201,
    description:
      "The new space (EUR, EU region, no data, no members but the Owner); send its id as `Willowsum-Space` to work in it. 422 LIMIT_REACHED when the account already owns 10 spaces; 409 SPACE_CLEARING while a «clear all data» of the account is not finished",
    schema: settingsSchema.extend({ id: z.uuid() }),
  },
  handler: async ({ body }, ctx) => {
    const { spaces, displayName } = accountSpaces(ctx);
    const accountId = ctx.principal.userId;
    const owner = await displayName(accountId);
    if (owner === null) throw new ApiProblem("INTERNAL");
    const result = await spaces.createSpace({
      accountId,
      displayName: owner,
      name: body.name,
      ...(body.timeZone !== undefined ? { timeZone: body.timeZone } : {}),
    });
    if (result.kind === "invalid") throw new ApiProblem("VALIDATION_FAILED");
    if (result.kind === "clearing") throw new ApiProblem("SPACE_CLEARING");
    if (result.kind === "limit")
      throw new ApiProblem("LIMIT_REACHED", { extensions: { limit: SPACES_OWNED_MAX } });
    return {
      id: result.householdId,
      ...result.space,
      idleTimeoutMinutes: SPACE_IDLE_MINUTES_DEFAULT,
    } as z.input<typeof settingsSchema> & { id: string };
  },
});

export const householdRoutes = [getSpaceRoute, renameSpaceRoute, listSpacesRoute, createSpaceRoute];
