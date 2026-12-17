import { useCallback, useEffect, useRef, useState } from "react";
import type { MessageKey } from "@willowsum/i18n";
import { useAuthApi } from "../auth/api.ts";
import { joinAccount, refusalKey, splitWallet, undoWalletMove, type Failed } from "./walletMovesApi.ts";

/** A split the person can still undo: the move, the names and the last moment the server accepts «Скасувати». */
export interface Move {
  readonly moveId: string;
  readonly name: string;
  readonly currency: string;
  readonly until: string;
}

/** What the last action did, for the line under the section. */
export type Notice =
  | { readonly kind: "split"; readonly move: Move }
  | { readonly kind: "undone"; readonly move: Move }
  | { readonly kind: "joined"; readonly name: string; readonly target: string }
  | { readonly kind: "failed"; readonly key: MessageKey };

/**
 * IMP-02@main-flows FR 2: the actions on the accounts that exist already. One action runs at a time (the buttons
 * are disabled meanwhile, so a double press makes one request); after each success `refresh` reads the accounts
 * again. The undo list lives in the page only: the server has no list of moves, so a reload forgets it.
 */
export function useWalletMoves(refresh: () => Promise<void>) {
  const api = useAuthApi();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [moves, setMoves] = useState<readonly Move[]>([]);
  const alive = useRef(true);
  const running = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const run = useCallback(async (act: () => Promise<{ ok: true; commit: () => Promise<void> } | Failed>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const out = await act();
      if (!alive.current) return;
      if (out.ok) await out.commit();
      else setNotice({ kind: "failed", key: refusalKey(out) });
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }, []);

  const split = useCallback(
    (accountId: string, code: string) =>
      run(async () => {
        const out = await splitWallet(api, accountId, code);
        if (!out.ok) return out;
        const move: Move = {
          moveId: out.data.moveId,
          name: out.data.account.name,
          currency: code,
          until: out.data.undoableUntil,
        };
        return {
          ok: true as const,
          commit: async () => {
            setMoves((m) => [...m, move]);
            setNotice({ kind: "split", move });
            await refresh();
          },
        };
      }),
    [api, refresh, run],
  );

  const join = useCallback(
    (targetId: string, otherId: string, names: { name: string; target: string }) =>
      run(async () => {
        const out = await joinAccount(api, targetId, otherId);
        if (!out.ok) return out;
        return {
          ok: true as const,
          commit: async () => {
            setNotice({ kind: "joined", ...names });
            await refresh();
          },
        };
      }),
    [api, refresh, run],
  );

  const undo = useCallback(
    (move: Move) =>
      run(async () => {
        const out = await undoWalletMove(api, move.moveId);
        if (!out.ok) {
          // The server will not take it back (7 days, changed accounts, already undone): the button goes away.
          if (out.kind === "problem" && /^ACCOUNT_WALLET_MOVE_/.test(out.problem.code ?? ""))
            setMoves((m) => m.filter((x) => x.moveId !== move.moveId));
          return out;
        }
        return {
          ok: true as const,
          commit: async () => {
            setMoves((m) => m.filter((x) => x.moveId !== move.moveId));
            setNotice({ kind: "undone", move });
            await refresh();
          },
        };
      }),
    [api, refresh, run],
  );

  return { busy, notice, moves, split, join, undo };
}
