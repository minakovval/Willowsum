// The language models: from the installed packages only, pinned by version (lockfile) and checksum; never downloaded.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { OcrError, type OcrPack } from "../../domain/index.ts";

/** SHA-256 of `4.0.0_best_int/<pack>.traineddata.gz` of `@tesseract.js-data/<pack>` 1.0.0. */
export const MODEL_SHA256: Readonly<Record<OcrPack, string>> = {
  eng: "45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91",
  ukr: "ea2789a0ad99ff84bfd252a7410a1e8661a7bc5acaa41573d23b54b71446aa4c",
  deu: "306c4280d0cbed46fbff727486bd43b92730181bae80f56941a091f363bdf28b",
  spa: "40be52f97b5d4eb7460073dc1f94cd546b27150333c0bf854ed7e7132db6bceb",
  pol: "a20fdec4ff99d8f8e84c708da3e42a4e935c26863055a0ed88aef5c66a59b91b",
  fra: "d611139672b3752c7097e671e4a1d9209dfd37f2aeb081ef6487fba3351e9255",
  cat: "1003ea7490d8c88b9308ed5dead936910a662fc9a4222cd536b92a17178e41eb",
};

const require = createRequire(import.meta.url);

function installedModel(pack: OcrPack): string {
  const root = dirname(require.resolve(`@tesseract.js-data/${pack}/package.json`));
  return join(root, "4.0.0_best_int", `${pack}.traineddata.gz`);
}

export type ModelPath = (pack: OcrPack) => string;

/**
 * The unpacked model. A missing language is «Мова недоступна»; English missing, or a file that is not the pinned one,
 * means the server's recognition tools are not there.
 */
export function loadModel(pack: OcrPack, path: ModelPath = installedModel): Uint8Array {
  let packed: Buffer;
  try {
    packed = readFileSync(path(pack));
  } catch {
    throw new OcrError(pack === "eng" ? "OCR_UNAVAILABLE" : "LANGUAGE_UNAVAILABLE");
  }
  if (createHash("sha256").update(packed).digest("hex") !== MODEL_SHA256[pack])
    throw new OcrError("OCR_UNAVAILABLE");
  return gunzipSync(packed);
}
