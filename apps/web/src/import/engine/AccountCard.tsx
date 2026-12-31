import { useEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@willowsum/i18n";
import { Button, ChoiceCard, ChoiceGroup } from "@willowsum/ui";
import { FileRow } from "./FileRow.tsx";
import type { Reading } from "./readingApi.ts";
import { Required } from "./Required.tsx";
import "./card.css";

export interface CardVariant {
  readonly key: string;
  readonly label: ReactNode;
  readonly note: string | null;
  readonly onPick: () => void;
}

/** ENG-08@engine FR 4, AC 12 (approved screen «Рахунки»): one account of the file and the choice of the app's one. */
export function AccountCard(props: {
  batchId: string;
  fileId: string;
  name: string;
  details: string;
  row: number | null;
  /** The reading of the file: its column names stand over the row. */
  reading: Reading | null;
  currency: ReactNode;
  /** The chosen account in words; null — nothing (complete) is chosen. */
  answer: ReactNode | null;
  /** The account shown is the server's offer the person has not chosen. */
  suggested: boolean;
  variants: readonly CardVariant[];
  /** The words of the button that shows the selects; null — there is nothing else to choose. */
  other: string | null;
  /** IMP-08@main-flows FR 22: a card with nothing to ask is one line; null — the whole card. */
  line: { readonly text: string; readonly onOpen: () => void } | null;
  /** «Інші варіанти»: the selects of the step are shown in `decision`. */
  manual: boolean;
  onManual: (open: boolean) => void;
  /** The balance for today of an account that will be made: before the button to every other choice. */
  balance: ReactNode;
  /** What else goes with a choice: the selects, the currencies to add, a refusal. */
  decision: ReactNode;
  children?: ReactNode;
}) {
  const { batchId, fileId, name, row, answer } = props;
  const { t } = useI18n();
  const [changing, setChanging] = useState(false);
  const change = useRef<HTMLDivElement>(null);
  const picked = useRef(false);
  // The tapped variant is gone once answered: the focus goes to «Змінити».
  useEffect(() => {
    if (!picked.current || answer === null) return;
    picked.current = false;
    change.current?.querySelector("button")?.focus();
  });
  const open = answer === null || changing;
  if (props.line)
    return (
      <section className="ws-card imp-q" aria-label={name}>
        <h3>
          <bdi>{name}</bdi>
        </h3>
        <p className="imp-note">{props.details}</p>
        <div className="imp-card-line">
          <span>{props.line.text}</span>
          <Button
            variant="quiet"
            label={t("importCard.change")}
            ariaLabel={t("importAccounts.engine.change", { name })}
            onClick={props.line.onOpen}
          />
        </div>
      </section>
    );
  return (
    <section className="ws-card imp-q" aria-label={name}>
      <h3>
        <bdi>{name}</bdi>
      </h3>
      <p className="imp-note">{props.details}</p>
      {row !== null ? <FileRow batchId={batchId} fileId={fileId} row={row} reading={props.reading} /> : null}
      {answer !== null ? (
        <div className="imp-card-filled imp-card-line" ref={change}>
          <span>
            {t(props.suggested ? "importAccounts.engine.suggestion" : "importAccounts.engine.answer")}{" "}
            <strong>{answer}</strong>
          </span>
          <Button
            variant="quiet"
            label={t("importCard.change")}
            ariaLabel={t("importAccounts.engine.change", { name })}
            onClick={() => setChanging(!changing)}
          />
        </div>
      ) : null}
      {props.currency}
      {open && props.variants.length > 0 ? (
        <p>
          <strong>{t("importAccounts.engine.which")}</strong>
          <Required />
        </p>
      ) : null}
      {open && props.variants.length > 0 ? (
        <ChoiceGroup mode="action" label={t("importAccounts.engine.choose", { name })}>
          <div className="imp-card-variants">
            {props.variants.map((v) => (
              <ChoiceCard
                key={v.key}
                onChoose={() => {
                  picked.current = true;
                  setChanging(false);
                  props.onManual(false);
                  v.onPick();
                }}
              >
                <span className="imp-card-option">
                  <strong>{v.label}</strong>
                  {v.note ? <span className="imp-note">{v.note}</span> : null}
                </span>
              </ChoiceCard>
            ))}
          </div>
        </ChoiceGroup>
      ) : null}
      {props.balance}
      {open && props.other !== null ? (
        <div>
          <Button
            label={props.other}
            ariaLabel={`${props.other}: ${name}`}
            onClick={() => props.onManual(!props.manual)}
          />
        </div>
      ) : null}
      {props.decision}
      {props.children}
    </section>
  );
}
