import { BRAND_NAME } from "@willowsum/domain-kernel";
import type { MailSender } from "../../src/platform/adapters/mail/index.ts";

/**
 * The owner's letter when a copy is stale (NFR-16@cloud FR 5; CICD-07@cloud FR 6: the alert is a letter sent by the
 * app through its mail adapter, without amounts, account names or personal data). `infra/server/backup/backup-health`
 * runs `scripts/backup-alert.ts wal=22 files=?` in the release image; the arguments are a closed vocabulary — a kind of
 * copy and its age in minutes (`?` when the age could not be read) — so nothing else can reach the text.
 */
export const BACKUP_KINDS = {
  wal: "Останній заархівований сегмент WAL на сервері",
  upload: "Остання відправка копій у відро",
  base: "Остання базова копія бази даних",
  files: "Остання копія файлів документів і експортів",
} as const;
export type BackupKind = keyof typeof BACKUP_KINDS;

/** The limits, in minutes, past which a copy is stale: 15 for the five-minute jobs, 26 hours for the daily copy. */
export const BACKUP_LIMIT_MINUTES: Record<BackupKind, number> = {
  wal: 15,
  upload: 15,
  base: 26 * 60,
  files: 15,
};

export interface StaleCopy {
  readonly kind: BackupKind;
  /** Age in minutes; undefined when it could not be read. */
  readonly ageMinutes: number | undefined;
}

/** `kind=minutes` or `kind=?`, each kind at most once; anything else is refused (exit code 2 in the CLI). */
export function parseStale(args: readonly string[]): StaleCopy[] {
  if (args.length === 0) throw new Error("no stale copy named");
  const seen = new Set<string>();
  return args.map((arg) => {
    const match = /^(wal|upload|base|files)=(\d{1,7}|\?)$/.exec(arg);
    if (!match || seen.has(match[1]!))
      throw new Error("usage: backup-alert.ts <wal|upload|base|files>=<minutes|?> …");
    seen.add(match[1]!);
    return { kind: match[1] as BackupKind, ageMinutes: match[2] === "?" ? undefined : Number(match[2]) };
  });
}

/** Fixed words, kinds and minutes only. */
export function backupAlertMessage(stale: readonly StaleCopy[]): { subject: string; text: string } {
  const lines = stale.map(({ kind, ageMinutes }) =>
    ageMinutes === undefined
      ? `${BACKUP_KINDS[kind]}: вік не вдалося визначити (ліміт ${BACKUP_LIMIT_MINUTES[kind]} хв).`
      : `${BACKUP_KINDS[kind]}: ${ageMinutes} хв (ліміт ${BACKUP_LIMIT_MINUTES[kind]} хв).`,
  );
  return {
    subject: `${BRAND_NAME}: резервна копія застаріла`,
    text: [
      "Перевірка стану копій на сервері (кожні 10 хв) знайшла копії старші за ліміт:",
      ...lines,
      "Що робити: journalctl -u willowsum-backup-health та cat /var/lib/willowsum/backup/upload/last-success на сервері.",
      "Наступний лист про те саме прийде через добу, якщо копія лишиться старою, або раніше, якщо зміниться перелік.",
    ].join("\n"),
  };
}

/** Sends a letter to `WS_ALERT_EMAIL`; throws without it (the caller's exit code tells the server script). */
export async function sendAlert(
  letter: { subject: string; text: string },
  mail: MailSender,
  recipient: string | undefined,
): Promise<void> {
  if (!recipient) throw new Error("WS_ALERT_EMAIL is not set");
  await mail.send({ to: recipient, ...letter });
}

export const sendBackupAlert = (
  stale: readonly StaleCopy[],
  mail: MailSender,
  recipient: string | undefined,
) => sendAlert(backupAlertMessage(stale), mail, recipient);
