import { createHash } from "node:crypto";

export type PairFamily = "transfer" | "refund" | "hold";

/**
 * The stable id of a proposal card for the bulk actions (IMP-03 FR 33), whose engine names records by uuid: derived
 * (RFC 9562 version 8) from the kind and both transactions, so a transfer card and a refund card of one credit differ and
 * the pair keeps its id once confirmed or dismissed, which «Відмінити» needs.
 */
export function proposalId(family: PairFamily, firstId: string, secondId: string): string {
  const hex = createHash("sha256").update(`pair-proposal:${family}:${firstId}:${secondId}`).digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
