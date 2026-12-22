import { useCallback, useState } from "react";
import { DEFAULT_DESIGN, DESIGN_ATTRIBUTE, designOf, type DesignName } from "../tokens/design.ts";

/** The design version an element draws in: that of the nearest `[data-design]` ancestor, else the default. */
export const designNear = (element: Element): DesignName =>
  designOf(element.closest(`[${DESIGN_ATTRIBUTE}]`) ?? element);

/** For a component whose markup or behaviour differs between versions: attach the ref to its root element. */
export function useDesign(): [DesignName, (element: Element | null) => void] {
  const [design, setDesign] = useState<DesignName>(DEFAULT_DESIGN);
  const ref = useCallback((element: Element | null) => {
    if (element) setDesign(designNear(element));
  }, []);
  return [design, ref];
}
