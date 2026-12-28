import { inSpace } from "./space.ts";
import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import { readOptionsOf, RECIPE_LIMITS, rulesOf, validateRecipe } from "../../../import-recipes/index.ts";
import {
  AnswersRefused,
  applyReparse,
  BatchAppliedError,
  createReparseGate,
  parseRefusal,
  ParseRefused,
  previewReparse,
  previewReparseRows,
  REPARSE_ROWS_LIMITS,
  ReparseBusy,
  REVIEW_ROW_STATES,
  ROW_ISSUE_DETAILS,
  ROW_ISSUES,
  ReparseNotConfirmed,
  type ReparseContext,
  type ReparsePreview,
  type ReparseRecipe,
} from "../../application/index.ts";
import { batchesTx } from "../db/store.ts";
import { storageRejection } from "../parse-ports.ts";
import { guarded, owner } from "./routes.ts";
import { handOffNow, importSessionsServices } from "./services.ts";

/**
 * Re-parse of a parsed file with another template or a recipe from the editor (IMP-07@PoC FR 8–12, AC3–AC6): the
 * preview of what changes (nothing written) and the confirmed re-parse. The stored original is read again in the
 * isolated parse worker — never uploaded again. The space is the session's: a batch or a file of another space is «not
 * found», a scoped member sees no batch; a recipe from the editor is the Owner's (FR 11, «Рецепт для поточного файлу
 * застосовує Owner»). Texts of rows keep an IBAN or a card's last 4 characters; nothing of a row goes to a log, an error
 * or the audit.
 */
const MODULE = "import-sessions";
export const WRITE = { permission: "household.data.write", feature: "data.import" } as const;
export const fileParams = z.object({ batchId: z.uuid(), fileId: z.uuid() });
export const extensible = { "x-extensible-enum": true } as const;
/** The kinds of a person's decision (`DecisionInput`). */
const LOST_KINDS = [
  "file-account",
  "account-currency",
  "file-accounts-confirm",
  "account",
  "balance",
  "row",
  "row-fields",
  "fill-amount",
  "reading",
  "date-order",
  "group",
  "flag",
  "file-category",
  "file-categories",
] as const;
/** #624, security review of #803: the process's bound on each space's re-parses (the hour's ceiling, two at once). */
export const REPARSE_GATE = createReparseGate();

const recipeChoice = {
  /** A template of the space (FR 8). */
  recipeId: z.uuid().optional(),
  /** FR 11: a recipe from the editor, applied to this file only and never saved (the Owner's). */
  recipe: z.unknown().optional().meta({
    description:
      "FR 11: a recipe from the editor (the same as a template's `recipe`), applied to this file only and never saved; checked by the module: an invalid one is 422 RECIPE_INVALID. Its account binding is not checked. Exactly one of recipeId and recipe",
  }),
};

const sideSchema = z
  .object({
    row: z.number().int(),
    date: z.string().nullable(),
    /** Exact decimal text, as the rows of the parse. */
    amount: z.string().nullable(),
    currency: z.string().nullable(),
    description: z.string().nullable(),
    counterparty: z.string().nullable(),
    /** The name of the row's account in a file with several; null — no list of accounts, or in none. */
    account: z.string().nullable(),
    state: z.enum(REVIEW_ROW_STATES).meta(extensible),
    /** Why the row is «помилка» (the codes of «Перевірка»); null — it is not. */
    issue: z.enum(ROW_ISSUES).meta(extensible).nullable(),
    issueDetail: z.enum(ROW_ISSUE_DETAILS).meta(extensible).nullable(),
  })
  .nullable();

