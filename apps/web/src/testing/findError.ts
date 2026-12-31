import { waitFor } from "@testing-library/react";

/** CMP-24: the shared card of a failed first load, by state and `role="status"` (other live regions stay out). */
export const findLoadError = (scope: ParentNode = document) =>
  waitFor(() => {
    const found = scope.querySelector<HTMLElement>("[data-state='error'][role='status']");
    if (!found) throw new Error("the error of the load is not shown");
    return found;
  });
