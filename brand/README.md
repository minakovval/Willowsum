# Brand source (DS-02)

The product name, address, sender and mark are changed here, then one command: `node tools/brand/index.mjs`
(it also rebuilds `tokens.css` and `design-system/tokens.json`; `--check` lists stale files and changes nothing).
Never edit a generated file.

- `brand.json`: `name`, `workingName`, `appHost`, `senderName`, `icon` (background colour, corner radius and the two mark
  sizes of the app icon; the radius is in units of a 64 × 64 icon; a scale is the share of the icon the mark canvas takes:
  `markScale` in the rounded icon, which is also the browser tab icon, `fullBleedScale` in the full-bleed home-screen icon).
- `mark-light.svg`, `mark-dark.svg`: the same shapes (square `viewBox`, `path`, `g`, `transform`, `fill`) in the
  colours of each theme. The app icon uses the dark colours.
- `mark-mono.svg` (optional): the one-colour mark; without it every shape takes the first light colour.
- `generated.lock.json`: written by the command (hashes of the PNG files).

The command writes the name into the web app, letters, alerts and the placeholder page, and the address (`appHost`)
into `infra/`: the proxy site, `deploy`, `setup.sh`, the edge `app_host` and one output description.
It does **not** change DNS, certificates, Cloudflare, the mail domain, `WS_MAIL_FROM` on the server, letters already
sent, the texts of `docs/ops/`, the budget alert in `infra/start-owner/limits.tf`, or technical names (packages,
`/opt/willowsum`, database, services). `senderName` is the agreed sender name; no code reads it, the server sends with
the name in `WS_MAIL_FROM`.

A new address: 1) the domain is ready first (DNS points to the server, mail domain verified); 2) set `appHost`;
3) run the command; 4) merge; 5) deploy (the owner runs `setup.sh` again for the proxy; `WS_MAIL_FROM` and
`WS_WEB_ORIGIN`, `WS_ALLOWED_ORIGINS` in the server's configuration are changed by hand).
