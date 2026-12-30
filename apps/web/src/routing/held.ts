/**
 * While a blocked navigation is on its way back to the form (`origin.ts`), the browser's address already shows where
 * the person was heading; the router keeps reading the form's address until the browser has returned.
 */
let held: string | null = null;

export const holdHash = (hash: string | null): void => {
  held = hash;
};

export const shownHash = (): string => held ?? window.location.hash;
