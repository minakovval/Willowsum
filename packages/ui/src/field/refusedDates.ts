import { createContext, useCallback, useRef, useState } from "react";

/** A date field tells the form around it that it holds a typed date it did not take (UX guide 6.6). */
export const RefusedDates = createContext<((id: string, refused: boolean) => void) | null>(null);

/**
 * For whatever saves a form: the value of such a field is still the earlier one, so saving must wait until the text is
 * put right. Give `report` to `RefusedDates.Provider`; `any` disables a button, `held()` is read at the moment of saving.
 */
export function useRefusedDates() {
  const ids = useRef(new Set<string>());
  const [any, setAny] = useState(false);
  const report = useCallback((id: string, refused: boolean) => {
    if (refused) ids.current.add(id);
    else ids.current.delete(id);
    setAny(ids.current.size > 0);
  }, []);
  const held = useCallback(() => ids.current.size > 0, []);
  return { any, held, report };
}
