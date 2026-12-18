const { chromium } = await import(process.env.PLAYWRIGHT_INDEX ?? new URL('../../node_modules/.pnpm/playwright@1.63.0/node_modules/playwright/index.mjs', import.meta.url).href);
import fs from 'fs';
const D='/private/tmp/claude-501/s/781869695527/scratchpad/unsplash-dl/'; const fl=fs.readdirSync(D).filter(f=>f.endsWith('.jpg')).sort();
const h='<body style="margin:0;background:#222;display:flex;flex-wrap:wrap;gap:6px;padding:6px;font:14px sans-serif;color:#fff">'+fl.map(f=>'<div><img src="data:image/jpeg;base64,'+fs.readFileSync(D+f).toString('base64')+'" style="width:300px;height:190px;object-fit:cover;display:block">'+f+'</div>').join('')+'</body>';
const b=await chromium.launch({channel:'chrome'}); const p=await b.newPage({viewport:{width:1240,height:900}}); await p.setContent(h); await p.screenshot({path:D+'../rd-gen/sheet.png',fullPage:true}); await b.close();
