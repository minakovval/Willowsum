const { chromium } = await import(process.env.PLAYWRIGHT_INDEX ?? new URL('../../../node_modules/.pnpm/playwright@1.63.0/node_modules/playwright/index.mjs', import.meta.url).href);
const [re, h] = [process.argv[2], +process.argv[3]];
const b = await chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
await p.goto('file:///private/tmp/claude-501/s/781869695527/scratchpad/rd-gen/tmp.html');
const bb = await p.locator(process.argv[4]||'span', { hasText: new RegExp(re) }).first().boundingBox();
await p.screenshot({ path: '/private/tmp/claude-501/s/228548350705/scratchpad/clip.png', fullPage: true, clip: { x: 0, y: bb.y - 30, width: 1280, height: h } });
await b.close();
