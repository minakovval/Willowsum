// The bank format descriptions as pinned with their version (ENG-12@engine FR 6). Change them: new `version` in
// `domain/engine/profiles/data.ts` and here, with the new digest the failing test prints.
import { createHash } from "node:crypto";

export const PINNED_PROFILES = {
  version: "2026-12-26",
  sha256: "438bfa3f7500b84dd848531a21b28ed628c0bb7bdd04cb8e0835a879bfb82cf6",
};

export const digestOf = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
