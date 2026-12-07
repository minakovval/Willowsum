/**
 * The e-mail confirmation link a persona received, from the runner's endpoint (CICD-04, #1144; lead decision
 * 2026-12-04, docs/decisions/log/2026-12-04-cicd04-evaluator-confirm-links.md). `pnpm evaluator` sets
 * WS_EVALUATOR_CONFIRM_URL (loopback, ephemeral port) and WS_EVALUATOR_CONFIRM_TOKEN (per run) for every scenario.
 * Scenarios never see a database, the mail sink or SQL. Personas must use @example.com addresses: letters to any
 * other address never reach the runner.
 */
const POLL_EVERY_MS = 250;
const POLL_FOR_MS = 10_000;

export async function confirmationLinkFor(email: string): Promise<string> {
  const endpoint = process.env["WS_EVALUATOR_CONFIRM_URL"];
  const token = process.env["WS_EVALUATOR_CONFIRM_TOKEN"];
  if (!endpoint || !token) {
    throw new Error(
      "BLOCKED: no confirmation-link endpoint (WS_EVALUATOR_CONFIRM_URL and WS_EVALUATOR_CONFIRM_TOKEN are set " +
        "only by pnpm evaluator).",
    );
  }
  const url = new URL("/confirmation-link", endpoint);
  url.searchParams.set("email", email);
  const deadline = Date.now() + POLL_FOR_MS;
  for (;;) {
    const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    const body = (await response.json().catch(() => ({}))) as { link?: unknown; error?: unknown };
    if (response.status === 200 && typeof body.link === "string") return body.link;
    // The app mails in the background: «no-link» means the letter has not arrived yet.
    if (response.status === 404 && body.error === "no-link" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
      continue;
    }
    if (response.status === 404 && body.error === "no-link")
      throw new Error(`no confirmation letter to ${email} within ${POLL_FOR_MS / 1000} s`);
    throw new Error(`the confirmation-link endpoint answered ${response.status} ${String(body.error ?? "")}`);
  }
}
