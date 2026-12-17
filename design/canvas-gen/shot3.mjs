const { chromium } = await import(process.env.PLAYWRIGHT_INDEX ?? new URL('../../node_modules/.pnpm/playwright@1.63.0/node_modules/playwright/index.mjs', import.meta.url).href);
import fs from 'fs';
const dir = '/private/tmp/claude-501/s/781869695527/scratchpad/rd/project/';
const out = '/private/tmp/claude-501/s/781869695527/scratchpad/rd-gen/';
const b = await chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
for (const f of process.argv.slice(2)) {
  let h = fs.readFileSync(dir + f, 'utf8').replace(/<script[\s\S]*?<\/script>/g, '').replaceAll('/_blob/4e71efc624b887661f410068d2a9b706','file:///private/tmp/claude-501/s/781869695527/scratchpad/unsplash-dl/cover-home.jpg').replaceAll('/_blob/c6f6b0c83342ebe1a1e0d14f9841ecdd','file:///private/tmp/claude-501/s/781869695527/scratchpad/unsplash-dl/goal-mountains.jpg').replaceAll('/_blob/5323d9d66dc320fc705f0af69cfb7ee3','file:///private/tmp/claude-501/s/781869695527/scratchpad/unsplash-dl/goal-laptop.jpg').replaceAll('/_blob/0df1430b42b2fc090a386af3c826fee0','file:///private/tmp/claude-501/s/781869695527/scratchpad/unsplash-dl/goal-savings.jpg').replace(/<\/?(x-dc|helmet)>/g, '');
  fs.writeFileSync(out+'tmp.html', h); await p.goto('file://'+out+'tmp.html', { waitUntil: 'networkidle' });
  const H = await p.evaluate(() => document.querySelector('.app').scrollHeight);
  const W = await p.evaluate(() => document.documentElement.scrollWidth);
  console.log(f, 'h=', H, 'scrollW=', W);
  await p.screenshot({ path: out + f.replace('.dc.html', '.png'), fullPage: true });
}
await b.close();
