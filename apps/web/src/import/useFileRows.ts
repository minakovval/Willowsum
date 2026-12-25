import { useEffect, useRef, useState } from "react";
import { useAuthApi } from "../auth/api.ts";
import { loadFileRows, type FileRow } from "./reviewApi.ts";
import { bounded } from "./useReviewStep.ts";

/**
 * The read values of the rows `wanted` of a file, a page of its rows at a time and only as far as those rows. Pages
 * already read are kept, so a longer list reads on from where it stopped.
 */
export function useFileRows(batchId: string, fileId: string, wanted: readonly number[]) {
  const api = useAuthApi();
  const [round, setRound] = useState(0);
  const [read, setRead] = useState<{ values: ReadonlyMap<number, FileRow>; all: boolean; failed: boolean }>({
    values: new Map(),
    all: false,
    failed: false,
  });
  const values = useRef(new Map<number, FileRow>());
  const next = useRef<string | null>(null);
  const done = useRef(false);
  const key = wanted.join(",");

  useEffect(() => {
    let live = true;
    void (async () => {
      const want = key === "" ? [] : key.split(",").map(Number);
      while (!done.current && !want.every((n) => values.current.has(n))) {
        const o = await bounded(loadFileRows(api, batchId, fileId, next.current));
        if (!live) return;
        if (!o.ok) {
          setRead({ values: new Map(values.current), all: false, failed: true });
          return;
        }
        for (const r of o.data.items) values.current.set(r.row, r);
        next.current = o.data.nextCursor;
        done.current = o.data.nextCursor === null;
      }
      setRead({ values: new Map(values.current), all: done.current, failed: false });
    })();
    return () => {
      live = false;
    };
  }, [api, batchId, fileId, key, round]);

  return {
    values: read.values,
    failed: read.failed,
    loading: !read.all && !wanted.every((n) => read.values.has(n)),
    retry: () => {
      setRead((x) => ({ ...x, failed: false }));
      setRound((n) => n + 1);
    },
  };
}
