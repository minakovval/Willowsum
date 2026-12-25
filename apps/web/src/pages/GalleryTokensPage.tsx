import { Fragment, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useI18n, type MessageKey, formatMoney } from "@willowsum/i18n";
import {
  PageTabs,
  Amount,
  ChangedValue,
  breakpoints,
  CHART_FILL_STEPS,
  COLOR_TOKEN_NAMES,
  CONTRAST_MINIMUM,
  CONTRAST_PAIRS,
  colorValue,
  contrastRatio,
  DESIGN_QUERY_PARAM,
  designOf,
  DESIGNS,
  designTokens,
  cssVar,
  formatRatio,
  HideAmountsSwitch,
  Icon,
  ICON_PARENT_CHILD,
  ColumnPicker,
  Table,
  IconButton,
  IconTile,
  layers,
  MAIN_ID,
  mediaQueries,
  motion,
  Percent,
  POC_ICON_GROUPS,
  PRODUCT_ICONS,
  space,
  THEME_ONLY_PAIRS,
  THEMES,
  ThemeSwitch,
  useMediaQuery,
  widthClasses,
  Logo,
  WillowsumMark,
  type ContrastPair,
  type DesignName,
  type DesignTokens,
  type PocIconGroup,
  type ProductKind,
  type ThemeName,
  type TypeStyle,
  type WidthClass,
} from "@willowsum/ui";
import { offeredLanguages } from "../i18n/languages.ts";
import { GALLERY_TOKENS_PATH } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { AmountFitDemo } from "./AmountFitDemo.tsx";
import { DialogDemo } from "./DialogDemo.tsx";
import { ShellDemo } from "./ShellDemo.tsx";
import { ButtonDemo } from "./ButtonDemo.tsx";
import { HeaderChipDemo } from "./HeaderChipDemo.tsx";
import { IconSetV2Demo } from "./IconSetV2Demo.tsx";
import { CategoryGlyphsV2Demo } from "./CategoryGlyphsV2Demo.tsx";
import { KpiTileDemo, PillTabsDemo } from "./KpiPillsDemo.tsx";
import { PaginationDemo } from "./PaginationDemo.tsx";
import { DataListDemo } from "./DataListDemo.tsx";
import { PeriodPickerDemo } from "./PeriodPickerDemo.tsx";
import { FieldDemo } from "./FieldDemo.tsx";
import { ListRowDemo } from "./ListRowDemo.tsx";
import { FilterBarDemo } from "./FilterBarDemo.tsx";
import { ListToolbarDemo, ListToolbarFullDemo } from "./ListToolbarDemo.tsx";
import { MoreActionsDemo } from "./MoreActionsDemo.tsx";
import { TemplatesDemo } from "./TemplatesDemo.tsx";
import { WizardDemo } from "./WizardDemo.tsx";
import { SelectionBarDemo } from "./SelectionBarDemo.tsx";
import { DateFieldDemo } from "./DateFieldDemo.tsx";
import { AmountDisplayDemo, DeltaV2Demo, GoalProgressDemo, RingProgressDemo } from "./DataV2Demo.tsx";
import { AmountCurrencyDemo, DateFieldV2Demo } from "./FieldV2Demo.tsx";
import { PopoverDemo } from "./PopoverDemo.tsx";
import { ChartsDemo } from "./ChartsDemo.tsx";
import { BudgetChartDemo } from "./BudgetChartDemo.tsx";
import { ViewSwitchDemo } from "./ViewSwitchDemo.tsx";
import { ChoiceDemo } from "./ChoiceDemo.tsx";
import { DisclosureDemo } from "./DisclosureDemo.tsx";
import { LinkDemo } from "./LinkDemo.tsx";
import { SortHeaderDemo } from "./SortHeaderDemo.tsx";
import { ProgressDemo } from "./ProgressDemo.tsx";
import { StatusDemo } from "./StatusDemo.tsx";
import { SelectDemo } from "./SelectDemo.tsx";
import { CardDemo } from "./CardDemo.tsx";
import { SkeletonDemo } from "./SkeletonDemo.tsx";
import { StatesDemo } from "./StatesDemo.tsx";
import { TooltipDemo } from "./TooltipDemo.tsx";
import { CheckboxDemo } from "./CheckboxDemo.tsx";
import { ToastDemo } from "./ToastDemo.tsx";
import { BannerDemo } from "./BannerDemo.tsx";
import { TransactionRowDemo } from "./TransactionRowDemo.tsx";
import { TransactionDemo } from "./TransactionDemo.tsx";
import { TableDemo } from "./TableDemo.tsx";
import { ReimportDemo } from "./ReimportDemo.tsx";
import { TableVariantsDemo } from "./TableVariantsDemo.tsx";
import { TabsDemo } from "./TabsDemo.tsx";
import { useDocumentTitle } from "../useDocumentTitle.ts";

