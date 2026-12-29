import { useEffect, useState } from "react";
import { useT } from "@willowsum/i18n";
import { outcome, useAuthApi } from "../../auth/api.ts";
import { accountMemoryPath } from "../../routing/routes.ts";
import { hrefFor } from "../../routing/useHashPath.ts";

/**
 * The way into an account's memory from its card (ENG-09@engine FR 13): only when something is remembered. The new
 * engine's flag is read first, so a space without it asks nothing that would answer «not found»; no answer, no trace.
 */
export function MemoryEntry({ accountId }: { accountId: string }) {
  const t = useT();
  const api = useAuthApi();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let live = true;
    void (async () => {
      const on = await outcome(api.GET("/v1/me/features"));
      if (!live || !on.ok || !on.data.features?.includes("import.reading-engine")) return;
      const list = await outcome(
        api.GET("/v1/import/accounts/{accountId}/formats", { params: { path: { accountId } } }),
      );
      if (live && list.ok) setShown(list.data.items.length > 0);
    })();
    return () => {
      live = false;
    };
  }, [api, accountId]);
  return shown ? (
    <p className="acard-memory">
      <a href={hrefFor(accountMemoryPath(accountId))}>{t("accountMemory.title")}</a>
    </p>
  ) : null;
}
