import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import {
  AccountFormatNotFoundError,
  changeFormatField,
  forgetFormats,
  FORMATS_PER_ACCOUNT,
  listFormats,
  TemplateChangedError,
  type FormatsDeps,
  type ShownFormat,
} from "../../application/index.ts";
import {
  ACCOUNT_FORMAT_FIELDS,
  ACCOUNT_FORMAT_LIMITS,
  AccountFormatError,
  type FieldChange,
} from "../../domain/index.ts";
import { formatsTx } from "../db/account-formats.ts";
import { handOffNow, importRecipesServices } from "./services.ts";

/**
 * Account memory as a person sees it (ENG-09@engine FR 6, FR 13, FR 14, «Права»): the account's formats, one field
 * changed, a format or all of them erased. The rights are the templates'; only who sees the account itself gets
 * anything, a closed one too, so that its memory stays in reach. Off the new engine every route is «not found» before
 * anything is read. Imported operations and the hints of batches already read are not touched.
 */
const MODULE = "import-recipes";
const FEATURE = "data.import";
const READ = { permission: "household.data.read", feature: FEATURE } as const;
const WRITE = { permission: "household.data.write", feature: FEATURE } as const;
const PATH = "/v1/import/accounts/{accountId}/formats";

const accountParams = z.object({ accountId: z.uuid() });
const formatParams = accountParams.extend({ formatId: z.uuid() });
const column = z.int().min(1).max(ACCOUNT_FORMAT_LIMITS.columns);

const fieldSchema = z.object({
  field: z.enum(ACCOUNT_FORMAT_FIELDS).meta({ "x-extensible-enum": true }),
  /** True — two readings could not be told apart: there is no value, the file is asked about it (FR 12). */
  undistinguished: z.boolean(),
  /** «proof» (the file showed it) or «person»; null with `undistinguished`. */
  ground: z.enum(["proof", "person"]).meta({ "x-extensible-enum": true }).nullable(),
  value: z.unknown().meta({ description: "The remembered value; its shape depends on `field`" }),
  /** The columns the value stands on, numbered from 1 as in `columns` of the format. */
  columns: z.array(column).max(ACCOUNT_FORMAT_LIMITS.columns),
});

const formatSchema = z.object({
  id: z.uuid(),
  /** «Формат N» of the account. */
  number: z.number().int().min(1),
  /** The version a change names as `expectedVersion`. */
  version: z.number().int().min(1),
  confirmedAt: z.string(),
  /** The table's columns; `name` is null for a file without a header. */
  columns: z.array(z.object({ column, name: z.string().nullable() })).max(ACCOUNT_FORMAT_LIMITS.columns),
  /** What is remembered; a field that is not listed is not remembered. */
  fields: z.array(fieldSchema).max(ACCOUNT_FORMAT_FIELDS.length),
});

function present({ format, content }: ShownFormat): z.input<typeof formatSchema> {
  return {
    id: format.id,
    number: format.number,
    version: format.version,
    confirmedAt: format.confirmedAt.toISOString(),
    columns: content.columns.map((c, i) => ({ column: i + 1, name: c.name })),
    fields: ACCOUNT_FORMAT_FIELDS.flatMap((field): z.input<typeof fieldSchema>[] => {
      const f = content.fields[field];
      if (!f) return [];
      return "undistinguished" in f
        ? [{ field, undistinguished: true, ground: null, value: null, columns: [] }]
        : [{ field, undistinguished: false, ground: f.ground, value: f.value, columns: f.columns }];
    }),
  };
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AccountFormatNotFoundError) throw new ApiProblem("NOT_FOUND");
    if (error instanceof TemplateChangedError)
      throw new ApiProblem("TEMPLATE_CHANGED", { extensions: { currentVersion: error.currentVersion } });
    if (error instanceof AccountFormatError)
      throw new ApiProblem("VALIDATION_FAILED", {
        errors: [{ in: "body", path: "value", issue: "invalid" }],
      });
    throw error;
  }
}

/** The memory of an account the caller sees, or «not found»: scoped, off the engine, unknown or another space's. */
async function memoryOf(ctx: ProtectedContext, accountId: string) {
  if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
  const { memory, deps, audit } = importRecipesServices(ctx);
  const { householdId, userId } = ctx.principal;
  if (!memory || !(await memory.enabled(householdId))) throw new ApiProblem("NOT_FOUND");
  if (!(await deps.accountStatus?.(householdId, accountId))) throw new ApiProblem("NOT_FOUND");
  const formats: FormatsDeps = {
    run: (_, work) => ctx.inHousehold((q) => work(formatsTx(q))),
    keys: memory.keys,
    newId: deps.newId,
    now: deps.now,
  };
  return { formats, audit, ref: { householdId, accountId }, actorId: userId };
}