const THEME_LABEL: Record<ThemeName, MessageKey> = { light: "theme.light", dark: "theme.dark" };
const WIDTH_LABEL: Record<WidthClass, MessageKey> = {
  narrow: "gallery.width.narrow",
  medium: "gallery.width.medium",
  wide: "gallery.width.wide",
  large: "gallery.width.large",
};
const WIDTH_NAV: Record<WidthClass, MessageKey> = {
  narrow: "gallery.nav.bottom",
  medium: "gallery.nav.rail",
  wide: "gallery.nav.railOrSidebar",
  large: "gallery.nav.sidebar",
};
const ICON_GROUP_LABEL: Record<PocIconGroup, MessageKey> = {
  sections: "gallery.icons.group.sections",
  money: "gallery.icons.group.money",
  actions: "gallery.icons.group.actions",
  navigation: "gallery.icons.group.navigation",
  status: "gallery.icons.group.status",
};
const PRODUCT_LABEL: Record<ProductKind, MessageKey> = {
  account: "gallery.icons.product.account",
  card: "gallery.icons.product.card",
  loan: "gallery.icons.product.loan",
  mortgage: "gallery.icons.product.mortgage",
  goal: "gallery.icons.product.goal",
  other: "gallery.icons.product.other",
};
/** DS-12@PoC item 9: the PoC parent → child pairs (the mortgage); insurance and investment kinds are PoC v2. */
const POC_PAIRS = ICON_PARENT_CHILD.filter(([, child]) =>
  (POC_ICON_GROUPS.money as readonly string[]).includes(child),
);

/** Synthetic sample data only (DS-22 item 6). */
const SAMPLE = {
  total: "284 650,00 ₴",
  account: "312 400,50 ₴",
  row: "−1 249,90 ₴",
  change: "+30 120,00 ₴",
  changePercent: "+2,4 %",
};

const swatch = (token: string): CSSProperties => ({ background: cssVar(token) });

/**
 * One gallery entry. `component` names the design-system items it shows (`CMP-xx`, `DS-xx`, `CHT-xx`; several are
 * separated by a space). It is the stable `data-component` hook of the screenshot tool (S1л, tools/screenshots): the
 * sheet «бібліотека» is labelled with it.
 */
