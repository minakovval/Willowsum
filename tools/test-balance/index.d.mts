export declare const E2E_ACCEPTANCE: RegExp;
export declare const E2E_LOAD: RegExp;
export declare function splitFiles(
  files: readonly string[],
  seconds: Readonly<Record<string, number>>,
  parts: number,
  load?: readonly number[],
): string[][];
export declare function listFiles(dir: string, suffix: string): string[];
export declare function e2ePart(value: string | undefined): { index: number; count: number } | null;
export declare function e2ePartSpecs(
  specs: readonly string[],
  seconds: Readonly<Record<string, number>>,
  part: { index: number; count: number },
): { specs: string[]; serial: boolean };
