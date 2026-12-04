import fs from "node:fs/promises";
import path from "node:path";
import { checkMailMessage, type MailMessage, type MailSender } from "./port.ts";

/** How many messages the synthetic outbox keeps (oldest dropped first). */
export const SYNTHETIC_OUTBOX_MAX = 1_000;

/**
 * The only recipients whose letters go to the evaluator's sink: the synthetic personas of `pnpm evaluator`
 * (lead decision 2026-12-04, #1140). Every other letter stays in memory only.
 */
export const SINK_RECIPIENT = /@example\.com$/i;

export interface SyntheticMailOptions {
  /**
   * The evaluator's mail sink (`WS_EVALUATOR_MAIL_SINK`, an absolute path in the run's directory of `pnpm
   * evaluator`): each letter to an `@example.com` persona is appended as one JSON line `{to, subject, text}`; the
   * file's mode is 0600. Unset: nothing is written anywhere (the default).
   */
  readonly sinkFile?: string;
}

/**
 * Test implementation (ARC-05 FR 2): no network; messages stay in this process's memory, where tests (and a
 * developer's debugger) read them. Nothing is written to logs: an address and a confirmation link are
 * personal data even in a synthetic run (ARC-09). Only with `sinkFile` are synthetic personas' letters also
 * written to that one file, which `pnpm evaluator` reads (tools/evaluator/lib/confirm-links.mjs).
 */
export interface SyntheticMailSender extends MailSender {
  /** Messages sent so far, oldest first. */
  readonly sent: readonly MailMessage[];
  clear(): void;
}

export function syntheticMailSender(options: SyntheticMailOptions = {}): SyntheticMailSender {
  const { sinkFile } = options;
  if (sinkFile !== undefined && !path.isAbsolute(sinkFile))
    throw new Error("The evaluator's mail sink is an absolute path");
  const sent: MailMessage[] = [];
  return {
    sent,
    clear: () => {
      sent.length = 0;
    },
    async send(message) {
      checkMailMessage(message);
      sent.push(Object.freeze({ ...message }));
      if (sent.length > SYNTHETIC_OUTBOX_MAX) sent.shift();
      if (sinkFile !== undefined && SINK_RECIPIENT.test(message.to)) await appendToSink(sinkFile, message);
    },
  };
}

async function appendToSink(file: string, message: MailMessage): Promise<void> {
  const line = `${JSON.stringify({ to: message.to, subject: message.subject, text: message.text })}\n`;
  const handle = await fs.open(file, "a", 0o600);
  try {
    // Also when the file already existed with a wider mode: only this user reads the letters.
    await handle.chmod(0o600);
    await handle.appendFile(line, "utf8");
  } finally {
    await handle.close();
  }
}
