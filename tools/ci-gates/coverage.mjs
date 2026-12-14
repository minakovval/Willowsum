// CICD-02@PoC FR 5 and NFR-11@PoC FR 3: the coverage gate of the unit tests. Each package's vitest config takes its
// coverage settings from here; vitest fails the run when a layer is below its threshold. The threshold of a layer is
// max(required, baseline): the requirement, and «coverage never decreases» against the last value on main
// (coverage-baseline.json). Coverage runs in CI (GitHub sets CI=true; the API's unit tests run in the job `api`, part `checks`, the others in the job `web`) or with
// WS_COVERAGE=1, so a local run of a few test files is not judged as the whole suite.
import fs from 'node:fs';

const BASELINE = new URL('./coverage-baseline.json', import.meta.url);

export function readBaseline(file = BASELINE) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * The line threshold of one layer: the requirement, raised to the baseline (no decrease). A layer that does not meet
 * its requirement on main yet carries `"shortfall": true` in the baseline file (listed in the PR that added it, and
 * annotated in every CI run): it is held at its baseline, never lower, until it reaches the requirement; then the
 * flag must go.
 */
export function thresholdOf(layer) {
  for (const key of ['required', 'baseline']) {
    if (typeof layer[key] !== 'number' || !(layer[key] >= 0 && layer[key] <= 100)) throw new Error(`coverage gate: «${key}» must be a percent`);
  }
  if (layer.shortfall === true) {
    if (layer.baseline >= layer.required) throw new Error('coverage gate: the layer meets its requirement; remove «shortfall»');
    return layer.baseline;
  }
  return Math.max(layer.required, layer.baseline);
}

/** Layers held below their requirement (`shortfall`): the gap the gate cannot close by itself. */
export function shortfalls(baseline = readBaseline()) {
  const out = [];
  for (const [pkg, layers] of Object.entries(baseline)) {
    if (pkg.startsWith('$')) continue;
    for (const [name, layer] of Object.entries(layers)) {
      if (layer.shortfall === true) out.push({ pkg, layer: name, required: layer.required, measured: layer.baseline });
    }
  }
  return out;
}

/** Vitest `test.coverage` for a package: v8, its layers as glob thresholds on lines, a json summary for the job log. */
export function coverageConfig(pkg, { env = process.env, baseline = readBaseline() } = {}) {
  const layers = baseline[pkg];
  if (!layers || typeof layers !== 'object') throw new Error(`coverage gate: no layers for package «${pkg}» in coverage-baseline.json`);
  const thresholds = {};
  const include = [];
  for (const layer of Object.values(layers)) {
    if (thresholds[layer.glob]) throw new Error(`coverage gate: glob ${layer.glob} is listed twice`);
    thresholds[layer.glob] = { lines: thresholdOf(layer) };
    include.push(layer.glob);
  }
  const enabled = Boolean(env.CI) || env.WS_COVERAGE === '1';
  if (enabled) {
    for (const s of shortfalls(baseline).filter((x) => x.pkg === pkg)) {
      // Visible in the job log and as an annotation: the layer is held at its baseline until it reaches the requirement.
      console.log(`::warning::Coverage of ${pkg} ${s.layer} is ${s.measured} % of lines, required ${s.required} % (CICD-02 FR 5, NFR-11 FR 3); held at no decrease until it is met`);
    }
  }
  return {
    enabled,
    provider: 'v8',
    include,
    exclude: ['**/*.test.ts', '**/*.test.tsx', '**/node_modules/**'],
    reporter: ['text-summary', 'json-summary'],
    thresholds,
  };
}
