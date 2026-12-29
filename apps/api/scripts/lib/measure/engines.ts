/**
 * The engines the gate measures, on the same files (ENG-12@engine FR 14). `next` is the new engine, switched on per
 * space from 2026-12-29 (by hand, docs/ops/engine-switch.md). `switchedOn` asks it for no silent error (FR 10);
 * `oldRetired`, that today's engine is no longer kept as the fallback, also for no silent error in the control group
 * and for both rates (FR 14). Until then what it misses is printed, not red.
 */
import { nextEngine } from "./engine-next.ts";
import { inProcessEngine } from "./engine-today.ts";
import type { Engine } from "./reading.ts";

export interface Registry {
  readonly today: Engine;
  readonly next: Engine | null;
  readonly switchedOn: boolean;
  readonly oldRetired: boolean;
}

export const REGISTRY: Registry = {
  today: inProcessEngine(),
  next: nextEngine(),
  switchedOn: true,
  oldRetired: false,
};
