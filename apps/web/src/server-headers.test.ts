// @vitest-environment node
import { readFileSync } from "node:fs";
import { webHeaders } from "../security-headers.ts";
import { versionFile } from "../vite.config.ts";

/**
 * NFR-14 FR 2–4 on the server (release cloud C5): the proxy (infra/server/Caddyfile) sends the web app with exactly the
 * headers of `security-headers.ts`, the single source. This test fails when either side changes alone. What a real Caddy
 * answers is checked on the server (release cloud CA).
 */
const caddyfile = readFileSync(new URL("../../../infra/server/Caddyfile", import.meta.url), "utf8")
  .split("\n")
  .filter((line) => !/^\s*#/.test(line))
  .join("\n");
const { appHost } = JSON.parse(
  readFileSync(new URL("../../../brand/brand.json", import.meta.url), "utf8"),
) as { appHost: string };
const snippet = /^\(web\) \{\n([\s\S]*?)\n\}$/m.exec(caddyfile)?.[1] ?? "";
const siteRe = new RegExp(`^${appHost.replaceAll(".", "\\.")} \\{\\n([\\s\\S]*)\\n\\}`, "m");
const site = siteRe.exec(caddyfile)?.[1] ?? "";

/** `Name "value"` lines: the headers every answer of a block gets, by lower-case name. */
function headersOf(block: string): Record<string, string> {
  return Object.fromEntries(
    [...block.matchAll(/^\s*(?:header )?([A-Z][A-Za-z-]+) "([^"]*)"$/gm)].map((m) => [
      m[1]!.toLowerCase(),
      m[2]!,
    ]),
  );
}

describe("NFR-14 FR 2–4: the server sends the web app with the headers of security-headers.ts", () => {
  const siteBlock = /^\theader \{\n([\s\S]*?)\n\t\}/m.exec(site)?.[1] ?? "";

  it("the page: the same headers and values, none more, none less", () => {
    expect({ ...headersOf(siteBlock), ...headersOf(snippet) }).toEqual(webHeaders("/", { https: true }));
  });

  it("a method other than GET and HEAD is answered before the file server, whose own 405 has no HSTS", () => {
    const refused = snippet.search(
      /@write not method GET HEAD\n\s*header @write Allow "GET, HEAD"\n\s*respond @write 405\n/,
    );
    expect(refused).toBeGreaterThan(-1);
    expect(refused).toBeLessThan(snippet.indexOf("file_server"));
  });

  it("caching: the page is revalidated; only an existing hashed asset is kept for a year", () => {
    const hashed =
      /@hashed \{\n\s*path_regexp (\S+)\n\s*file\n\s*\}\n\s*header @hashed Cache-Control "([^"]*)"/.exec(
        snippet,
      );
    expect(hashed).not.toBeNull();
    expect(hashed![2]).toBe(webHeaders("/assets/index-0123abcd.js", { https: true })["cache-control"]);
    const source = readFileSync(new URL("../security-headers.ts", import.meta.url), "utf8");
    expect(source).toContain(
      `const HASHED_ASSET_RE = /${hashed![1]!.replaceAll("/", "\\/").replace("[^\\/]", "[^/]")}/;`,
    );
  });

  it("the site block keeps `no-referrer` for the API and /healthz alone", () => {
    expect(siteBlock).not.toContain("Referrer-Policy");
    expect(site).toContain(
      '@backend path /v1/* /health/live /healthz\n\theader @backend >Referrer-Policy "no-referrer"',
    );
  });

  it("the build writes its version and commit next to the page (checked by the image job and by the delivery)", () => {
    const emitted: unknown[] = [];
    const plugin = versionFile();
    (plugin.generateBundle as unknown as (this: { emitFile: (file: unknown) => void }) => void).call({
      emitFile: (file) => emitted.push(file),
    });
    expect(emitted).toEqual([
      { type: "asset", fileName: "version.json", source: expect.stringContaining('"commit"') },
    ]);
  });
});