export const previewSchema = z.object({
  rowsBefore: z.number().int(),
  rowsAfter: z.number().int(),
  changed: z.number().int(),
  added: z.number().int(),
  removed: z.number().int(),
  /** FR 10: the person's decisions the new reading keeps. */
  decisionsCarried: z.number().int(),
  /** FR 8 «рішення під загрозою»: decisions that would be lost (their row is gone, or nothing is left to decide). */
  decisionsAtRisk: z.number().int(),
  /** The same decisions by kind; `accounts` — of `file-account`, empty for the file's one account. */
  decisionsLost: z.array(
    z.object({
      kind: z.enum(LOST_KINDS).meta(extensible),
      count: z.number().int(),
      accounts: z.array(z.object({ name: z.string(), currency: z.string().nullable() })),
    }),
  ),
  /** Rows that were «помилка» and are read now; rows of the new reading still in «помилка». */
  errorsFixed: z.number().int(),
  errorsAfter: z.number().int(),
  /** Up to 200, in the order of the file; `more` — there are more. */
  changes: z.array(
    z.object({
      change: z.enum(["changed", "added", "removed"]).meta(extensible),
      before: sideSchema,
      after: sideSchema,
    }),
  ),
  more: z.boolean(),
  /** FR 9: the template was made for another format than the file's: «Я переглянув зміну формату» is needed. */
  formatChanged: z.boolean(),
  recipeFormat: z.enum(["match", "changed", "unknown"]).meta(extensible),
});

export const present = (p: ReparsePreview): z.input<typeof previewSchema> => ({
  rowsBefore: p.rowsBefore,
  rowsAfter: p.rowsAfter,
  changed: p.changed,
  added: p.added,
  removed: p.removed,
  decisionsCarried: p.decisionsCarried,
  decisionsAtRisk: p.decisionsAtRisk,
  decisionsLost: p.decisionsLost.map((l) => ({ ...l, accounts: l.accounts.map((a) => ({ ...a })) })),
  errorsFixed: p.errorsFixed,
  errorsAfter: p.errorsAfter,
  changes: p.changes.map((c) => ({
    change: c.change,
    before: c.before ? { ...c.before } : null,
    after: c.after ? { ...c.after } : null,
  })),
  more: p.more,
  formatChanged: p.formatChanged,
  recipeFormat: p.recipeFormat,
});

/** The refusals of a re-parse: «Партію вже застосовано», the confirmation missing, the original not read. */
export async function reparseGuarded<T>(work: () => Promise<T>): Promise<T> {
  return guarded(async () => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof BatchAppliedError) throw new ApiProblem("IMPORT_BATCH_APPLIED");
      if (error instanceof AnswersRefused)
        throw new ApiProblem("IMPORT_PARSE_INVALID", {
          errors: error.errors.map((e) => ({ in: "body" as const, ...e })),
        });
      if (error instanceof ReparseBusy) throw new ApiProblem("RATE_LIMITED", { retryAfterS: 5 });
      if (error instanceof ReparseNotConfirmed)
        throw new ApiProblem("REPARSE_NOT_CONFIRMED", {
          errors: [{ in: "body", path: error.missing, issue: "required" }],
        });
      if (error instanceof ParseRefused) {
        const r = parseRefusal(error.code, storageRejection);
        throw new ApiProblem("IMPORT_REPARSE_REFUSED", {
          detail: r.message.en,
          extensions: { rejection: { code: r.code, ...(r.ceiling ? { ceiling: r.ceiling } : {}) } },
        });
      }
      throw error;
    }
  });
}

/** The re-parse's side of the request: the space's transaction, key, ports and gate. */
export function reparseContext(ctx: ProtectedContext): ReparseContext {
  const { deps, parse } = importSessionsServices(ctx);
  if (!parse?.reparse) throw new ApiProblem("INTERNAL");
  const { householdId } = ctx.principal;
  return {
    deps,
    run: (work) => inSpace(ctx, (q) => work(batchesTx(q))),
    open: (purpose, sealed) => parse.keys.openBytes(householdId, purpose, sealed),
    ports: parse.reparse,
    householdId,
    gate: REPARSE_GATE,
  };
}

