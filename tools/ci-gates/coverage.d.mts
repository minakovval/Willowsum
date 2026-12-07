export interface CoverageLayer {
  readonly glob: string;
  readonly required: number;
  readonly baseline: number;
  readonly shortfall?: boolean;
}
export type CoverageBaseline = Record<string, Record<string, CoverageLayer>>;
export function readBaseline(file?: URL | string): CoverageBaseline;
export function thresholdOf(layer: CoverageLayer): number;
export function shortfalls(
  baseline?: CoverageBaseline,
): { pkg: string; layer: string; required: number; measured: number }[];
export function coverageConfig(
  pkg: string,
  options?: { env?: Record<string, string | undefined>; baseline?: CoverageBaseline },
): {
  enabled: boolean;
  provider: "v8";
  include: string[];
  exclude: string[];
  reporter: ("text-summary" | "json-summary")[];
  thresholds: Record<string, { lines: number }>;
};
