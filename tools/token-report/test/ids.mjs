// Створено: 2026-12-04
// Transcript-shaped model identifiers, built from parts so that no exact identifier is written into a committed file.
export const OPUS = ["claude", "opus", "5", "5"].join("-");
export const SONNET = ["claude", "sonnet", "5", "5"].join("-");
export const FABLE = ["claude", "fable", "5", "2"].join("-");
export const HAIKU = ["claude", "haiku", "9"].join("-");
// #1028: the one place the tests list the families and which exact id belongs to which (records.mjs FAMILIES is the code's list).
export const FAMILY_OF = Object.freeze({ [OPUS]: "opus", [SONNET]: "sonnet", [FABLE]: "fable", [HAIKU]: "haiku" });
