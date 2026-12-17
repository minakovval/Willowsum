import assert from "node:assert/strict";
import { test } from "node:test";
import { transform } from "./raw-buttons.mjs";

const wrap = (body, imp = `import { Icon } from "@willowsum/ui";`) => `${imp}\nexport const X = () => (\n  <div>\n    ${body}\n  </div>\n);\n`;

test("DS-24@ui-base FR 2: a secondary button becomes Button, the handler and the label stay", () => {
  const r = transform(wrap(`<button type="button" className="ws-button" onClick={retry}>{t("a.retry")}</button>`));
  assert.match(r.output, /<Button label=\{t\("a.retry"\)\} onClick=\{retry\} \/>/);
  assert.match(r.output, /import \{ Button \} from "@willowsum\/ui"/);
  assert.equal(r.skipped.length, 0);
});

test("DS-24@ui-base FR 2: type=submit and the primary variant are kept", () => {
  const r = transform(wrap(`<button type="submit" className="ws-button ws-button-primary">{t("a.save")}</button>`));
  assert.match(r.output, /<Button label=\{t\("a.save"\)\} variant="primary" type="submit" \/>/);
});

test("DS-24@ui-base FR 2: an icon button keeps its accessible name; the equal title goes to the tooltip", () => {
  const r = transform(
    wrap(
      `<button type="button" className="ws-icon-button x" aria-label={t("a.close")} title={t("a.close")} onClick={f}><Icon name="close" size={16} /></button>`,
    ),
  );
  assert.match(r.output, /<IconButton icon="close" label=\{t\("a.close"\)\} onClick=\{f\} className="x" \/>/);
  assert.match(r.output, /import \{ IconButton \} from "@willowsum\/ui"/);
});

test("DS-24@ui-base FR 2: a button whose attribute has no component prop is skipped with the reason, unchanged", () => {
  for (const [attrs, reason] of [
    [`type="button" className="ws-button" title="x"`, /attribute title/],
    [`type="button" className="ws-button" aria-describedby="r"`, /attribute aria-describedby/],
    [`type="button" className="ws-button" aria-busy={b}`, /attribute aria-busy/],
    [`type="button" className="ws-button" aria-disabled={a ? "true" : undefined}`, /aria-disabled is not/],
    [`type="button" className="ws-button" disabled aria-disabled`, /both disabled and aria-disabled/],
    [`type="button" className="rules-link"`, /page-specific class/],
  ]) {
    const src = wrap(`<button ${attrs}>{t("k")}</button>`);
    const r = transform(src);
    assert.equal(r.output, src);
    assert.match(r.skipped[0].reason, reason);
  }
});

test("DS-24@ui-base FR 2: aria-label, ref, data-* and disabled map to ariaLabel, ref, data-* and disabled of Button", () => {
  const r = transform(
    wrap(
      `<button ref={opener} type="button" className="ws-button" aria-label={t("n")} data-case="a" disabled={busy}>{t("k")}</button>`,
    ),
  );
  assert.match(r.output, /<Button label=\{t\("k"\)\} ariaLabel=\{t\("n"\)\} ref=\{opener\} data-case="a" disabled=\{busy\} \/>/);
  const saving = transform(
    wrap(`<button type="button" className="ws-button" aria-disabled={saving || undefined}>{t("k")}</button>`),
  );
  assert.match(saving.output, /<Button label=\{t\("k"\)\} disabled=\{saving\} \/>/);
});

test("DS-24@ui-base FR 2: a button without type inside a form becomes type=\"submit\", outside a form it keeps the default", () => {
  const inForm = transform(
    `import { Icon } from "@willowsum/ui";\nexport const X = () => (\n  <form onSubmit={f}>\n    <div><button className="ws-button ws-button-primary">{t("save")}</button></div>\n  </form>\n);\n`,
  );
  assert.match(inForm.output, /<Button label=\{t\("save"\)\} variant="primary" type="submit" \/>/);
  const outside = transform(wrap(`<button className="ws-button">{t("save")}</button>`));
  assert.match(outside.output, /<Button label=\{t\("save"\)\} \/>/);
  assert.doesNotMatch(outside.output, /submit/);
  const explicit = transform(
    `import { Icon } from "@willowsum/ui";\nexport const X = () => (\n  <form>\n    <button type="button" className="ws-button">{t("a")}</button>\n  </form>\n);\n`,
  );
  assert.doesNotMatch(explicit.output, /submit/);
});

test("DS-24@ui-base FR 2: a bare aria-pressed (and aria-expanded) maps to {true}, never to undefined", () => {
  const r = transform(
    wrap(
      `<button type="button" className="ws-icon-button" aria-label="n" aria-pressed><Icon name="eye" size={16} /></button>`,
    ),
  );
  assert.match(r.output, /pressed=\{true\}/);
  assert.doesNotMatch(r.output, /undefined/);
  const expanded = transform(
    wrap(
      `<button type="button" className="ws-icon-button" aria-label="n" aria-expanded aria-controls="x"><Icon name="eye" size={16} /></button>`,
    ),
  );
  assert.match(expanded.output, /expanded=\{true\}/);
});

test("DS-24@ui-base FR 2: an icon button with a 20 px icon or a plan-name icon is skipped; a mouse-down handler and ref are kept", () => {
  const icon = (size, name = "close") =>
    wrap(`<button type="button" className="ws-icon-button" aria-label="n"><Icon name="${name}" size={${size}} /></button>`);
  assert.match(transform(icon(20)).skipped[0].reason, /20/);
  assert.match(transform(icon(16, "plus")).skipped[0].reason, /plan-name/);
  const down = transform(
    wrap(
      `<button ref={r} type="button" className="ws-icon-button" aria-label="n" onMouseDown={f} data-x="1"><Icon name="close" size={16} /></button>`,
    ),
  );
  assert.match(down.output, /onMouseDown=\{f\} ref=\{r\} data-x="1"/);
});

test("DS-24@ui-base FR 2: Icon is dropped from the import only when nothing else uses it", () => {
  const used = transform(wrap(`<button type="button" className="ws-button">{t("k")}</button><Icon name="x" />`));
  assert.match(used.output, /import \{ Button, Icon \}/);
  const unused = transform(wrap(`<button type="button" className="ws-button">{t("k")}</button>`));
  assert.doesNotMatch(unused.output, /Icon/);
});

test("DS-24@ui-base FR 2: a button already inside a Tooltip is not wrapped twice", () => {
  const src = wrap(
    `<Tooltip text="n"><button type="button" className="ws-icon-button" aria-label="n"><Icon name="close" size={16} /></button></Tooltip>`,
  );
  assert.equal(transform(src).output, src);
});
