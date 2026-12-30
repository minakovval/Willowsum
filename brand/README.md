# Brand source (DS-02)

The product name, address, sender and mark are changed here, then one command: `node tools/brand/index.mjs`
(it also rebuilds `tokens.css` and `design-system/tokens.json`; `--check` lists stale files and changes nothing).
Never edit a generated file.

- `brand.json`: `name`, `workingName`, `appHost`, `senderName`, `icon` (background colour, corner radius and mark
  size of the app icon; the radius is in units of a 64 × 64 icon, `markScale` is the share of the icon the mark canvas takes).
- `mark-light.svg`, `mark-dark.svg`: the same shapes (square `viewBox`, `path`, `g`, `transform`, `fill`) in the
  colours of each theme. The app icon uses the dark colours.
- `mark-mono.svg` (optional): the one-colour mark; without it every shape takes the first light colour.
- `generated.lock.json`: written by the command (hashes of the PNG files).
