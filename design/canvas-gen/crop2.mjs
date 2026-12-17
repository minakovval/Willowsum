import { chromium } from '/Users/valentynminakov/Willowsum/node_modules/.pnpm/playwright@1.63.0/node_modules/playwright/index.mjs';
const b = await chromium.launch({ channel: 'chrome' }); const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
await p.goto('file://' + process.argv[2]); await p.screenshot({ path: process.argv[3], clip: { x: 0, y: 200, width: 1280, height: 680 } }); await b.close();
