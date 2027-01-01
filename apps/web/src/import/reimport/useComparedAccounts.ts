import { useEffect, useState } from "react";
import { useAuthApi } from "../../auth/api.ts";
import { accountNames } from "../../transactions/list.ts";

export interface ComparedAccounts {
  readonly ids: readonly string[];
  readonly names: ReadonlyMap<string, string>;
}

/**
 * The names of the accounts a comparison covers (UX guide 3.6), from the person's own list of accounts. `undefined`
 * while it is read and when a name is not in it: the summary then says nothing about accounts.
 */
export function useComparedAccounts(ids: readonly string[]): ComparedAccounts | undefined {
  const api = useAuthApi();
  const key = [...new Set(ids)].sort().join(",");
  const [read, setRead] = useState<{ key: string; value: ComparedAccounts }>();
  useEffect(() => {
    if (!key) return;
    let live = true;
    const wanted = key.split(",");
    accountNames(api).then(
      (names) => {
        if (live && wanted.every((id) => names.has(id))) setRead({ key, value: { ids: wanted, names } });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, key]);
  return read?.key === key ? read.value : undefined;
}
