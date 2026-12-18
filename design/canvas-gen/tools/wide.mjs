const { chromium } = await import(process.env.PLAYWRIGHT_INDEX ?? new URL('../../../node_modules/.pnpm/playwright@1.63.0/node_modules/playwright/index.mjs', import.meta.url).href);
const b = await chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
await p.goto('file:///private/tmp/claude-501/s/781869695527/scratchpad/rd-gen/tmp.html');
console.log(await p.evaluate(() => [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > 1281).slice(0, 8).map(e => e.tagName + ' ' + Math.round(e.getBoundingClientRect().right) + ' ' + (e.textContent||'').slice(0,40))));
await b.close();
