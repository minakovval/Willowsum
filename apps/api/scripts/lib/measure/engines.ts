/**
 * The engines the gate measures, on the same files (ENG-12@engine FR 14). `next` is the new engine, not switched on
 * in the product. `switchedOn` puts the absolute limits of FR 10 on it; before that they are printed, not red.
 */
import { nextEngine } from "./engine-next.ts";
import { inProcessEngine } from "./engine-today.ts";
import type { Engine } from "./reading.ts";

export interface Registry {
  readonly today: Engine;
  readonly next: Engine | null;
  readonly switchedOn: boolean;
}

export const REGISTRY: Registry = { today: inProcessEngine(), next: nextEngine(), switchedOn: false };
