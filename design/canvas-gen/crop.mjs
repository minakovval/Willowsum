const { chromium } = await import(process.env.PLAYWRIGHT_INDEX ?? new URL('../../node_modules/.pnpm/playwright@1.63.0/node_modules/playwright/index.mjs', import.meta.url).href);
const b = await chromium.launch({ channel: 'chrome' }); const p = await b.newPage({ viewport: { width: 1280, height: 420 } });
await p.goto('file://' + process.argv[2]); await p.screenshot({ path: process.argv[3], clip: { x: 0, y: 0, width: 1280, height: 400 } }); await b.close();
