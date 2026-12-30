import { useId, useState } from "react";
import { formatDate, useI18n } from "@willowsum/i18n";
import { Banner, Button, ConfirmDialog, Select } from "@willowsum/ui";
import type { AccountItem } from "./api.ts";
import type { Move, Notice } from "./useWalletMoves.ts";

interface Props {
  readonly accounts: readonly AccountItem[];
  readonly busy: boolean;
  /** `accounts.create`: the split makes an account; without it the action is off, with the reason. */
  readonly canSplit: boolean;
  readonly notice: Notice | null;
  readonly moves: readonly Move[];
  readonly onSplit: (accountId: string, code: string) => void;
  readonly onJoin: (targetId: string, otherId: string, names: { name: string; target: string }) => void;
  readonly onUndo: (move: Move) => void;
}

const codes = (a: AccountItem): string[] => a.currencies.map((c) => c.currency);

/**
 * IMP-02@main-flows FR 2, AC2 (step «Рахунки»): what can be done with the accounts that exist already — «Винести в
 * окремий рахунок» for a currency of a multi-currency account (not its main one, the first), «Приєднати рахунок як
 * гаманець» for a one-currency account, «Скасувати» for a split within 7 days. Only current accounts have wallets
 * (domain `wallet-moves`); the server has the last word, and its refusals are shown as lines, never as codes.
 */
export function WalletMoves({ accounts, busy, canSplit, notice, moves, onSplit, onJoin, onUndo }: Props) {
  const { t, locale } = useI18n();
  const current = accounts.filter((a) => a.kind === "current");
  const multi = current.filter((a) => a.currencies.length > 1);
  const single = current.filter((a) => a.currencies.length === 1);
  /** A target of a join: another current account that has not the currency (the server checks the owners and the room). */
  const targetsOf = (a: AccountItem) =>
    current.filter((x) => x.id !== a.id && !codes(x).includes(codes(a)[0]!));
  const joinable = single.filter((a) => targetsOf(a).length > 0);
  const [picked, setPicked] = useState<ReadonlyMap<string, string>>(new Map());
  const [asking, setAsking] = useState<{ other: AccountItem; target: AccountItem } | null>(null);

  const line = (n: Notice): { tone: "success" | "error"; text: string } => {
    if (n.kind === "split")
      return {
        tone: "success",
        text: t("importAccounts.wallets.split.done", {
          name: n.move.name,
          until: formatDate(locale, n.move.until.slice(0, 10)),
        }),
      };
    if (n.kind === "undone")
      return { tone: "success", text: t("importAccounts.wallets.undo.done", { currency: n.move.currency }) };
    if (n.kind === "joined")
      return {
        tone: "success",
        text: t("importAccounts.wallets.join.done", { name: n.name, target: n.target }),
      };
    return { tone: "error", text: t(n.key) };
  };
  const shown = notice ? line(notice) : null;
  const whyId = useId();

  if (multi.length === 0 && joinable.length === 0 && moves.length === 0 && !notice) return null;
  return (
    <section className="imp-wallets" aria-labelledby="imp-wallets-title">
      <h3 id="imp-wallets-title" className="imp-subtitle">
        {t("importAccounts.wallets.title")}
      </h3>
      <p className="imp-note">{t("importAccounts.wallets.intro")}</p>
      {shown ? <Banner tone={shown.tone} inline title={shown.text} /> : null}
      {/* CMP-01 «Вимкнено»: the buttons of the rows share one reason, said once for the list. */}
      {!canSplit && multi.length > 0 ? (
        <p id={whyId} className="ws-disabled-reason">
          {t("importAccounts.wallets.split.noPermission")}
        </p>
      ) : null}
      <ul className="imp-wallets-list">
        {multi.map((a) => (
          <li key={a.id} className="imp-wallets-row">
            <span>
              <strong>{a.name}</strong>
              <span className="imp-note"> · {codes(a).join(", ")}</span>
            </span>
            <span className="imp-wallets-actions">
              {codes(a)
                .slice(1)
                .map((code) => (
                  <Button
                    key={code}
                    label={`${t("importAccounts.wallets.split.action")} ${code}`}
                    ariaLabel={t("importAccounts.wallets.split.aria", { name: a.name, currency: code })}
                    variant="secondary"
                    size="sm"
                    disabled={busy || !canSplit}
                    describedBy={canSplit ? undefined : whyId}
                    onClick={() => onSplit(a.id, code)}
                  />
                ))}
            </span>
          </li>
        ))}
        {joinable.map((a) => {
          const targets = targetsOf(a);
          const target = targets.find((x) => x.id === picked.get(a.id));
          return (
            <li key={a.id} className="imp-wallets-row">
              <span>
                <strong>{a.name}</strong>
                <span className="imp-note"> · {codes(a).join(", ")}</span>
              </span>
              <span className="imp-wallets-actions">
                <Select
                  size="cell"
                  labelHidden
                  label={t("importAccounts.wallets.join.target", { name: a.name })}
                  value={target?.id ?? ""}
                  placeholder={t("importAccounts.wallets.join.placeholder")}
                  options={targets.map((x) => ({ value: x.id, label: `${x.name} · ${codes(x).join(", ")}` }))}
                  onChange={(v) => setPicked(new Map(picked).set(a.id, v))}
                />
                <Button
                  label={t("importAccounts.wallets.join.action")}
                  ariaLabel={t("importAccounts.wallets.join.aria", { name: a.name })}
                  variant="secondary"
                  size="sm"
                  disabled={busy || !target}
                  onClick={() => target && setAsking({ other: a, target })}
                />
              </span>
            </li>
          );
        })}
      </ul>
      {moves.map((m) => (
        <p key={m.moveId} className="imp-note" role="status">
          {t("importAccounts.wallets.undo.text", {
            name: m.name,
            until: formatDate(locale, m.until.slice(0, 10)),
          })}{" "}
          <Button
            label={t("importAccounts.wallets.undo.action")}
            ariaLabel={t("importAccounts.wallets.undo.aria", { name: m.name })}
            variant="quiet"
            size="sm"
            disabled={busy}
            onClick={() => onUndo(m)}
          />
        </p>
      ))}
      <ConfirmDialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={t("importAccounts.wallets.join.title")}
        text={
          asking
            ? t("importAccounts.wallets.join.text", { name: asking.other.name, target: asking.target.name })
            : ""
        }
        icon="info"
        tone="warning"
        closeLabel={t("importAccounts.wallets.join.close")}
        cancelLabel={t("importAccounts.wallets.join.cancel")}
        confirmLabel={t("importAccounts.wallets.join.action")}
        onConfirm={() => {
          if (asking)
            onJoin(asking.target.id, asking.other.id, {
              name: asking.other.name,
              target: asking.target.name,
            });
          setAsking(null);
        }}
      />
    </section>
  );
}
