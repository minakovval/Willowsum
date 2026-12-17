import { useCallback, useEffect, useState } from "react";
import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, useAuthApi, type Outcome } from "../auth/api.ts";
import { importPath, type ImportStep } from "../routing/routes.ts";
import type { Json } from "./api.ts";

/**
 * IMP-01@main-flows FR 9, IMP-08@main-flows FR 2 (G13): the import draft of the caller. The server shows a draft to the
 * user who started it only (another user's draft is `null`), so the screen shows whatever it gets and filters nothing.
 */
export type Draft = NonNullable<Json<operations["getImportDraft"]>["draft"]>;

export const loadDraft = (api: ApiClient): Promise<Outcome<Json<operations["getImportDraft"]>>> =>
  outcome(api.GET("/v1/import/draft"));

/** «Продовжити імпорт», or the same file again (its SHA-256): the draft opens and its 30 days start again. */
export const openDraft = (
  api: ApiClient,
  contentSha256?: readonly string[],
): Promise<Outcome<Json<operations["openImportDraft"]>>> =>
  outcome(
    api.POST("/v1/import/draft/open", {
      body: contentSha256 ? { contentSha256: [...contentSha256] } : {},
    }),
  );

/**
 * IMP-08@main-flows AC22: the wizard moved to `step`; the server keeps the draft on it. A failed save leaves the step
 * kept on this device (`rememberStep`), so the answer is not needed by the screen.
 */
export const saveDraftStep = (
  api: ApiClient,
  batchId: string,
  step: Exclude<ImportStep, "rules">,
): Promise<Outcome<Json<operations["moveImportDraftStep"]>>> =>
  outcome(api.PUT("/v1/import/draft/step", { body: { batchId, step } }));

export type DraftState =
  | { readonly kind: "loading" }
  | { readonly kind: "none" }
  | { readonly kind: "ready"; readonly draft: Draft }
  | { readonly kind: "error" };

/** The caller's draft for a page; `retry` reads it again (after a draft is deleted or opened). */
export function useImportDraft(): { state: DraftState; retry: () => void } {
  const api = useAuthApi();
  const [state, setState] = useState<DraftState>({ kind: "loading" });
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    void (async () => {
      const o = await loadDraft(api);
      if (!live) return;
      setState(
        !o.ok ? { kind: "error" } : o.data.draft ? { kind: "ready", draft: o.data.draft } : { kind: "none" },
      );
    })();
    return () => {
      live = false;
    };
  }, [api, round]);
  const retry = useCallback(() => setRound((n) => n + 1), []);
  return { state, retry };
}

const STEP_KEY = (batchId: string) => `ws.import.step.${batchId}`;
const STEPS = ["files", "accounts", "categories", "review", "result"] as const;

/**
 * The step the user left the draft on, kept on this device: the server keeps the draft's files and decisions, the
 * address of a step is the wizard's own (IMP-08@main-flows FR 2). A draft opened on another device starts at «Файли».
 */
export function rememberStep(batchId: string, step: ImportStep): void {
  if (step === "rules") return;
  try {
    window.localStorage.setItem(STEP_KEY(batchId), step);
  } catch {
    /* storage is off: the draft opens at the first step */
  }
}

export function savedStep(batchId: string, serverStep?: string): Exclude<ImportStep, "rules"> {
  // IMP-08@main-flows AC22: the server's step is the one every device opens; this device's is the fallback.
  const fromServer = STEPS.find((s) => s === serverStep);
  if (fromServer) return fromServer;
  let value: string | null = null;
  try {
    value = window.localStorage.getItem(STEP_KEY(batchId));
  } catch {
    value = null;
  }
  return STEPS.find((s) => s === value) ?? "files";
}

/** The address «Продовжити імпорт» opens: the draft's batch on the step it was left on. */
export const draftPath = (batchId: string, serverStep?: string): string =>
  importPath(batchId, savedStep(batchId, serverStep));

/** SHA-256 of a file as lower-case hex (the key «the same file again» opens the draft by). */
export async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
