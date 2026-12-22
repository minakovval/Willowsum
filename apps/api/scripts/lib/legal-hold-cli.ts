/** A command of scripts/legal-hold.ts (NFR-12@accounts FR 6). */
export type LegalHoldCommand =
  | {
      readonly kind: "place" | "lift";
      readonly subject: { readonly kind: "space" | "account"; readonly id: string };
      /** A reference to the reason (a case or ticket number), never its text. */
      readonly reasonRef: string;
    }
  | { readonly kind: "list" };

export const LEGAL_HOLD_USAGE = `Usage: node scripts/legal-hold.ts <command>
  place --space <uuid> | --account <uuid> --reason <ref>   stop every final deletion of it until lifted
  lift  --space <uuid> | --account <uuid> --reason <ref>
  list                                                    every hold, ids and times
<ref> is a case or ticket number (letters, digits, . _ / # -; at most 100), never a description.
Needs the processes' configuration (WS_DB_*, module passwords) and DATABASE_URL (the migration role).`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REF_RE = /^[A-Za-z0-9._/#-]{1,100}$/;

export function parseLegalHoldCommand(argv: readonly string[]): LegalHoldCommand {
  const [command, ...rest] = argv;
  if (command === "list") {
    if (rest.length !== 0) throw new Error("list: no arguments");
    return { kind: "list" };
  }
  if (command !== "place" && command !== "lift") throw new Error("Unknown command");
  const [flag, id, reasonFlag, reasonRef, ...extra] = rest;
  if ((flag !== "--space" && flag !== "--account") || !id || !UUID_RE.test(id))
    throw new Error(`${command}: --space <uuid> | --account <uuid>`);
  if (reasonFlag !== "--reason" || !reasonRef || !REF_RE.test(reasonRef) || extra.length !== 0)
    throw new Error(`${command}: --reason <ref>`);
  return { kind: command, subject: { kind: flag === "--space" ? "space" : "account", id }, reasonRef };
}
