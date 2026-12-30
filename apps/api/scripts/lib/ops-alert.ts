import { BRAND_NAME } from "@willowsum/domain-kernel";
import type { MailSender } from "../../src/platform/adapters/mail/index.ts";

/**
 * The owner's letter about a failed delivery step (CICD-09@cloud FR 1: critical alerts also by email; CICD-07@cloud
 * FR 6: a letter sent by the app through its mail adapter, without amounts, account names or personal data).
 * `infra/server/alert-hook` (the hook of deploy and watch) runs `scripts/ops-alert.ts event=<kind> tag=<7 hex>` in the
 * release image. Both arguments are a closed vocabulary — an event kind and a release tag — so no free text reaches
 * the letter.
 */
export const OPS_EVENTS = {
  "migration-failed":
    "Міграції бази даних не пройшли; код не змінено, працює попередній випуск, схема не відкочується.",
  "deploy-failed": "Розгортання не вдалося до перемикання; працює попередній випуск.",
  "rolled-back":
    "Випуск автоматично відкочено до попереднього (збій ролей воркера чи планувальника, смоук-тест або помилки 5xx).",
  "rollback-failed": "Автоматичний відкат не вдався або йому немає куди: відкотіть вручну.",
  "give-up": "Випуск не пройшов, повернутися нікуди: проксі відповідає 503, нічого не обслуговується.",
  "give-up-open": "Випуск не пройшов і проксі не вдалося закрити: збійний випуск може ще обслуговувати.",
  "watch-blind":
    "Спостереження за помилками 5xx не бачить лічильників: автоматичного відкату за помилками немає.",
} as const;
export type OpsEvent = keyof typeof OPS_EVENTS;

export interface OpsAlert {
  readonly event: OpsEvent;
  readonly tag: string;
}

/** `event=<kind> tag=<7 hex>`, each once and nothing else; anything else is refused (exit code 2 in the CLI). */
export function parseOpsAlert(args: readonly string[]): OpsAlert {
  const usage = "usage: ops-alert.ts event=<kind> tag=<7 hex characters>";
  if (args.length !== 2) throw new Error(usage);
  const event = /^event=([a-z-]{1,20})$/.exec(args[0]!)?.[1];
  const tag = /^tag=([0-9a-f]{7})$/.exec(args[1]!)?.[1];
  if (!event || !tag || !Object.hasOwn(OPS_EVENTS, event)) throw new Error(usage);
  return { event: event as OpsEvent, tag };
}

/** Fixed words, the kind and the release tag only. */
export function opsAlertMessage({ event, tag }: OpsAlert): { subject: string; text: string } {
  return {
    subject: `${BRAND_NAME}: збій доставки (${event})`,
    text: [
      `Випуск ${tag}: ${OPS_EVENTS[event]}`,
      "Що робити: journalctl -u willowsum-watch* та tail /opt/willowsum/app/releases.log на сервері; ранбук — docs/ops/incidents.md.",
    ].join("\n"),
  };
}

/** Sends the letter to `WS_ALERT_EMAIL`; throws without it (the caller's exit code tells the server script). */
export async function sendOpsAlert(
  alert: OpsAlert,
  mail: MailSender,
  recipient: string | undefined,
): Promise<void> {
  if (!recipient) throw new Error("WS_ALERT_EMAIL is not set");
  await mail.send({ to: recipient, ...opsAlertMessage(alert) });
}
