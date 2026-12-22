// The only file that touches the recognition engine (IMP-13@import FR 1): tesseract compiled to WebAssembly. It runs in
// the module's isolated worker and nowhere else (`imp13-ocr-worker-only.test.ts`). It reaches no network: the engine
// and the models are files of installed packages. The engine's console is dropped, never written anywhere.
import type { TessApi, TessCore } from "tesseract.js-core/tesseract-core-simd-lstm.js";
import {
  checkDimensions,
  OcrError,
  type EngineWord,
  type GrayImage,
  type OcrPack,
  type PictureHeader,
} from "../../domain/index.ts";
import type { Engine } from "../../application/index.ts";
import { loadModel, type ModelPath } from "./models.ts";
import { pgm, readGrayPng } from "./pictures.ts";

/** The library declares no constants: these are tesseract's own values. */
const OEM_LSTM_ONLY = 1;
const PSM_SINGLE_BLOCK = "6";

export interface EngineFiles {
  readonly core?: () => Promise<TessCore>;
  readonly modelPath?: ModelPath;
}

const installedCore = async (): Promise<TessCore> => {
  const { default: load } = await import("tesseract.js-core/tesseract-core-simd-lstm.js");
  return load({ print: () => {}, printErr: () => {} });
};

export interface TesseractEngine extends Engine {
  /** The grey pixels of a picture whose header passed. */
  decode(header: PictureHeader): GrayImage;
}

export async function tesseractEngine(files: EngineFiles = {}): Promise<TesseractEngine> {
  let core: TessCore;
  try {
    core = await (files.core ?? installedCore)();
  } catch {
    throw new OcrError("OCR_UNAVAILABLE");
  }
  const models = new Set<OcrPack>();
  const load = (packs: readonly OcrPack[]) => {
    for (const pack of packs) {
      if (models.has(pack)) continue;
      core.FS.writeFile(`/${pack}.traineddata`, loadModel(pack, files.modelPath));
      models.add(pack);
    }
  };

  const withApi = <T>(packs: readonly OcrPack[], job: (api: TessApi) => T): T => {
    load(packs);
    const api = new core.TessBaseAPI();
    try {
      if (api.Init("/", packs.join("+"), OEM_LSTM_ONLY) !== 0) throw new OcrError("OCR_UNAVAILABLE");
      return job(api);
    } finally {
      api.End();
      core.destroy(api);
    }
  };

  const give = (api: TessApi, bytes: Uint8Array) => {
    core.FS.writeFile("/input", bytes);
    // A file the decoder cannot read (cut, damaged) returns an error object instead of 0.
    if (api.SetImageFile(1, 0) !== 0) throw new OcrError("CORRUPTED");
  };

  return {
    require: load,

    decode(header) {
      return withApi(["eng"], (api) => {
        give(api, header.bytes);
        // The library writes its grey copy under this one name, whatever path it is given.
        api.WriteImage(1, "/image.png");
        const image = readGrayPng(core.FS.readFile("/image.png"));
        core.FS.unlink("/image.png");
        checkDimensions(image.width, image.height);
        return image;
      });
    },

    async read(image, packs) {
      return withApi(packs, (api) => {
        // One block: a statement's line stays one line across its columns.
        api.SetVariable("tessedit_pageseg_mode", PSM_SINGLE_BLOCK);
        give(api, pgm(image));
        api.SetSourceResolution(300);
        api.Recognize(null);
        return wordsOfTsv(api.GetTSVText(0));
      });
    },
  };
}

/** Level 5 of tesseract's TSV is a word: page, block, paragraph, line, word, left, top, width, height, conf, text. */
export function wordsOfTsv(tsv: string): EngineWord[] {
  const words: EngineWord[] = [];
  let line = -1;
  let key = "";
  for (const row of tsv.split("\n")) {
    const cells = row.split("\t");
    if (cells[0] !== "5") continue;
    const text = cells.slice(11).join("\t").trim();
    if (text === "") continue;
    const here = cells.slice(1, 5).join(".");
    if (here !== key) {
      key = here;
      line++;
    }
    words.push({
      text,
      confidence: Math.min(1, Math.max(0, Number(cells[10]) / 100)),
      line,
      box: {
        x: Number(cells[6]),
        y: Number(cells[7]),
        width: Number(cells[8]),
        height: Number(cells[9]),
      },
    });
  }
  return words;
}
