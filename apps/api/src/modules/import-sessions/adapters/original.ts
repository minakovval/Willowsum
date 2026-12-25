import { StatementParseError, type OriginalReader } from "../../file-parsers/index.ts";
import { FileNotFoundError, type FileStorage } from "../../file-storage/index.ts";
import { readOptionsOf, type ImportRecipesReader } from "../../import-recipes/index.ts";
import type { OriginalService } from "../application/index.ts";
import { readCorrectedErrorFile } from "../domain/index.ts";

/**
 * IMP-08@PoC FR 4: the original's page — file-storage's bytes, the recipe's file rules over the parse's own choice of
 * encoding and delimiter, and the isolated parse worker (the same limits and turns as the parse).
 */
export function createOriginalService(modules: {
  readonly files: Pick<FileStorage, "read">;
  readonly recipes: Pick<ImportRecipesReader, "forUsed">;
  readonly reader: OriginalReader;
}): OriginalService {
  return {
    async page(householdId, fileId, recipeId, reading, page, options) {
      const recipe = recipeId ? await modules.recipes.forUsed(householdId, recipeId) : null;
      try {
        // The bytes are read in the worker's turn: a queue of page reads holds no file in memory.
        return await modules.reader.readOriginal(
          async () => {
            const bytes = await modules.files.read(householdId, fileId);
            return (options?.asParsed ? readCorrectedErrorFile(bytes)?.statement : null) ?? bytes;
          },
          { ...(recipe ? readOptionsOf(recipe.recipe) : {}), ...reading },
          page,
        );
      } catch (error) {
        if (error instanceof FileNotFoundError) return null;
        throw error;
      }
    },
    async table(householdId, fileId, request) {
      try {
        return await modules.reader.readTable(() => modules.files.read(householdId, fileId), request);
      } catch (error) {
        if (error instanceof FileNotFoundError) return null;
        if (
          error instanceof StatementParseError &&
          (error.code === "NOT_A_SHEET" || error.code === "UNKNOWN_SHEET")
        )
          return null;
        throw error;
      }
    },
  };
}