export function Section({
  id,
  component,
  title,
  children,
}: {
  id: string;
  component: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="gallery-section" aria-labelledby={id} data-component={component}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

/**
 * The design version the gallery shows: the root's `data-design`, set before the first paint from `?design=`
 * (release ds, row B2). It does not change while the page is open: the version links reload the page.
 */
function usePageDesign(): DesignName {
  const [design] = useState(() => designOf(document.documentElement));
  return design;
}

/**
 * A gallery frame: renders its children in one theme and in the page's design version, whatever the page theme is.
 * The frame carries both `data-design` and `data-theme` (the frame rule of tokens.css). Nothing inside a frame may
 * carry `data-theme`: such an element would take the root's version, not the frame's (decision log 2026-12-19,
 * part 1); gallery.test.tsx checks it. Only a v2 frame names its version in the heading: v1 headings stay as before
 * release ds, so v1 screenshots do not change (lead decision, decision log 2026-12-19, part 2).
 */
function ThemePanel({ theme, children }: { theme: ThemeName; children: ReactNode }) {
  const { t } = useI18n();
  const design = usePageDesign();
  return (
    <div className="gallery-theme-panel" data-design={design} data-theme={theme}>
      <h3>
        {design === "v2"
          ? t("gallery.themeColumnDesign", { theme: t(THEME_LABEL[theme]), design })
          : t("gallery.themeColumn", { theme: t(THEME_LABEL[theme]) })}
      </h3>
      {children}
    </div>
  );
}

function ColorSwatches({ theme }: { theme: ThemeName }) {
  const tokens = designTokens(usePageDesign());
  // Release ds, row C1: a version's own tokens (v2 asset colours) follow the shared ones.
  return (
    <ul className="gallery-swatches">
      {[...COLOR_TOKEN_NAMES, ...Object.keys(tokens.addedColors)].map((name) => (
        <li key={name} className="gallery-swatch">
          <span className="gallery-chip" style={swatch(name)} aria-hidden="true" />
          <span className="gallery-swatch-text">
            <code>{name}</code>
            <span className="ws-muted ws-tabular">{colorValue(tokens, name, theme)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A pair of the contrast table; release ds, row C1 adds v2 pairs of tokens v1 has not got. */
type GalleryPair = Pick<ContrastPair, "kind"> & { fg: string; bg: string };

/**
 * The v2 pairs of row C1: the disabled field text (DS-06@ds item 2) and every asset colour on surface-200
 * (DS-07@ds item 16); in the dark theme also each asset colour on its own tone, the second condition of the dark
 * derivation rule (item 16). Row C3a: the label of the filled `danger` button, surface-200 on danger-hover and on
 * danger-pressed (DS-06@ds table, FR 4; CMP-01@ds FR 4).
 */
const designPairs = (tokens: DesignTokens, design: DesignName, theme: ThemeName): GalleryPair[] =>
  design === "v1"
    ? []
    : [
        { fg: "disabled-ink", bg: "disabled-bg", kind: "text" },
        ...Object.keys(tokens.addedColors)
          .filter((n) => n.startsWith("danger-"))
          .map((bg): GalleryPair => ({ fg: "surface-200", bg, kind: "text" })),
        ...Object.keys(tokens.addedColors)
          .filter((n) => n.startsWith("asset-") && !n.endsWith("-tint"))
          .flatMap((fg): GalleryPair[] => [
            { fg, bg: "surface-200", kind: "ui" },
            ...(theme === "dark" ? [{ fg, bg: `${fg}-tint`, kind: "ui" } as const] : []),
          ]),
      ];

function ContrastTable({ theme }: { theme: ThemeName }) {
  const { t } = useI18n();
  const design = usePageDesign();
  const tokens = designTokens(design);
  const value = (name: string) => colorValue(tokens, name, theme) ?? "";
  const pairs: GalleryPair[] = [
    ...CONTRAST_PAIRS,
    ...THEME_ONLY_PAIRS.filter((p) => p.theme === theme),
    ...designPairs(tokens, design, theme),
  ];
  const label = (key: MessageKey) => t(key);
  return (
    <div className="ws-table-wrap">
      <table className="ws-table">
        <thead>
          <tr>
            <th scope="col">{t("gallery.col.sample")}</th>
            <th scope="col">{t("gallery.col.pair")}</th>
            <th scope="col">{t("gallery.col.kind")}</th>
            <th scope="col">{t("gallery.col.ratio")}</th>
            <th scope="col">{t("gallery.col.result")}</th>
          </tr>
        </thead>
        <tbody>
          {pairs.map((p) => {
            const ratio = contrastRatio(value(p.fg), value(p.bg));
            const min = CONTRAST_MINIMUM[p.kind];
            const pass = ratio >= min;
            return (
              <tr key={`${p.fg}/${p.bg}/${p.kind}`}>
                <td data-label={label("gallery.col.sample")}>
                  <span
                    className="gallery-contrast-sample"
                    // The sample of a non-text pair (3 : 1) is a swatch drawn with letters; the end-to-end contrast
                    // check (apps/web/e2e/contrast.ts, DS-06 AC2) holds it to that pair's own minimum.
                    data-contrast-kind={p.kind}
                    style={{ background: cssVar(p.bg), color: cssVar(p.fg) }}
                  >
                    {t("gallery.contrastSample")}
                  </span>
                </td>
                <td data-label={label("gallery.col.pair")}>
                  <code>{t("gallery.pairOn", { fg: p.fg, bg: p.bg })}</code>
                </td>
                <td data-label={label("gallery.col.kind")}>
                  {t(p.kind === "text" ? "gallery.kind.text" : "gallery.kind.ui")}
                </td>
                <td data-label={label("gallery.col.ratio")} className="ws-tabular">
                  {formatRatio(ratio)} : 1 <span className="ws-muted">(≥ {min})</span>
                </td>
                <td data-label={label("gallery.col.result")} className={pass ? "ws-gain" : "ws-loss"}>
                  {t(pass ? "gallery.pass" : "gallery.fail")}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ChartPalette() {
  const tokens = [
    ...CHART_FILL_STEPS.map((_, i) => `chart-${i + 1}`),
    "chart-other-hatch",
    "chart-area-5",
    "heat-0",
    "heat-1",
    "heat-2",
    "heat-3",
    "heat-4",
    "chart-loss-hatch",
  ];
  return (
    <ul className="gallery-swatches">
      {tokens.map((token) => (
        <li key={token} className="gallery-swatch">
          <span className="gallery-chip" style={swatch(token)} aria-hidden="true" />
          <code>{token}</code>
        </li>
      ))}
    </ul>
  );
}

/** The first font of a stack, without quotes («"Onest", system-ui, sans-serif» → «Onest»). */
const firstFont = (stack: string): string => stack.split(",")[0]!.trim().replace(/^"|"$/g, "");

/** DS-08: one style of the page's design version, with the font that version gives its family. */
function TypeRow({ name, style, tokens }: { name: string; style: TypeStyle; tokens: DesignTokens }) {
  const { t } = useI18n();
  return (
    <li className="gallery-type-row">
      <code>{name}</code>
      <span className={`ws-text-${name} gallery-type-sample`}>{t("gallery.typeSample")}</span>
      <span className="ws-muted">
        {t("gallery.typeMeta", {
          family: firstFont(tokens.fontFamilies[style.family]),
          size: style.size,
          lineHeight: style.lineHeight,
          weight: style.weight,
          tracking: `${+(style.tracking * 100).toFixed(2)} %`,
        })}
      </span>
    </li>
  );
}

/** CMP-33@PoC, DS-12@PoC item 6: icon-only buttons — each with a name, shown as its tooltip (CMP-25@PoC). */
function IconButtonsDemo() {
  const { t } = useI18n();
  const [filtered, setFiltered] = useState(false);
  return (
    <>
      <p className="ws-muted">{t("gallery.iconButtons.intro")}</p>
      <div className="gallery-icon-buttons">
        <IconButton icon="options" label={t("gallery.iconButtons.options")} />
        <IconButton icon="columns" label={t("gallery.iconButtons.columns")} />
        <IconButton icon="sort" label={t("gallery.iconButtons.sort")} />
        <IconButton
          icon="filter"
          label={t("gallery.iconButtons.filter")}
          pressed={filtered}
          onClick={() => setFiltered((v) => !v)}
        />
        <IconButton icon="edit" label={t("gallery.iconButtons.edit")} />
        <IconButton icon="settings" label={t("gallery.iconButtons.settings")} />
        <IconButton icon="close" label={t("gallery.iconButtons.close")} />
        <IconButton
          icon="close"
          label={t("gallery.iconButtons.compact")}
          compact
          data-case="icon-button-compact"
        />
        <IconButton
          icon="eye"
          label={t("gallery.iconButtons.show")}
          onMouseDown={(e) => e.preventDefault()}
          data-case="icon-button-keep-focus"
        />
      </div>
    </>
  );
}

/** CMP-63@accounts: the column picker beside a table on synthetic values; «Назва» is required, the rest can be hidden. */
export function ColumnPickerDemo() {
  const { t } = useI18n();
  const columns = [
    { key: "name", label: t("gallery.columnPicker.col.name"), required: true },
    { key: "category", label: t("gallery.columnPicker.col.category") },
    { key: "account", label: t("gallery.columnPicker.col.account") },
    { key: "long", label: t("gallery.columnPicker.col.long") },
  ];
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const cells = [
    t("gallery.columnPicker.cell.name"),
    t("gallery.columnPicker.cell.category"),
    "Поточний ··4417",
  ];
  return (
    <>
      <p className="ws-muted">{t("gallery.columnPicker.intro")}</p>
      <div className="gallery-icon-buttons">
        <ColumnPicker
          align="start"
          columns={columns}
          hidden={hidden}
          onToggle={(key, visible) =>
            setHidden((h) => {
              const next = new Set(h);
              if (visible) next.delete(key);
              else next.add(key);
              return next;
            })
          }
          onReset={() => setHidden(new Set())}
        />
      </div>
      <Table
        caption={t("gallery.columnPicker.caption")}
        columns={columns.map((c) => ({ key: c.key, label: c.label, hidden: hidden.has(c.key) }))}
        rows={[
          {
            id: "r1",
            cells: { name: cells[0], category: cells[1], account: cells[2], long: cells[0] },
          },
        ]}
      />
    </>
  );
}

function CurrentWidth() {
  const { t } = useI18n();
  const medium = useMediaQuery(mediaQueries.medium);
  const wide = useMediaQuery(mediaQueries.wide);
  const large = useMediaQuery(mediaQueries.large);
  const cls: WidthClass = large ? "large" : wide ? "wide" : medium ? "medium" : "narrow";
  return <p aria-live="polite">{t("gallery.currentWidth", { cls: t(WIDTH_LABEL[cls]) })}</p>;
}

/** ChangedValue: the inline pair, then the two sides as they stand on lines of their own. */
function ChangedValueDemo() {
  const { locale } = useI18n();
  const before = formatMoney(locale, "-42.50", "UAH");
  const after = formatMoney(locale, "-45.00", "UAH");
  return (
    <p>
      <ChangedValue before={before} after={after} /> · <ChangedValue side="before">{before}</ChangedValue> ·{" "}
      <ChangedValue side="after">{after}</ChangedValue>
    </p>
  );
}

/** The page header: the one h1 and the document title. */
export function GalleryHeader() {
  const { t } = useI18n();
  useDocumentTitle(t("gallery.title"));
  return (
    <header className="gallery-header">
      <WillowsumMark size={40} />
      <h1>{t("gallery.title")}</h1>
      <p className="ws-muted gallery-intro">{t("gallery.intro")}</p>
    </header>
  );
}

/** The page controls: theme, language, «Приховати суми». */
export function GalleryControls() {
  const { t, locale, setLocale } = useI18n();
  return (
    <section className="gallery-controls ws-card" aria-label={t("gallery.controls")}>
      <ThemeSwitch />
      <fieldset className="ws-segmented">
        <legend className="ws-segmented-legend">{t("language.label")}</legend>
        <div className="ws-segmented-options">
          {offeredLanguages(import.meta.env.MODE).map((l) => (
            <label key={l.code} className="ws-segmented-option" lang={l.code}>
              <input
                type="radio"
                name="gallery-language"
                value={l.code}
                checked={locale === l.code}
                onChange={() => setLocale(l.code)}
              />
              <span>{l.nativeName}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <HideAmountsSwitch />
      <DesignLinks />
    </section>
  );
}

/**
 * Release ds, row B2: the design version of the gallery. Each link reloads the gallery with `?design=`, so the
 * version is on the root before the first paint, as in a screenshot run.
 */
function DesignLinks() {
  const { t } = useI18n();
  const current = usePageDesign();
  return (
    <div className="gallery-design" role="group" aria-labelledby="g-design-label">
      <span id="g-design-label" className="ws-segmented-legend">
        {t("gallery.design.label")}
      </span>
      <div className="gallery-design-links">
        {DESIGNS.map((design) => (
          <a
            key={design}
            className="ws-link"
            href={`?${DESIGN_QUERY_PARAM}=${design}${hrefFor(GALLERY_TOKENS_PATH)}`}
            aria-current={design === current ? "page" : undefined}
          >
            {design}
          </a>
        ))}
      </div>
    </div>
  );
}

/**
 * DS-08: the fonts and the type scale of the page's design version (v2: Onest, `label` 12/16, `amount-s` 400 —
 * DS-08@ds); the wordmark keeps its own font in every version.
 */
export function TypeSection() {
  const tokens = designTokens(usePageDesign());
  const { display, sans, wordmark } = tokens.fontFamilies;
  // Each stack once: v1 lists the same two stacks as before (its wordmark stack is `display`), v2 lists Onest and the wordmark's.
  const stacks = [...new Set([display, sans, wordmark])];
  return (
    <>
      <p className="ws-muted gallery-type-stacks">
        {stacks.map((stack, i) => (
          <Fragment key={stack}>
            {i > 0 && " · "}
            <code>{stack}</code>
          </Fragment>
        ))}
      </p>
      <ul className="gallery-type">
        {Object.entries(tokens.typeStyles).map(([name, style]) => (
          <TypeRow key={name} name={name} style={style} tokens={tokens} />
        ))}
      </ul>
    </>
  );
}

export function ColorsSection() {
  const { t } = useI18n();
  return (
    <Section id="g-colors" component="DS-06" title={t("gallery.section.colors")}>
      <div className="gallery-themes">
        {THEMES.map((theme) => (
          <ThemePanel key={theme} theme={theme}>
            <ColorSwatches theme={theme} />
          </ThemePanel>
        ))}
      </div>
    </Section>
  );
}

export function ContrastSection() {
  const { t } = useI18n();
  return (
    <Section id="g-contrast" component="DS-06" title={t("gallery.section.contrast")}>
      <div className="gallery-themes">
        {THEMES.map((theme) => (
          <ThemePanel key={theme} theme={theme}>
            <ContrastTable theme={theme} />
          </ThemePanel>
        ))}
      </div>
    </Section>
  );
}

export function AmountsSection() {
  const { t } = useI18n();
  const design = usePageDesign();
  return (
    <Section id="g-amounts" component="CMP-07 CMP-08" title={t("gallery.section.amounts")}>
      <dl className="gallery-amounts">
        <div className="gallery-amounts__total">
          <dt className="ws-text-label ws-muted">{t("gallery.amounts.total")}</dt>
          <dd>
            <Amount value={SAMPLE.total} size="amount-xl" />
          </dd>
        </div>
        <div>
          <dt className="ws-text-label ws-muted">{t("gallery.amounts.account")}</dt>
          <dd>
            <Amount value={SAMPLE.account} size="amount-l" />
          </dd>
        </div>
        <div>
          <dt className="ws-text-label ws-muted">{t("gallery.amounts.row")}</dt>
          <dd>
            <Amount value={SAMPLE.row} size="amount-s" />
          </dd>
        </div>
        <div>
          <dt className="ws-text-label ws-muted">{t("gallery.amounts.change")}</dt>
          <dd className="ws-gain ws-text-amount-s">
            <span aria-hidden="true">▲ </span>
            <Percent value={SAMPLE.changePercent} /> (<Amount value={SAMPLE.change} />)
          </dd>
        </div>
      </dl>
      {design === "v2" && (
        <>
          <AmountDisplayDemo />
          <DeltaV2Demo />
        </>
      )}
    </Section>
  );
}

/** DS-22: the design-system sample page. Not linked from the app navigation; closed to indexing. */
export function GalleryTokensPage() {
  const { t } = useI18n();
  const pageDesign = usePageDesign();
  const pageTokens = designTokens(pageDesign);
  // DS-09@ds item 3: a version's own radii (v2 control, card, banner) take their place in the scale.
  const pageRadii = Object.entries({ ...pageTokens.radii, ...pageTokens.addedRadii }).sort(
    ([, a], [, b]) => a - b,
  );

  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  return (
    <main id={MAIN_ID} className="gallery" tabIndex={-1}>
      <GalleryHeader />

      <GalleryControls />

      <ColorsSection />

      <ContrastSection />

      <Section id="g-chart" component="DS-07" title={t("gallery.section.chart")}>
        <div className="gallery-themes">
          {THEMES.map((theme) => (
            <ThemePanel key={theme} theme={theme}>
              <ChartPalette />
            </ThemePanel>
          ))}
        </div>
      </Section>

      <AmountsSection />

      <Section id="g-fit" component="DS-05" title={t("gallery.fit.title")}>
        <AmountFitDemo />
      </Section>

      <Section id="g-tooltip" component="CMP-25" title={t("gallery.tooltip.title")}>
        <TooltipDemo />
      </Section>

      <Section id="g-checkbox" component="CMP-04" title={t("gallery.checkbox.title")}>
        <CheckboxDemo />
      </Section>

      <Section id="g-table" component="CMP-26" title={t("gallery.table.title")}>
        <TableDemo />
      </Section>

      <Section id="g-table-variants" component="CMP-26" title={t("gallery.tableVariants.title")}>
        <TableVariantsDemo />
      </Section>

      <Section id="g-reimport" component="CMP-26" title={t("gallery.reimport.title")}>
        <ReimportDemo />
      </Section>

      <Section id="g-card" component="CMP-53" title={t("gallery.card.title")}>
        <CardDemo />
      </Section>

      <Section id="g-skeleton" component="CMP-22" title={t("gallery.skeleton.title")}>
        <SkeletonDemo />
      </Section>

      <Section id="g-states" component="CMP-23 CMP-24" title={t("gallery.states.title")}>
        <StatesDemo />
      </Section>

      <Section id="g-popover" component="CMP-61" title={t("gallery.popover.title")}>
        <PopoverDemo />
      </Section>

      <Section id="g-progress" component="CMP-74 CMP-09" title={t("gallery.progress.title")}>
        <ProgressDemo />
        {pageDesign === "v2" && <GoalProgressDemo />}
      </Section>

      <Section id="g-ring" component="CMP-49" title={t("gallery.ring.title")}>
        <RingProgressDemo />
      </Section>

      <Section id="g-charts" component="CMP-47" title={t("gallery.charts.title")}>
        <ChartsDemo />
      </Section>
      <Section id="g-budget-chart" component="CHT-02" title={t("gallery.budgetChart.title")}>
        <BudgetChartDemo />
      </Section>

      <Section id="g-view-switch" component="CMP-58" title={t("gallery.viewSwitch.title")}>
        <ViewSwitchDemo />
      </Section>

      <Section id="g-status" component="DS-23" title={t("gallery.status.title")}>
        <StatusDemo />
      </Section>

      <Section id="g-toast" component="CMP-20" title={t("gallery.toast.title")}>
        <ToastDemo />
      </Section>

      <Section id="g-tabs" component="CMP-11" title={t("gallery.tabs.title")}>
        <PageTabs
          label={t("gallery.tabs.title")}
          panelId="g-tabs-panel"
          selected="list"
          tabs={(["list", "plan", "strategy", "progress"] as const).map((id) => ({
            id,
            label: t(`debts.tab.${id}`),
            href: hrefFor(GALLERY_TOKENS_PATH),
            // CMP-11@ds FR 6: a disabled page tab (design v2: `disabled-bg` under the label).
            ...(id === "progress"
              ? { disabled: true, disabledReason: t("gallery.tabs.card.disabledReason") }
              : {}),
          }))}
        >
          <p className="ws-muted">{t("gallery.tabs.panel")}</p>
        </PageTabs>
        <TabsDemo />
      </Section>

      <Section id="g-shell" component="CMP-69" title={t("gallery.shell.title")}>
        <ShellDemo />
      </Section>

      <Section id="g-changed" component="CMP-79" title={t("gallery.changedValue.title")}>
        <ChangedValueDemo />
      </Section>

      <Section id="g-select" component="CMP-03" title={t("gallery.select.title")}>
        <SelectDemo />
      </Section>

      <Section id="g-dialog" component="CMP-21" title={t("gallery.dialog.title")}>
        <DialogDemo />
      </Section>

      <Section id="g-button" component="CMP-01" title={t("gallery.button.title")}>
        <ButtonDemo />
      </Section>

      <Section id="g-link" component="CMP-75" title={t("gallery.link.title")}>
        <LinkDemo />
      </Section>

      <Section id="g-choice-card" component="CMP-78" title={t("gallery.choice.title")}>
        <ChoiceDemo />
      </Section>

      <Section id="g-disclosure" component="CMP-76" title={t("gallery.disclosure.title")}>
        <DisclosureDemo />
      </Section>

      <Section id="g-sort-header" component="CMP-77" title={t("gallery.sortHeader.title")}>
        <SortHeaderDemo />
      </Section>

      <Section id="g-pagination" component="CMP-13" title={t("gallery.pagination.title")}>
        <PaginationDemo />
      </Section>

      <Section id="g-period-picker" component="CMP-72" title={t("gallery.periodPicker.title")}>
        <PeriodPickerDemo />
      </Section>

      <Section id="g-field" component="CMP-02" title={t("gallery.field.title")}>
        <FieldDemo />
        {pageDesign === "v2" && <AmountCurrencyDemo />}
      </Section>

      <Section id="g-date" component="CMP-02" title={t("gallery.date.title")}>
        <DateFieldDemo />
        {pageDesign === "v2" && <DateFieldV2Demo />}
      </Section>

      <Section id="g-list-row" component="CMP-27" title={t("gallery.listRow.title")}>
        <ListRowDemo />
      </Section>

      <Section id="g-transaction-row" component="CMP-28" title={t("gallery.transactionRow.title")}>
        <TransactionRowDemo />
      </Section>

      <Section id="g-toolbar" component="CMP-60" title={t("gallery.toolbar.title")}>
        <ListToolbarDemo />
        <ListToolbarFullDemo />
      </Section>

      <Section id="g-datalist" component="CMP-26 CMP-32" title={t("gallery.datalist.title")}>
        <DataListDemo />
      </Section>

      <Section id="g-more-actions" component="CMP-61" title={t("gallery.moreActions.title")}>
        <MoreActionsDemo />
      </Section>

      <Section id="g-templates" component="CMP-10" title={t("gallery.templates.title")}>
        <TemplatesDemo />
      </Section>

      <Section id="g-wizard" component="CMP-14 DS-14" title={t("gallery.wizard.title")}>
        <WizardDemo />
      </Section>

      <Section id="g-selection-bar" component="CMP-73" title={t("gallery.selectionBar.title")}>
        <SelectionBarDemo />
      </Section>

      <Section id="g-filter-bar" component="CMP-32" title={t("gallery.filterBar.title")}>
        <FilterBarDemo />
      </Section>

      <Section id="g-banner" component="CMP-19" title={t("gallery.banner.title")}>
        <BannerDemo />
      </Section>

      <Section id="g-transaction" component="CMP-28" title={t("gallery.section.transaction")}>
        <TransactionDemo />
      </Section>

      <Section id="g-type" component="DS-08" title={t("gallery.section.typography")}>
        <TypeSection />
      </Section>

      <Section id="g-space" component="DS-09" title={t("gallery.section.spacing")}>
        <ul className="gallery-scale">
          {Object.entries(space).map(([name, px]) => (
            <li key={name}>
              <code>{name}</code>
              <span className="ws-tabular ws-muted">{t("gallery.unit.px", { value: px })}</span>
              <span className="gallery-space-bar" style={{ inlineSize: cssVar(name) }} aria-hidden="true" />
            </li>
          ))}
        </ul>
      </Section>

      <Section id="g-radii" component="DS-09" title={t("gallery.section.radii")}>
        <ul className="gallery-boxes">
          {pageRadii.map(([name, px]) => (
            <li key={name}>
              <span
                className="gallery-radius-box"
                style={{ borderRadius: cssVar(name) }}
                aria-hidden="true"
              />
              <code>{name}</code>
              <span className="ws-tabular ws-muted">{t("gallery.unit.px", { value: px })}</span>
            </li>
          ))}
        </ul>
      </Section>

      <Section id="g-shadows" component="DS-09" title={t("gallery.section.shadows")}>
        <div className="gallery-themes">
          {THEMES.map((theme) => (
            <ThemePanel key={theme} theme={theme}>
              <div className="gallery-elevation">
                <div className="ws-card">{t("gallery.flat")}</div>
                <div className="ws-card ws-card-raised">{t("gallery.raised")}</div>
                <div className="gallery-overlay-sample">
                  <span className="gallery-overlay-scrim" aria-hidden="true" />
                  <span className="gallery-overlay-label">{t("gallery.overlay")}</span>
                </div>
              </div>
            </ThemePanel>
          ))}
        </div>
      </Section>

      <Section id="g-layers" component="DS-09" title={t("gallery.section.layers")}>
        <div className="ws-table-wrap">
          <table className="ws-table">
            <thead>
              <tr>
                <th scope="col">{t("gallery.col.layer")}</th>
                <th scope="col">{t("gallery.col.value")}</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(layers).map(([name, value]) => (
                <tr key={name}>
                  <td data-label={t("gallery.col.layer")}>
                    <code>{name}</code>
                  </td>
                  <td data-label={t("gallery.col.value")} className="ws-tabular">
                    {value}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="g-motion" component="DS-13" title={t("gallery.section.motion")}>
        <div className="gallery-motion">
          <span className="ws-spinner" role="img" aria-label={t("gallery.motion.spinner")} />
          <span className="gallery-skeleton-demo" role="img" aria-label={t("gallery.motion.skeleton")}>
            <span className="ws-skeleton" />
            <span className="ws-skeleton" />
          </span>
        </div>
        <p className="ws-muted">{t("gallery.motion.reduced")}</p>
        <div className="ws-table-wrap">
          <table className="ws-table">
            <thead>
              <tr>
                <th scope="col">{t("gallery.col.token")}</th>
                <th scope="col">{t("gallery.col.duration")}</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(motion).map(([name, ms]) => (
                <tr key={name}>
                  <td data-label={t("gallery.col.token")}>
                    <code>{name}</code>
                  </td>
                  <td data-label={t("gallery.col.duration")} className="ws-tabular">
                    {t("gallery.unit.ms", { value: ms })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="g-breakpoints" component="DS-10" title={t("gallery.section.breakpoints")}>
        <CurrentWidth />
        <div className="ws-table-wrap">
          <table className="ws-table">
            <thead>
              <tr>
                <th scope="col">{t("gallery.col.class")}</th>
                <th scope="col">{t("gallery.col.range")}</th>
                <th scope="col">{t("gallery.col.columns")}</th>
                <th scope="col">{t("gallery.col.margin")}</th>
                <th scope="col">{t("gallery.col.gutter")}</th>
                <th scope="col">{t("gallery.col.navigation")}</th>
              </tr>
            </thead>
            <tbody>
              {(Object.keys(widthClasses) as WidthClass[]).map((cls) => {
                const w = widthClasses[cls];
                const from = cls === "narrow" ? breakpoints.min : w.from;
                return (
                  <tr key={cls}>
                    <td data-label={t("gallery.col.class")}>{t(WIDTH_LABEL[cls])}</td>
                    <td data-label={t("gallery.col.range")} className="ws-tabular">
                      {w.to === null
                        ? t("gallery.range.from", { from })
                        : t("gallery.range.between", { from, to: w.to })}
                    </td>
                    <td data-label={t("gallery.col.columns")} className="ws-tabular">
                      {w.columns}
                    </td>
                    <td data-label={t("gallery.col.margin")} className="ws-tabular">
                      {t("gallery.unit.px", { value: w.margin })}
                    </td>
                    <td data-label={t("gallery.col.gutter")} className="ws-tabular">
                      {t("gallery.unit.px", { value: w.gutter })}
                    </td>
                    <td data-label={t("gallery.col.navigation")}>{t(WIDTH_NAV[cls])}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="g-icons" component="CMP-33" title={t("gallery.section.icons")}>
        {/* Release ds, row C2a: v2 shows the board set; v1 keeps its PoC groups and pairs. */}
        {pageDesign === "v2" && <IconSetV2Demo />}
        {/* Release ds, row C2b part 2: the category icons, v1 beside v2, for the owner's review (decision 2026-12-20). */}
        {pageDesign === "v2" && (
          <div className="gallery-icon-group">
            <h3 id="g-category-glyphs">{t("gallery.section.categoryGlyphs")}</h3>
            <CategoryGlyphsV2Demo />
          </div>
        )}
        {pageDesign === "v1" &&
          (Object.keys(POC_ICON_GROUPS) as PocIconGroup[]).map((group) => (
            <div key={group} className="gallery-icon-group">
              <h3>{t(ICON_GROUP_LABEL[group])}</h3>
              <ul className="gallery-icons">
                {POC_ICON_GROUPS[group].map((name) => (
                  <li key={name}>
                    <Icon name={name} size={24} />
                    <code>{name}</code>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        <h3>{t("gallery.icons.products")}</h3>
        <ul className="gallery-icons">
          {(Object.keys(PRODUCT_ICONS) as ProductKind[]).map((kind) => (
            <li key={kind}>
              <Icon name={PRODUCT_ICONS[kind]} size={24} />
              <span>{t(PRODUCT_LABEL[kind])}</span>
            </li>
          ))}
        </ul>
        {pageDesign === "v1" && (
          <>
            <h3>{t("gallery.icons.parentChild")}</h3>
            <ul className="gallery-icons gallery-icons--pairs">
              {POC_PAIRS.map(([parent, child]) => (
                <li key={child}>
                  <span className="gallery-icon-pair">
                    <Icon name={parent} size={32} />
                    <Icon name={child} size={32} />
                  </span>
                  <code>
                    {parent} → {child}
                  </code>
                </li>
              ))}
            </ul>
          </>
        )}
        <h3>{t("gallery.icons.sizes")}</h3>
        <ul className="gallery-icon-sizes">
          {([16, 20, 24, 32, 40] as const).map((size) => (
            <li key={size}>
              <Icon name="budget" size={size} />
              <span className="ws-tabular ws-muted">
                {t("gallery.unit.px", { value: size })} · {t(`gallery.icons.role${size}` as const)}
              </span>
            </li>
          ))}
        </ul>
        <h3>{t("gallery.icons.tiles")}</h3>
        <ul className="gallery-icon-tiles">
          <li>
            <IconTile icon="budget" label={t("shell.nav.budget")} />
          </li>
          <li>
            <IconTile icon="recurring" label={t("gallery.icons.tileLong")} />
          </li>
        </ul>
      </Section>

      <Section id="g-icon-buttons" component="CMP-59" title={t("gallery.section.iconButtons")}>
        <IconButtonsDemo />
      </Section>

      <Section id="g-column-picker" component="CMP-63" title={t("gallery.section.columnPicker")}>
        <ColumnPickerDemo />
      </Section>

      <Section id="g-kpi-tile" component="CMP-70" title={t("gallery.section.kpiTile")}>
        <KpiTileDemo />
      </Section>

      <Section id="g-pill-tabs" component="CMP-65" title={t("gallery.section.pillTabs")}>
        <PillTabsDemo />
      </Section>

      <Section id="g-header-chip" component="CMP-10 CMP-64" title={t("gallery.header.title.section")}>
        <HeaderChipDemo />
      </Section>

      <Section id="g-brand" component="DS-02" title={t("gallery.section.brand")}>
        <div className="gallery-themes">
          {THEMES.map((theme) => (
            <ThemePanel key={theme} theme={theme}>
              <div className="gallery-marks">
                <WillowsumMark size={64} />
                <WillowsumMark size={24} />
                <WillowsumMark size={16} />
                <span className="ws-muted">
                  {t(theme === "light" ? "gallery.mark.light" : "gallery.mark.dark")}
                </span>
              </div>
            </ThemePanel>
          ))}
        </div>
      </Section>

      <Section id="g-logo" component="DS-02" title={t("gallery.section.logo")}>
        <div className="gallery-themes">
          {THEMES.map((theme) => (
            <ThemePanel key={theme} theme={theme}>
              {(
                [
                  ["gallery.logo.wide", 280],
                  ["gallery.logo.limit", 120],
                  ["gallery.logo.narrow", 80],
                ] as const
              ).map(([key, width]) => (
                <div key={key} className="gallery-logo-case">
                  <span className="ws-muted">{t(key)}</span>
                  <div className="gallery-logo-slot" style={{ inlineSize: width }}>
                    <Logo href="#/gallery/tokens" />
                  </div>
                </div>
              ))}
            </ThemePanel>
          ))}
        </div>
      </Section>
    </main>
  );
}
