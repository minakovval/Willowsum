// The parts of tesseract.js-core this module calls; the package ships no types.
declare module "tesseract.js-core/tesseract-core-simd-lstm.js" {
  export interface TessApi {
    Init(path: string, languages: string, oem: number): number;
    SetVariable(name: string, value: string): boolean;
    SetImageFile(orientation: number, angle: number): number;
    SetSourceResolution(ppi: number): void;
    Recognize(monitor: null): number;
    GetTSVText(page: number): string;
    WriteImage(kind: number, path: string): void;
    End(): void;
  }
  export interface TessCore {
    readonly FS: {
      writeFile(path: string, data: Uint8Array): void;
      readFile(path: string): Uint8Array;
      unlink(path: string): void;
    };
    readonly TessBaseAPI: new () => TessApi;
    destroy(object: TessApi): void;
  }
  const load: (options: { print(line: string): void; printErr(line: string): void }) => Promise<TessCore>;
  export default load;
}
