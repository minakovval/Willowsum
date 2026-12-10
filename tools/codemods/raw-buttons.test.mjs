import assert from "node:assert/strict";
import { test } from "node:test";
import { transform } from "./raw-buttons.mjs";

const wrap = (body, imp = `import { Icon } from "@willowsum/ui";`) => `${imp}\nexport const X = () => (\n  <div>\n    ${body}\n  </div>\n);\n`;

test("DS-24@PoC v2 FR 2: a secondary button becomes Button, the handler and the label stay", () => {
  const r = transform(wrap(`<button type="button" className="ws-button" onClick={retry}>{t("a.retry")}</button>`));
  assert.match(r.output, /<Button label=\{t\("a.retry"\)\} onClick=\{retry\} \/>/);
  assert.match(r.output, /import \{ Button \} from "@willowsum\/ui"/);
  assert.equal(r.skipped.length, 0);
});

test("DS-24@PoC v2 FR 2: type=submit and the primary variant are kept", () => {
  const r = transform(wrap(`<button type="submit" className="ws-button ws-button-primary">{t("a.save")}</button>`));
  assert.match(r.output, /<Button label=\{t\("a.save"\)\} variant="primary" type="submit" \/>/);
});

test("DS-24@PoC v2 FR 2: an icon button keeps its accessible name; the equal title goes to the tooltip", () => {
  const r = transform(
    wrap(
      `<button type="button" className="ws-icon-button x" aria-label={t("a.close")} title={t("a.close")} onClick={f}><Icon name="close" size={20} /></button>`,
    ),
  );
  assert.match(r.output, /<IconButton icon="close" label=\{t\("a.close"\)\} onClick=\{f\} className="x" \/>/);
  assert.match(r.output, /import \{ IconButton \} from "@willowsum\/ui"/);
});

test("DS-24@PoC v2 FR 2: a button whose attribute has no component prop is skipped with the reason, unchanged", () => {
  for (const [attrs, reason] of [
    [`type="button" className="ws-button" disabled={x}`, /attribute disabled/],
    [`type="button" className="ws-button" aria-disabled={x || undefined}`, /attribute aria-disabled/],
    [`ref={r} type="button" className="ws-button"`, /attribute ref/],
    [`type="button" className="ws-button" data-case="a"`, /attribute data-case/],
    [`type="button" className="rules-link"`, /page-specific class/],
    [`type="button" className="ws-button" aria-label="n"`, /attribute aria-label/],
  ]) {
    const src = wrap(`<button ${attrs}>{t("k")}</button>`);
    const r = transform(src);
    assert.equal(r.output, src);
    assert.match(r.skipped[0].reason, reason);
  }
});

test("DS-24@PoC v2 FR 2: an icon button with a 16 px icon, a plan-name icon or a mouse-down handler is skipped", () => {
  const icon = (size, name = "close") =>
    wrap(`<button type="button" className="ws-icon-button" aria-label="n"><Icon name="${name}" size={${size}} /></button>`);
  assert.match(transform(icon(16)).skipped[0].reason, /16/);
  assert.match(transform(icon(20, "plus")).skipped[0].reason, /plan-name/);
  const down = wrap(`<button type="button" className="ws-icon-button" aria-label="n" onMouseDown={f}><Icon name="close" size={20} /></button>`);
  assert.match(transform(down).skipped[0].reason, /onMouseDown/);
});

test("DS-24@PoC v2 FR 2: Icon is dropped from the import only when nothing else uses it", () => {
  const used = transform(wrap(`<button type="button" className="ws-button">{t("k")}</button><Icon name="x" />`));
  assert.match(used.output, /import \{ Button, Icon \}/);
  const unused = transform(wrap(`<button type="button" className="ws-button">{t("k")}</button>`));
  assert.doesNotMatch(unused.output, /Icon/);
});

test("DS-24@PoC v2 FR 2: a button already inside a Tooltip is not wrapped twice", () => {
  const src = wrap(
    `<Tooltip text="n"><button type="button" className="ws-icon-button" aria-label="n"><Icon name="close" size={20} /></button></Tooltip>`,
  );
  assert.equal(transform(src).output, src);
});