/** The services of a re-parse, the request's recipe resolved: a template of the space, or one from the editor. */
async function reparseOf(
  ctx: ProtectedContext,
  body: { readonly recipeId?: string | undefined; readonly recipe?: unknown },
): Promise<{ context: ReparseContext; choice: ReparseRecipe }> {
  owner(ctx);
  const { parse } = importSessionsServices(ctx);
  if (!parse?.reparse) throw new ApiProblem("INTERNAL");
  const { householdId } = ctx.principal;
  const hasRecipe = body.recipe !== undefined;
  if ((body.recipeId === undefined) === !hasRecipe)
    throw new ApiProblem("IMPORT_PARSE_INVALID", {
      errors: [{ in: "body", path: "recipeId", issue: "ONE_OF_RECIPE_ID_OR_RECIPE" }],
    });
  let choice: ReparseRecipe;
  if (body.recipeId !== undefined) {
    // Another space's template is the same answer as an unknown one.
    const found = await parse.recipes.forParse(householdId, body.recipeId);
    const recipe = found ? await parse.reparse.recipe(householdId, body.recipeId) : null;
    if (!found || !recipe)
      throw new ApiProblem("IMPORT_PARSE_INVALID", {
        errors: [{ in: "body", path: "recipeId", issue: "UNKNOWN_RECIPE" }],
      });
    // IMP-07 FR 5, EC1: a stale template is applied only after it is saved again from the editor.
    if (found.stale) throw new ApiProblem("TEMPLATE_STALE", { detail: "recipeId" });
    choice = { kind: "template", recipe };
  } else {
    // FR 11 and the business rule: the recipe for the current file is the Owner's.
    if (ctx.principal.role !== "owner") throw new ApiProblem("FORBIDDEN");
    const checked = validateRecipe(body.recipe);
    if (!checked.ok)
      throw new ApiProblem("RECIPE_INVALID", {
        extensions: {
          recipeErrors: checked.errors.map((e) => ({
            code: e.code,
            path: e.path,
            ...(e.reason ? { reason: e.reason } : {}),
          })),
        },
      });
    const symbols = checked.recipe.numbers?.currencySymbols;
    choice = {
      kind: "editor",
      recipe: {
        options: readOptionsOf(checked.recipe),
        rules: rulesOf(checked.recipe, null),
        ...(symbols ? { currencySymbols: symbols } : {}),
      },
    };
  }
  return { choice, context: reparseContext(ctx) };
}

const PROBLEMS = [
  "BATCH_STATE_CONFLICT",
  "IMPORT_BATCH_APPLIED",
  "IMPORT_PARSE_INVALID",
  "IMPORT_REPARSE_REFUSED",
  "RECIPE_INVALID",
  "TEMPLATE_STALE",
] as const;

export const previewImportReparseRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/files/{fileId}/reparse/preview",
  operationId: "previewImportReparse",
  summary:
    "The preview of reading a parsed file again with another template or a recipe from the editor (IMP-07 FR 8, AC3): rows before and after, changed, added and removed, the decisions at risk and up to 200 row changes; the same row in both readings is told by its date, amount, currency and description. Nothing is written",
  access: WRITE,
  bodyLimitBytes: 2 * RECIPE_LIMITS.bytes,
  request: { params: fileParams, body: z.strictObject(recipeChoice) },
  problems: [...PROBLEMS],
  response: { status: 200, description: "What the re-parse would change", schema: previewSchema },
  handler: async ({ params, body }, ctx) => {
    const { context, choice } = await reparseOf(ctx, body);
    return present(
      await reparseGuarded(() => previewReparse(context, params.batchId, params.fileId, choice)),
    );
  },
});

const rowsSchema = z.object({
  /** Rows the recipe reads in the whole file, and how many are in each state. */
  rowCount: z.number().int(),
  states: z.object(Object.fromEntries(REVIEW_ROW_STATES.map((s) => [s, z.number().int()]))),
  from: z.number().int(),
  rows: z.array(
    z.object({
      row: z.number().int(),
      state: z.enum(REVIEW_ROW_STATES).meta(extensible),
      date: z.string().nullable(),
      /** Exact decimal text. */
      amount: z.string().nullable(),
      currency: z.string().nullable(),
      description: z.string().nullable(),
      counterparty: z.string().nullable(),
      /** IMP-09@main-flows AC1: the account of the row when the recipe maps an account column (a number keeps its last 4 characters); null — none. */
      account: z.string().nullable(),
    }),
  ),
  more: z.boolean(),
  /** IMP-06@main-flows FR 1: the role of each column as the reading gives it (the recipe's choice, else the engine's). */
  columns: z.array(
    z.object({
      column: z.number().int(),
      header: z.string().nullable(),
      role: z.string(),
      /** The day, the month or the year of a date printed in three columns; null — not a part of a date. */
      part: z.enum(["day", "month", "year"]).nullable(),
    }),
  ),
  /** IMP-08@main-flows FR 3: the rows of the table that are not read (no date or no amount), a few with the reason. */
  unread: z.object({
    count: z.number().int(),
    examples: z.array(
      z.object({
        row: z.number().int(),
        reason: z.enum(["no-date", "no-amount", "date-unrecognised"]),
      }),
    ),
  }),
});

