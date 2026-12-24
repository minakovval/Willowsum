import { useEffect, useRef, useState, type FormEvent } from "react";
import { useT, type MessageKey } from "@willowsum/i18n";
import { Button, Dialog, IconButton, Skeleton } from "@willowsum/ui";
import { outcome, useAuthApi } from "../auth/api.ts";
import { TextField } from "../auth/fields.tsx";
import type { Failure } from "../auth/failure.ts";
import { ValueRow } from "../settings/ValueRow.tsx";
import { AppLayout } from "../pages/AppLayout.tsx";
import { EmptyState } from "../pages/SectionPage.tsx";
import { SETTINGS_PATH } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { publishSpace, useSpace, type Space } from "./api.ts";
import "../settings/settings.css";
import "./space.css";

/**
 * S-200 «Налаштування → Простір» (canvas PocSettingsSpace): the space's name with renaming by its Owner
 * (ACC-08@PoC FR 5, AC5) and the reporting currency, read only — EUR, set when the space is created, with no choice
 * (ACC-06@PoC FR 1, FR 2). Transfer of ownership, deletion and the inactivity time-out are later releases.
 */
export function SpaceSettingsPage() {
  const t = useT();
  const title = t("space.title");
  useDocumentTitle(title);
  const { state, retry } = useSpace();

  return (
    <AppLayout sectionId="more" pageId="settings">
      <div className="space-page">
        <nav className="ws-breadcrumbs" aria-label={t("shell.breadcrumbs")}>
          <ol>
            <li>
              <a href={hrefFor(SETTINGS_PATH)}>{t("shell.settings")}</a>
            </li>
            <li aria-current="page">{title}</li>
          </ol>
        </nav>
        <div className="space-head">
          <h1>{title}</h1>
          {state.kind !== "off" ? <p className="ws-muted">{t("space.subtitle")}</p> : null}
        </div>
        {state.kind === "loading" ? (
          <section className="ws-card space-card">
            <Skeleton variant="text" lines={4} />
          </section>
        ) : state.kind === "off" ? (
          <EmptyState icon="settings" />
        ) : state.kind === "error" ? (
          <LoadError supportId={state.supportId} retry={retry} />
        ) : (
          <>
            <SpaceCard space={state.space} />
          </>
        )}
      </div>
    </AppLayout>
  );
}

const NAME_MAX = 60;
/** Nothing but spaces and format characters (zero-width space, joiners) counts as empty, as on the server. */
const BLANK = /^[\s\p{Cf}]*$/u;

/** The name as the server counts it: NFC, trimmed, in code points (an emoji is one character). */
const visibleName = (value: string): string => value.normalize("NFC").trim();
const lengthOf = (value: string): number => [...visibleName(value)].length;

/** AC5: an empty name or one over 60 characters is not saved. The server checks the one-line rule too. */
function checkName(value: string): MessageKey | null {
  const name = visibleName(value);
  if (BLANK.test(name)) return "space.name.error.empty";
  if ([...name].length > NAME_MAX) return "space.name.error.long";
  return null;
}

/**
 * Е-4, Е-5 (board ScreenSettings): one card with two rows in one grid. «Назва простору» ends with a pencil that opens
 * the dialog «Змінити назву простору» (ACC-08@PoC FR 5, AC5); «Валюта звітності» is a row without a pencil — EUR with
 * the explanation under it, nothing to change in this release (ACC-06@PoC FR 1, FR 2, AC2).
 */
function SpaceCard({ space }: { space: Space }) {
  const t = useT();
  const api = useAuthApi();
  const [saved, setSaved] = useState(space.name);
  const [value, setValue] = useState(space.name);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [focusError, setFocusError] = useState(0);
  const busy = useRef(false);
  const bodyRef = useRef<HTMLFormElement>(null);

  // After the render that marks the field, focus moves to it (the error is its description).
  useEffect(() => {
    if (focusError > 0) bodyRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusError]);

  const invalid = (key: MessageKey) => {
    setError(key);
    setFocusError((n) => n + 1);
  };

  const close = () => {
    if (busy.current) return;
    setOpen(false);
    setValue(saved);
    setError(null);
    setFailure(null);
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy.current) return;
    setFailure(null);
    setDone(false);
    const found = checkName(value);
    if (found) {
      invalid(found);
      return;
    }
    setError(null);
    busy.current = true;
    setSaving(true);
    const o = await outcome(api.PATCH("/v1/space", { body: { name: value } }));
    busy.current = false;
    setSaving(false);
    if (o.ok) {
      publishSpace(api, o.data);
      setSaved(o.data.name);
      setValue(o.data.name);
      setOpen(false);
      setDone(true);
    } else if (o.kind === "problem" && o.problem.code === "VALIDATION_FAILED") {
      invalid("space.name.error.invalid");
    } else {
      // «Помилка» (ACC-08 «Стани інтерфейсу»): the space keeps its name; the typed one stays for another try.
      setFailure(
        o.kind === "network"
          ? { key: "space.error.network" }
          : { key: "space.error.save", code: o.supportId },
      );
    }
  };

  return (
    <section className="ws-card space-card" aria-label={t("space.title")}>
      <dl className="value-rows">
        <ValueRow
          label={t("space.name.label")}
          note={t("space.name.note")}
          action={
            <IconButton
              icon="edit"
              label={t("space.name.change")}
              onClick={() => {
                setDone(false);
                setOpen(true);
              }}
            />
          }
        >
          {saved}
        </ValueRow>
        <ValueRow label={t("space.currency.label")} note={t("space.currency.note")}>
          {space.reportingCurrency}
        </ValueRow>
      </dl>
      <p role="status" className="space-saved">
        {done ? t("space.name.saved") : ""}
      </p>
      <Dialog
        open={open}
        onClose={close}
        title={t("space.name.change")}
        closeLabel={t("shell.close")}
        align="start"
        bar="form"
        busy={saving}
        error={
          failure ? (
            <>
              {t(failure.key)}
              {failure.code ? ` · ${t("space.error.code", { code: failure.code })}` : null}
            </>
          ) : undefined
        }
        actions={[
          { label: t("space.name.cancel"), onClick: close, variant: "quiet" },
          {
            label: t("space.name.submit"),
            busyLabel: t("space.name.saving"),
            onClick: () => void submit(),
            variant: "primary",
          },
        ]}
      >
        <form ref={bodyRef} noValidate onSubmit={(e) => void submit(e)}>
          <TextField
            label={t("space.name.label")}
            name="spaceName"
            autoComplete="off"
            required
            value={value}
            onChange={(next) => {
              setValue(next);
              setError(null);
            }}
            error={error ? t(error) : null}
            hint={t("space.name.hint", { count: String(lengthOf(value)), max: String(NAME_MAX) })}
          />
        </form>
      </Dialog>
    </section>
  );
}

/** Error: «✕ Помилка», what failed, «Спробувати ще раз» and «Код: …» (PocStates). */
function LoadError({ supportId, retry }: { supportId: string | undefined; retry: () => void }) {
  const t = useT();
  return (
    <section className="ws-card space-card space-error" role="alert">
      <p className="space-error-title">{t("space.load.error.title")}</p>
      <p>{t("space.load.error.body")}</p>
      <Button label={t("space.load.error.retry")} onClick={retry} />
      {supportId ? <p className="ws-muted">{t("space.error.code", { code: supportId })}</p> : null}
    </section>
  );
}
