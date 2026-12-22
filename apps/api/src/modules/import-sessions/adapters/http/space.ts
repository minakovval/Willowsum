import { can } from "../../../access-scope/index.ts";
import type { ProtectedContext } from "../../../../platform/http/route.ts";
import { asViewer, type ViewerQueryRunner } from "../db/store.ts";

/** IMP-01@import FR 1: whether the caller sees sensitive documents, and so restricted batches and their originals. */
export function seesSensitive(member: ProtectedContext["principal"]): boolean {
  return can(member, "documents.sensitive");
}

/**
 * The route's transaction in the session's space with the caller as the viewer (IMP-01@main-flows FR 9): the module's
 * batch reads never return another user's draft, so every step of a route that names a batch answers «not found» for it.
 */
export function inSpace<T>(ctx: ProtectedContext, work: (q: ViewerQueryRunner) => Promise<T>): Promise<T> {
  return ctx.inHousehold((q) => work(asViewer(q, ctx.principal.userId, seesSensitive(ctx.principal))));
}
