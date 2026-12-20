import { useT } from "@willowsum/i18n";
import { ThemeSwitch } from "@willowsum/ui";

/**
 * «Вигляд» on «Профіль» (ACC-05@ds FR 7, AC16, AC17; DS-11@ds FR 3, FR 11; board DSP01 «Профіль · Вигляд», owner
 * answer Q-100 а): the theme switch «Світла / Темна / Як у системі». The choice is device-local and applies at once,
 * without the profile's «Зберегти», so the card does not wait for the profile to load.
 */
export function AppearanceSection() {
  const t = useT();
  return (
    <section className="ws-card settings-section" aria-labelledby="profile-appearance">
      <h2 id="profile-appearance" className="settings-section-title">
        {t("profile.appearance.title")}
      </h2>
      <p className="ws-muted appearance-hint">{t("profile.appearance.hint")}</p>
      <ThemeSwitch />
    </section>
  );
}
