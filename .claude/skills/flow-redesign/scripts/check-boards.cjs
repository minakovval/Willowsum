// Render check for canvas boards (.dc.html) at 1280 px.
// Usage (any folder): node .claude/skills/flow-redesign/scripts/check-boards.cjs <boards dir> <screenshots dir> <Board.dc.html> [...]
// Per board: the content height (compare with the board's "h" in canvas.json; for an interactive board every <sc-if>
// branch is shown at once, so the height is an upper bound) and up to 8 elements whose content overflows (cut text in
// cells, buttons and controls that do not fit). Writes a full-page screenshot per board. Exit code 1 when anything
// overflows, 2 on a usage or setup error.
// The canvas runtime ignores <colgroup>, so it is stripped here too: set column widths on the first row instead.
// Fonts come from the system, so text widths can differ slightly from claude.ai: look at the screenshots as well.
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

function loadPlaywright() {
  // PW_HOME, the current folder, this checkout's root, the main checkout, then /opt/node-tools (cloud sessions).
  let main = null; // a worktree has no node_modules: use the main checkout's
  try {
    const common = require('child_process').execSync('git rev-parse --path-format=absolute --git-common-dir',
      { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    main = path.dirname(common);
  } catch {}
  const roots = [process.env.PW_HOME, process.cwd(), path.join(process.cwd(), 'apps/web'),
    path.resolve(__dirname, '../../../..'), main, '/opt/node-tools'].filter(Boolean);
  for (const r of roots) {
    try { return createRequire(path.join(r, 'package.json'))('playwright'); } catch {}
    try {
      const pnpm = path.join(r, 'node_modules/.pnpm');
      const dir = fs.readdirSync(pnpm).find((d) => d.startsWith('playwright@'));
      if (dir) return require(path.join(pnpm, dir, 'node_modules/playwright'));
    } catch {}
  }
  console.error('Playwright not found. Install the repo dependencies, or set PW_HOME to a folder whose node_modules has playwright (e.g. the main checkout).');
  process.exit(2);
}

const [dir, out, ...files] = process.argv.slice(2);
if (!dir || !out || files.length === 0) {
  console.error('usage: check-boards.cjs <boards dir> <screenshots dir> <Board.dc.html> [...]');
  process.exit(2);
}
fs.mkdirSync(out, { recursive: true });
const { chromium } = loadPlaywright();

(async () => {
  let browser;
  try { browser = await chromium.launch(); } catch { browser = await chromium.launch({ channel: 'chrome' }); }
  const page = await browser.newPage({ viewport: { width: 1280, height: 1040 } });
  // Offline run: the boards link web fonts; abort every http(s) request.
  await page.route(/^https?:/, (r) => r.abort());
  let bad = 0;
  for (const f of files) {
    let s;
    try { s = fs.readFileSync(path.join(dir, f), 'utf8'); } catch (e) {
      console.error(`cannot read board ${path.join(dir, f)}: ${e.code || e.message}`);
      await browser.close();
      process.exit(2);
    }
    s = s.replace(/<script[^>]*support\.js[^>]*><\/script>/g, '')
      .replace(/<script[^>]*(?:x-dc|data-dc-script)[^>]*>[\s\S]*?<\/script>/g, '')
      .replace(/<\/?x-dc[^>]*>/g, '').replace(/<\/?helmet>/g, '')
      .replace(/<\/?sc-if[^>]*>/g, '').replace(/\{\{[^}]*\}\}/g, '—')
      .replace(/<colgroup\b[^>]*>[\s\S]*?<\/colgroup>/gi, '');
    await page.setContent(s);
    await page.waitForTimeout(150);
    const over = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => {
      if (e.matches('.sr, .sr-only, [class*="visually-hidden"]')) return false;
      if (e.scrollWidth <= e.clientWidth + 1) return false;
      const cs = getComputedStyle(e);
      const control = /^(TD|TH|BUTTON|INPUT|SELECT|LABEL)$/.test(e.tagName) || e.getAttribute('role') === 'button'
        || /\bbtn/.test(e.className);
      return cs.overflow !== 'visible' || cs.textOverflow === 'ellipsis' || control;
    }).map((e) => `${e.tagName}.${e.className}: ${e.textContent.trim().slice(0, 50)}`).slice(0, 8));
    const h = await page.evaluate(() => document.documentElement.scrollHeight);
    if (over.length) bad++;
    console.log(f, `h=${h}`, over.length ? JSON.stringify(over) : 'ok');
    await page.screenshot({ path: path.join(out, f.replace(/\.dc\.html$/, '.png')), fullPage: true });
  }
  await browser.close();
  process.exit(bad ? 1 : 0);
})();
