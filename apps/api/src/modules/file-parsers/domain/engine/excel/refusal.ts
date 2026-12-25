// Why a file is not read (IMP-01@engine FR 1, ENG-13 FR 5): codes only, never a part of the file.
import type { TextRefusal } from "../text/read-text.ts";

export type BookRefusal =
  "unsupported-content" | "old-excel" | "password-protected" | "web-page" | "damaged-book" | TextRefusal;

export interface Refused {
  readonly kind: "refused";
  readonly reason: BookRefusal;
}

/** Thrown inside the reader of a book only; the public functions turn it into `Refused`. */
export class Refusal extends Error {
  readonly reason: BookRefusal;
  constructor(reason: BookRefusal) {
    super(reason);
    this.name = "Refusal";
    this.reason = reason;
  }
}

export const refuse = (reason: BookRefusal = "damaged-book"): never => {
  throw new Refusal(reason);
};

/** Anything else thrown over hostile bytes is a damaged book: one bad file must not stop a batch. */
export const refused = (error: unknown): Refused => ({
  kind: "refused",
  reason: error instanceof Refusal ? error.reason : "damaged-book",
});
