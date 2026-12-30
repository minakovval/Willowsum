/**
 * The owner's letter about the weekly restore drill (CICD-07@cloud FR 3, NFR-16@cloud FR 6; the letter goes through the
 * app's mail adapter, without amounts, names or personal data, CICD-07@cloud FR 6). `infra/server/backup/restore-drill`
 * and `backup-health` pass a closed vocabulary to `alert-send`:
 *   `drill=<minutes>`    a throwaway environment older than 6 hours was found (once per leftover);
 *   `nodrill=<hours|?>`  no successful drill for that many hours (`?`: the age could not be read);
 *   `drillfail=<step>`   the drill failed at one step of a fixed list.
 * Free text cannot reach the letter: every argument is a fixed word and a number.
 */
import { BRAND_NAME } from "@willowsum/domain-kernel";

export const DRILL_STEPS = {
  leftover: "знищення середовища попереднього запуску",
  image: "завантаження образу перевірки з реєстру",
  download: "завантаження копій",
  restore: "відновлення в контейнері",
  verify: "перевірка цілісності й кількості записів",
} as const;
export type DrillStep = keyof typeof DRILL_STEPS;

/** An environment older than this many minutes is an alarm (6 h); no successful drill past this many hours is one (8 days). */
export const DRILL_ENVIRONMENT_LIMIT_MINUTES = 6 * 60;
export const DRILL_SUCCESS_LIMIT_HOURS = 8 * 24;

export interface DrillFindings {
  readonly leftoverMinutes: readonly number[];
  /** Hours without a successful drill; null when the age could not be read; undefined when not reported. */
  readonly noDrillHours?: number | null | undefined;
  readonly failedStep?: DrillStep | undefined;
}

const DRILL_ARG = /^(drill|nodrill|drillfail)=/;
/** Whether every argument is of the drill vocabulary (a mix with the copy ages is refused by the other parser). */
export const isDrillArgs = (args: readonly string[]): boolean =>
  args.length > 0 && args.every((a) => DRILL_ARG.test(a));

const USAGE =
  "usage: backup-alert.ts drill=<minutes> … | nodrill=<hours|?> | drillfail=<leftover|image|download|restore|verify>";

export function parseDrill(args: readonly string[]): DrillFindings {
  if (args.length === 0 || args.length > 10) throw new Error(USAGE);
  const leftoverMinutes: number[] = [];
  let noDrillHours: number | null | undefined;
  let failedStep: DrillStep | undefined;
  for (const arg of args) {
    let m: RegExpExecArray | null;
    if ((m = /^drill=(\d{1,7})$/.exec(arg))) leftoverMinutes.push(Number(m[1]));
    else if ((m = /^nodrill=(\d{1,6}|\?)$/.exec(arg)) && noDrillHours === undefined)
      noDrillHours = m[1] === "?" ? null : Number(m[1]);
    else if ((m = /^drillfail=([a-z]+)$/.exec(arg)) && failedStep === undefined && m[1]! in DRILL_STEPS)
      failedStep = m[1] as DrillStep;
    else throw new Error(USAGE);
  }
  return { leftoverMinutes, noDrillHours, failedStep };
}

export function drillAlertMessage(f: DrillFindings): { subject: string; text: string } {
  const lines: string[] = [];
  for (const minutes of f.leftoverMinutes)
    lines.push(
      `Тимчасове середовище перевірки відновлення лишилося з попереднього запуску і старіше за ліміт: ${minutes} хв (ліміт ${DRILL_ENVIRONMENT_LIMIT_MINUTES} хв); його знищено.`,
    );
  if (f.noDrillHours !== undefined)
    lines.push(
      f.noDrillHours === null
        ? `Успішної щотижневої перевірки відновлення немає: вік не вдалося визначити (ліміт ${DRILL_SUCCESS_LIMIT_HOURS} год).`
        : `Успішної щотижневої перевірки відновлення немає ${f.noDrillHours} год (ліміт ${DRILL_SUCCESS_LIMIT_HOURS} год).`,
    );
  if (f.failedStep) lines.push(`Перевірка відновлення не вдалася на кроці: ${DRILL_STEPS[f.failedStep]}.`);
  return {
    subject: `${BRAND_NAME}: перевірка відновлення з копії`,
    text: [
      "Щотижнева перевірка відновлення останньої копії на сервері повідомляє:",
      ...lines,
      "Що робити: cat /var/lib/willowsum-restore-drill/last-result та journalctl -u willowsum-backup-health на сервері, далі README копій («Weekly restore drill»).",
    ].join("\n"),
  };
}
