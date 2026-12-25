import { runIsolated } from "../../../platform/process/isolated.ts";
import { PARSE_LIMITS, StatementParseError, type OriginalReader } from "../../file-parsers/index.ts";
import { FileNotFoundError, type FileStorage } from "../../file-storage/index.ts";
import { readOptionsOf, type ImportRecipesReader } from "../../import-recipes/index.ts";
import type { OriginalService } from "../application/index.ts";
import { readCorrectedErrorFile } from "../domain/index.ts";

const ERROR_FILE_WORKER = new URL("./error-file-worker.ts", import.meta.url);
/** Enough for the header line that tells a corrected error file. */
const HEADER_BYTES = 4096;

/** The statement a corrected error file is read as, or null for any other file. */
async function correctedStatement(bytes: Uint8Array): Promise<Uint8Array | null> {
  // The header alone is looked at here; the whole file is read in the worker.
  if (!readCorrectedErrorFile(bytes.subarray(0, HEADER_BYTES))) return null;
  const outcome = await runIsolated<Uint8Array | null>(ERROR_FILE_WORKER, { bytes }, [], PARSE_LIMITS);
  if (outcome.ok) return outcome.value;
  throw new StatementParseError("CORRUPTED");
}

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
        let rebuilt = false;
        // The bytes are read in the worker's turn: a queue of page reads holds no file in memory.
        const shown = await modules.reader.readOriginal(
          async () => {
            const bytes = await modules.files.read(householdId, fileId);
            const statement = options?.asParsed ? await correctedStatement(bytes) : null;
            rebuilt = statement !== null;
            return statement ?? bytes;
          },
          { ...(recipe ? readOptionsOf(recipe.recipe) : {}), ...reading },
          page,
        );
        return rebuilt ? { ...shown, rebuilt: true as const } : shown;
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
