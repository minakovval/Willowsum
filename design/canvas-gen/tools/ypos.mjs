const { chromium } = await import(process.env.PLAYWRIGHT_INDEX ?? new URL('../../../node_modules/.pnpm/playwright@1.63.0/node_modules/playwright/index.mjs', import.meta.url).href);
const b = await chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
await p.goto('file:///private/tmp/claude-501/s/781869695527/scratchpad/rd-gen/tmp.html');
for (const t of process.argv.slice(2)) { const bb = await p.getByText(t, { exact: true }).first().boundingBox(); console.log(t, Math.round(bb.y)); }
await b.close();
