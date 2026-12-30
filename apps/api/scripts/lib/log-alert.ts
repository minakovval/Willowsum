import { BRAND_NAME } from "@willowsum/domain-kernel";
import type { MailSender } from "../../src/platform/adapters/mail/index.ts";
import { DETECTOR_NAMES, type DetectorName } from "../../src/platform/telemetry/redaction.ts";
import { sendAlert } from "./backup-alert.ts";
import type { Finding } from "./log-scan.ts";

/**
 * The owner's letter about a finding of the weekly log scan (CICD-07@cloud FR 7; ARC-09@cloud FR 4: a letter through the
 * app's mail adapter). `infra/server/logs/log-scan` passes the findings to `alert-send` as `logpii=<field>:<detector>`;
 * the field is a path of plain names and the detector one of a closed list, so a value cannot reach the text.
 */
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_.\-[\]]{0,127}$/;

export function parseLogFindings(args: readonly string[]): Finding[] {
  if (args.length === 0 || args.length > 20)
    throw new Error("usage: backup-alert.ts logpii=<field>:<detector> … (1 to 20)");
  const seen = new Set<string>();
  return args.map((arg) => {
    const match = /^logpii=([^:]+):([a-z-]+)$/.exec(arg);
    const field = match?.[1] ?? "";
    const detector = match?.[2] ?? "";
    if (
      !match ||
      !FIELD_RE.test(field) ||
      !(DETECTOR_NAMES as readonly string[]).includes(detector) ||
      seen.has(arg)
    )
      throw new Error("usage: backup-alert.ts logpii=<field>:<detector> … (1 to 20)");
    seen.add(arg);
    return { field, detector: detector as DetectorName };
  });
}

export function logAlertMessage(findings: readonly Finding[]): { subject: string; text: string } {
  return {
    subject: `${BRAND_NAME}: у логах сервера знайдено персональні дані`,
    text: [
      "Щотижнева перевірка логів сервера знайшла рядки, де значення спрацьовує детектор фільтра експортера (значення тут не наводиться):",
      ...findings.map((f) => `- поле ${f.field} — детектор ${f.detector}`),
      "Що робити: знайти джерело поля в коді, прибрати значення з логу; журнал перевірки: journalctl -u willowsum-log-scan на сервері.",
    ].join("\n"),
  };
}

export const sendLogAlert = (findings: readonly Finding[], mail: MailSender, recipient: string | undefined) =>
  sendAlert(logAlertMessage(findings), mail, recipient);
