import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_DESIGN, DESIGN_ATTRIBUTE, DESIGN_QUERY_PARAM, DESIGNS } from "@willowsum/ui";

/**
 * Release ds, row B2, criterion «галерея і знімки для обох»: the app opens in a given design version for screenshots.
 * `public/theme-init.js` (a blocking script in <head>, before the first paint) copies `?design=` onto the root.
 */
describe("B2 criterion «галерея і знімки для обох»: theme-init.js opens the app in a design version", () => {
  const script = readFileSync(join(process.cwd(), "public", "theme-init.js"), "utf8");
  const run = (search: string) => {
    window.history.replaceState(null, "", `/${search}#/gallery/tokens`);
    new Function(script)();
  };

  const html = readFileSync(join(process.cwd(), "index.html"), "utf8");
  const root = () => new DOMParser().parseFromString(html, "text/html").documentElement;

  // The attribute is in the markup, so the default draws from the first paint even when the script cannot run.
  it("B2: index.html carries the default version on the root element", () => {
    expect(root().getAttribute(DESIGN_ATTRIBUTE)).toBe(DEFAULT_DESIGN);
  });

  beforeEach(() => document.documentElement.setAttribute(DESIGN_ATTRIBUTE, DEFAULT_DESIGN));

  afterEach(() => {
    document.documentElement.removeAttribute(DESIGN_ATTRIBUTE);
    window.history.replaceState(null, "", "/");
  });

  it("B2: uses the ui package's parameter, attribute and version names", () => {
    expect(script).toContain(`.get("${DESIGN_QUERY_PARAM}")`);
    expect(script).toContain(`setAttribute("${DESIGN_ATTRIBUTE}"`);
    for (const design of DESIGNS) expect(script).toContain(`d === "${design}"`);
  });

  it("B2: ?design=v1 and ?design=v2 put that version on the root element", () => {
    for (const design of DESIGNS) {
      run(`?${DESIGN_QUERY_PARAM}=${design}`);
      expect(document.documentElement.getAttribute(DESIGN_ATTRIBUTE)).toBe(design);
    }
  });

  it("B2: without the parameter, or with an unknown value, the root keeps the default version", () => {
    for (const search of ["", "?design=v3", `?design=${encodeURIComponent('v2" onload="x')}`, "?other=v2"]) {
      run(search);
      expect(document.documentElement.getAttribute(DESIGN_ATTRIBUTE), search).toBe(DEFAULT_DESIGN);
    }
  });

  it("B2: blocked storage or no URLSearchParams keeps the default version", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.stubGlobal("URLSearchParams", undefined);
    new Function(script)();
    expect(document.documentElement.getAttribute(DESIGN_ATTRIBUTE)).toBe(DEFAULT_DESIGN);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("B2: the choice is not stored — nothing is written to storage", () => {
    localStorage.clear();
    run("?design=v2");
    expect(localStorage.length).toBe(0);
  });
});
