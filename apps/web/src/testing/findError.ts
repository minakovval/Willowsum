import { waitFor } from "@testing-library/react";

/**
 * The shared error card of a first load (CMP-24): found by its state, and announced politely (`role="status"`), so the
 * other live regions of a page do not answer for it.
 */
export async function findLoadError(scope: ParentNode = document): Promise<HTMLElement> {
  return waitFor(() => {
    const found = scope.querySelector<HTMLElement>("[data-state='error'][role='status']");
    if (!found) throw new Error("the error of the load is not shown");
    return found;
  });
}