export const previewImportReparseRowsRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/files/{fileId}/reparse/rows",
  operationId: "previewImportReparseRows",
  summary:
    "The live preview of a recipe from the editor (IMP-09 FR 6): how a window of the file's rows is read with the unsaved `recipe` — each row's state, date, amount, currency and description (an IBAN or a card number keeps its last 4 characters; a text is cut at 200 characters after the mask) — `rows` from file row `from` (default 200, at most 500), and the counts of the whole file by state. The recipe is checked as for a save (422 RECIPE_INVALID); the stored original is read in the isolated parse worker under the re-parse's limits; nothing is written. The Owner's",
  access: WRITE,
  bodyLimitBytes: 2 * RECIPE_LIMITS.bytes,
  request: {
    params: fileParams,
    body: z.strictObject({
      recipe: recipeChoice.recipe,
      from: z.number().int().min(1).max(1_048_576).default(1),
      rows: z.number().int().min(1).max(REPARSE_ROWS_LIMITS.maxRows).default(REPARSE_ROWS_LIMITS.rows),
    }),
  },
  problems: [...PROBLEMS],
  response: {
    status: 200,
    description: "A window of the file's rows as the recipe reads them",
    schema: rowsSchema,
  },
  handler: async ({ params, body }, ctx) => {
    if (body.recipe === undefined)
      throw new ApiProblem("IMPORT_PARSE_INVALID", {
        errors: [{ in: "body", path: "recipe", issue: "required" }],
      });
    const { context, choice } = await reparseOf(ctx, { recipe: body.recipe });
    const rows = await reparseGuarded(() =>
      previewReparseRows(context, params.batchId, params.fileId, choice, {
        from: body.from,
        rows: body.rows,
      }),
    );
    return {
      ...rows,
      rows: rows.rows.map((r) => ({ ...r })),
      columns: rows.columns.map((c) => ({ ...c })),
      unread: { ...rows.unread, examples: rows.unread.examples.map((e) => ({ ...e })) },
    };
  },
});

export const reparseImportFileRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/batches/{batchId}/files/{fileId}/reparse",
  operationId: "reparseImportFile",
  summary:
    "Reads a parsed file again with another template or a recipe from the editor (IMP-07 FR 8–12, AC4–AC6): only with `confirmed`, and with `formatChangeReviewed` when the template's format is not the file's (422 REPARSE_NOT_CONFIRMED); the person's decisions on rows present in both readings are carried; an applied batch is 409 IMPORT_BATCH_APPLIED «Партію вже застосовано»",
  access: WRITE,
  bodyLimitBytes: 2 * RECIPE_LIMITS.bytes,
  request: {
    params: fileParams,
    body: z.strictObject({
      ...recipeChoice,
      /** FR 9, AC5: the explicit confirmation of the re-parse. */
      confirmed: z.boolean().optional(),
      /** FR 9: «Я переглянув зміну формату» — needed when the template's format is not the file's. */
      formatChangeReviewed: z.boolean().optional(),
    }),
  },
  problems: [...PROBLEMS, "REPARSE_NOT_CONFIRMED"],
  response: {
    status: 200,
    description: "What the re-parse changed, and the batch's state after it",
    schema: previewSchema.extend({ state: z.string().meta(extensible) }),
  },
  handler: async ({ params, body }, ctx) => {
    const { context, choice } = await reparseOf(ctx, body);
    const { audit } = importSessionsServices(ctx);
    const { result, handOffs } = await reparseGuarded(() =>
      applyReparse(context, ctx.principal.userId, params.batchId, params.fileId, choice, {
        confirmed: body.confirmed === true,
        formatChangeReviewed: body.formatChangeReviewed === true,
      }),
    );
    await handOffNow(audit, context.householdId, handOffs);
    return { ...present(result), state: result.state };
  },
});

export const importReparseRoutes = [
  previewImportReparseRoute,
  previewImportReparseRowsRoute,
  reparseImportFileRoute,
];
