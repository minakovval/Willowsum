import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { ProtectedContext } from "../../../../platform/http/route.ts";
import { importSessionsServices } from "./services.ts";

/** Opens a sealed value of the session's space. */
export const opener = (ctx: ProtectedContext) => {
  const { parse } = importSessionsServices(ctx);
  if (!parse) throw new ApiProblem("INTERNAL");
  const { householdId } = ctx.principal;
  return (purpose: string, sealed: Uint8Array) => parse.keys.openBytes(householdId, purpose, sealed);
};
