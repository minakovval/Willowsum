import { useEffect, useState } from "react";
import type { paths } from "@willowsum/api-contract";
import { outcome, useAuthApi } from "../../auth/api.ts";
import type { Rule } from "../api.ts";

/**
 * BUD-14@main-flows FR 2, FR 4–FR 6: the groups of rules «Можна об'єднати» as the server reads them (module
 * `categorization`, routes `…/category-rules/merge-groups`, `merge`, `merges/{id}/undo`). The screen holds no rule
 * logic: which rules can be merged, what the merged rule is and how many transactions it touches are the server's.
 */
export type MergeGroups =
  paths["/v1/category-rules/merge-groups"]["get"]["responses"]["200"]["content"]["application/json"];
export type MergeGroup = MergeGroups["items"][number];

/**
 * The groups to offer, read again whenever the rules are (`rules` changes after every merge, undo, edit or move). A
 * failed read offers nothing: the table stays as it is and the line is not shown.
 */
export function useMergeGroups(rules: readonly Rule[] | null): MergeGroups | null {
  const api = useAuthApi();
  const [read, setRead] = useState<{ for: readonly Rule[] | null; groups: MergeGroups | null }>({
    for: null,
    groups: null,
  });
  useEffect(() => {
    if (rules === null) return;
    let live = true;
    void outcome(api.GET("/v1/category-rules/merge-groups")).then((o) => {
      if (live) setRead({ for: rules, groups: o.ok ? o.data : null });
    });
    return () => {
      live = false;
    };
  }, [api, rules]);
  return rules !== null && read.for === rules ? read.groups : null;
}
