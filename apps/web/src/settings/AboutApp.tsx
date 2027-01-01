import { useState } from "react";
import { useT } from "@willowsum/i18n";
import { Button } from "@willowsum/ui";
import { BUILD_INFO, shortCommit } from "../buildInfo.ts";
import { Row, Section } from "./parts.tsx";

/**
 * «Налаштування → Про застосунок» (UX-09@PoC FR 15, AC7; owner decision 2026-12-07, П-4): the build's version
 * and commit, with «Копіювати» that puts both on the clipboard as one line, to paste into a remark. The only
 * place the build is shown: no page has a footer with it.
 */
export function AboutAppSection() {
  const t = useT();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const line = t("shell.build", { version: BUILD_INFO.version, commit: shortCommit(BUILD_INFO.commit) });
  const copy = () => {
    const write = navigator.clipboard?.writeText(line);
    if (!write) return setState("failed");
    write.then(
      () => setState("copied"),
      () => setState("failed"),
    );
  };
  return (
    <Section id="settings-about" title={t("settings.about")}>
      <Row label={t("settings.row.version")} value={BUILD_INFO.version} />
      <Row
        label={t("settings.row.build")}
        value={t("settings.row.buildValue", { commit: shortCommit(BUILD_INFO.commit) })}
      >
        <Button label={t("settings.about.copy")} onClick={copy} />
      </Row>
      {/* The licences of the data ask to be named (GeoNames is CC BY 4.0). */}
      <Row label={t("settings.row.placesData")} value={t("settings.row.placesDataValue")} />
      {/* The live region is always there, so a screen reader announces the text when it appears (#1477). */}
      <p className="settings-about-status" role="status">
        {state === "idle"
          ? ""
          : state === "copied"
            ? t("settings.about.copied")
            : t("settings.about.copyFailed")}
      </p>
    </Section>
  );
}
