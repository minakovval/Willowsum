// Which language packs read a page (IMP-13@import FR 3, FR 13): the seven release languages, at most three packs,
// English always last.
import { OcrError } from "./limits.ts";

/** The release's languages (a hint names one by its ISO 639-1 code) and the pack of each. */
export const PACK_OF = {
  uk: "ukr",
  en: "eng",
  de: "deu",
  es: "spa",
  pl: "pol",
  fr: "fra",
  ca: "cat",
} as const;

export type OcrPack = (typeof PACK_OF)[keyof typeof PACK_OF];

export const MAX_PACKS = 3;

const isLanguage = (code: string): code is keyof typeof PACK_OF => Object.hasOwn(PACK_OF, code);

const withEnglish = (packs: readonly OcrPack[]): OcrPack[] => [
  ...[...new Set(packs.filter((pack) => pack !== "eng"))].slice(0, MAX_PACKS - 1),
  "eng",
];

/** The packs for hinted languages; a language outside the release is refused. */
export function packsForHint(languages: readonly string[]): OcrPack[] {
  return withEnglish(
    languages.map((code) => {
      if (!isLanguage(code)) throw new OcrError("LANGUAGE_UNAVAILABLE");
      return PACK_OF[code];
    }),
  );
}

/** Before the script is known, the probe reads with a Cyrillic and a Latin pack together. */
export const PROBE_PACKS: readonly OcrPack[] = ["ukr", "eng"];

const CYRILLIC_SHARE = 0.3;

/** The packs for the script of the probe strip: Cyrillic text is Ukrainian here, Latin text is read as English. */
export function packsForScript(words: readonly string[]): OcrPack[] {
  const text = words.join("");
  const cyrillic = text.match(/\p{Script=Cyrillic}/gu)?.length ?? 0;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  return cyrillic > (cyrillic + latin) * CYRILLIC_SHARE ? withEnglish(["ukr"]) : ["eng"];
}