export const listAccountFormatsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: PATH,
  operationId: "listImportAccountFormats",
  summary:
    "What is remembered about the statements of an account (ENG-09 FR 6, FR 13): every format, newest version",
  access: READ,
  request: { params: accountParams },
  response: {
    status: 200,
    description: "The account's formats by number",
    schema: z.object({ items: z.array(formatSchema).max(FORMATS_PER_ACCOUNT) }),
  },
  handler: async ({ params }, ctx) => {
    const { formats, ref } = await memoryOf(ctx, params.accountId);
    return { items: (await listFormats(formats, ref)).map(present) };
  },
});

export const changeAccountFormatFieldRoute = defineRoute({
  module: MODULE,
  method: "PUT",
  path: `${PATH}/{formatId}/fields/{field}`,
  operationId: "changeImportAccountFormatField",
  summary:
    "Changes one remembered field (ENG-09 FR 13): the format's next version with the ground «person»; `expectedVersion` must be the current version, else 409 TEMPLATE_CHANGED",
  access: WRITE,
  request: {
    params: formatParams.extend({ field: z.enum(ACCOUNT_FORMAT_FIELDS) }),
    body: z.union([
      z.strictObject({
        expectedVersion: z.number().int().min(1),
        value: z.unknown().meta({ description: "The field's value, as the list returns it" }),
        columns: z.array(column).max(ACCOUNT_FORMAT_LIMITS.columns),
      }),
      z.strictObject({
        expectedVersion: z.number().int().min(1),
        undistinguished: z.literal(true),
      }),
    ]),
  },
  bodyLimitBytes: ACCOUNT_FORMAT_LIMITS.bytes,
  problems: ["TEMPLATE_CHANGED"],
  response: { status: 200, description: "The format after the change", schema: formatSchema },
  handler: async ({ params, body }, ctx) => {
    const { formats, audit, ref, actorId } = await memoryOf(ctx, params.accountId);
    const change: FieldChange =
      "undistinguished" in body ? { undistinguished: true } : { value: body.value, columns: body.columns };
    const { result, handOffs } = await guarded(() =>
      changeFormatField(formats, {
        ...ref,
        actorId,
        formatId: params.formatId,
        field: params.field,
        expectedVersion: body.expectedVersion,
        change,
      }),
    );
    await handOffNow(audit, ref.householdId, handOffs);
    return present(result);
  },
});

const erased = z.object({ deleted: z.number().int().min(0).max(FORMATS_PER_ACCOUNT) });

export const deleteAccountFormatRoute = defineRoute({
  module: MODULE,
  method: "DELETE",
  path: `${PATH}/{formatId}`,
  operationId: "deleteImportAccountFormat",
  summary: "Deletes a format with all its versions (ENG-09 FR 6); imported operations stay",
  access: WRITE,
  request: { params: formatParams },
  response: { status: 200, description: "Deleted", schema: erased },
  handler: async ({ params }, ctx) => {
    const { formats, audit, ref, actorId } = await memoryOf(ctx, params.accountId);
    const { result, handOffs } = await guarded(() =>
      forgetFormats(formats, { ...ref, actorId, formatId: params.formatId }),
    );
    await handOffNow(audit, ref.householdId, handOffs);
    return { deleted: result };
  },
});

export const eraseAccountFormatsRoute = defineRoute({
  module: MODULE,
  method: "DELETE",
  path: PATH,
  operationId: "eraseImportAccountFormats",
  summary:
    "«Стерти все» (ENG-09 FR 13): every format of the account with all versions; imported operations stay",
  access: WRITE,
  request: { params: accountParams },
  response: { status: 200, description: "Erased", schema: erased },
  handler: async ({ params }, ctx) => {
    const { formats, audit, ref, actorId } = await memoryOf(ctx, params.accountId);
    const { result, handOffs } = await forgetFormats(formats, { ...ref, actorId });
    await handOffNow(audit, ref.householdId, handOffs);
    return { deleted: result };
  },
});

export const accountFormatRoutes = [
  listAccountFormatsRoute,
  changeAccountFormatFieldRoute,
  deleteAccountFormatRoute,
  eraseAccountFormatsRoute,
];
