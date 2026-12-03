import { useState } from "react";
import { useI18n } from "@willowsum/i18n";
import { Button, PageHeader, ToggleChip } from "@willowsum/ui";

/**
 * CMP-10@PoC PageHeader and CMP-64@PoC toggle chip in the gallery, on synthetic values: a header with a subtitle,
 * one primary action and quiet icon controls; the same header with a title too long for the width; and the
 * map-type chip, off and on, which flips by click, Enter and Space.
 */
export function HeaderChipDemo() {
  const { t } = useI18n();
  const [atms, setAtms] = useState(true);
  const [banks, setBanks] = useState(false);
  const controls = [
    { icon: "download", label: t("gallery.header.export") },
    { icon: "settings", label: t("gallery.header.settings") },
  ] as const;
  const primary = <Button variant="primary" label={t("gallery.header.primary")} />;
  return (
    <div className="gallery-header-chip">
      <p className="ws-muted">{t("gallery.header.intro")}</p>
      <div className="ws-card" data-case="page-header">
        <PageHeader
          as="h2"
          title={t("gallery.header.title")}
          subtitle={t("gallery.header.subtitle")}
          primary={primary}
          controls={controls}
        />
      </div>
      <div className="ws-card gallery-header-chip__narrow" data-case="page-header-long">
        <PageHeader as="h2" title={t("gallery.header.longTitle")} primary={primary} controls={controls} />
      </div>
      <div className="gallery-header-chip__chips" data-case="toggle-chips">
        <ToggleChip label={t("gallery.chip.atms")} pressed={atms} onToggle={setAtms} icon="map" />
        <ToggleChip label={t("gallery.chip.banks")} pressed={banks} onToggle={setBanks} icon="map" />
      </div>
    </div>
  );
}
