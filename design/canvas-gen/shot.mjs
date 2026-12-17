const { chromium } = await import(process.env.PLAYWRIGHT_INDEX ?? new URL('../../node_modules/.pnpm/playwright@1.63.0/node_modules/playwright/index.mjs', import.meta.url).href);
import fs from 'fs';
const dir = '/private/tmp/claude-501/s/781869695527/scratchpad/rd/project/';
const out = '/private/tmp/claude-501/s/781869695527/scratchpad/rd-gen/';
const b = await chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
for (const f of process.argv.slice(2)) {
  let h = fs.readFileSync(dir + f, 'utf8').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<\/?(x-dc|helmet)>/g, '');
  await p.setContent(h, { waitUntil: 'networkidle' });
  const H = await p.evaluate(() => document.querySelector('.app').scrollHeight);
  const W = await p.evaluate(() => document.documentElement.scrollWidth);
  console.log(f, 'h=', H, 'scrollW=', W);
  await p.screenshot({ path: out + f.replace('.dc.html', '.png'), fullPage: true });
}
await b.close();
