import { useCallback, useRef, useState } from "react";
import { outcome, useAuthApi } from "./api.ts";
import { endSession } from "./session.ts";
import { forgetSpace } from "../space/api.ts";
import { setReviewCount } from "../transactions/reviewCount.ts";
import { clearDeleted } from "../transactions/deleted.ts";

/**
 * «Вийти» of the profile menu (ACC-04@PoC AC3, defect #1123). `DELETE /v1/session` ends the session on the server and
 * removes its cookie; only after it answers does the client forget what it keeps of the session — the space, the
 * review count, a pending «Відмінити», the saved list views and the signed-in marker — tell the other tabs of the
 * browser (they leave too, FR 3) and open the plain «Вхід». A failed request changes nothing: the session is still
 * live on the server, so the user stays on the page and `failed` shows the error message.
 */
export function useSignOut(): {
  signOut: () => void;
  /** Above 0 while the error message of the last failed sign-out is shown; a new press hides it first. */
  failed: number;
  dismiss: () => void;
} {
  const api = useAuthApi();
  const pending = useRef(false);
  const [failed, setFailed] = useState(0);

  const signOut = useCallback(() => {
    if (pending.current) return;
    pending.current = true;
    setFailed(0);
    void outcome(api.DELETE("/v1/session")).then((o) => {
      pending.current = false;
      if (!o.ok) {
        setFailed((n) => n + 1);
        return;
      }
      forgetSpace(api);
      setReviewCount(null);
      clearDeleted();
      endSession("signed-out");
    });
  }, [api]);

  const dismiss = useCallback(() => setFailed(0), []);
  return { signOut, failed, dismiss };
}
