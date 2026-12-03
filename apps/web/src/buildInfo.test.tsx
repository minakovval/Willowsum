import { render, screen } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { webBuildInfo } from "../build-info.ts";
import { App } from "./App.tsx";
import { BUILD_INFO, shortCommit } from "./buildInfo.ts";
import { resetNavigationSession } from "./routing/session.ts";

/**
 * Owner decision 2026-12-03 (docs/decisions/log/2026-12-03-owner-versioning-and-waves.md): the version and the
 * commit of the build in the web app's footer, from WS_VERSION / WS_COMMIT of the build, else package.json and «dev».
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(join(here, file), "utf8");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const rootVersion = (JSON.parse(read("../../../package.json")) as { version: string }).version;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  localStorage.clear();
  sessionStorage.clear();
  resetNavigationSession();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("owner decision 2026-12-03: version and commit in the web app's footer", () => {
  it("every app page ends with «Версія … · коміт …» (uk)", () => {
    window.history.replaceState(null, "", "/#/");
    render(<App />);
    const footer = document.querySelector("footer.app-build");
    expect(footer?.textContent).toBe(`Версія ${rootVersion} · коміт dev`);
    expect(footer?.closest("main")).not.toBeNull();
  });

  it("the same footer in English: «Version … · commit …»", () => {
    window.history.replaceState(null, "", "/?lang=en#/");
    render(<App />);
    expect(screen.getByText(`Version ${rootVersion} · commit dev`).tagName).toBe("FOOTER");
  });

  it("without WS_VERSION / WS_COMMIT the build takes package.json's version and «dev» (what the tests run with)", () => {
    expect(BUILD_INFO).toEqual({ version: rootVersion, commit: "dev" });
    expect(webBuildInfo({})).toEqual({ version: rootVersion, commit: "dev" });
    expect(webBuildInfo({ WS_VERSION: "", WS_COMMIT: "" })).toEqual({ version: rootVersion, commit: "dev" });
  });

  it("the build injects WS_VERSION and WS_COMMIT; a malformed value fails the build", () => {
    expect(webBuildInfo({ WS_VERSION: "wave-3-5-g0123456789ab", WS_COMMIT: COMMIT })).toEqual({
      version: "wave-3-5-g0123456789ab",
      commit: COMMIT,
    });
    expect(webBuildInfo({ WS_VERSION: "0.0.0-g0123456789ab" }).version).toBe("0.0.0-g0123456789ab");
    expect(() => webBuildInfo({ WS_VERSION: "<b>1</b>" })).toThrow(/WS_VERSION/);
    // There are no poc-* tags (owner, 2026-12-03).
    expect(() => webBuildInfo({ WS_VERSION: "poc-0.2" })).toThrow(/WS_VERSION/);
    expect(() => webBuildInfo({ WS_VERSION: "wave-x" })).toThrow(/WS_VERSION/);
    expect(() => webBuildInfo({ WS_COMMIT: "HEAD" })).toThrow(/WS_COMMIT/);
  });

  it("the footer shortens a full hash to 7 characters and keeps «dev»", () => {
    expect(shortCommit(COMMIT)).toBe("0123456");
    expect(shortCommit("0123abc")).toBe("0123abc");
    expect(shortCommit("dev")).toBe("dev");
  });

  it("the app never reads git: the build info is decided by Vite's define, not at runtime", () => {
    for (const file of ["../build-info.ts", "./buildInfo.ts"]) {
      const source = read(file);
      expect(source, file).not.toMatch(/child_process|execSync|rev-parse|\.git\b/);
    }
    expect(read("../vite.config.ts")).toMatch(
      /define: \{ __WS_BUILD__: JSON\.stringify\(webBuildInfo\(process\.env\)\) \}/,
    );
  });
});
