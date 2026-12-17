const { chromium } = await import(process.env.PLAYWRIGHT_INDEX ?? new URL('../../node_modules/.pnpm/playwright@1.63.0/node_modules/playwright/index.mjs', import.meta.url).href);
import fs from 'fs';
const b64=f=>'data:image/png;base64,'+fs.readFileSync('/private/tmp/claude-501/s/781869695527/scratchpad/rd-gen/'+f).toString('base64');
const m=(x,y,n)=>'<div style="position:absolute;left:'+x+'px;top:'+y+'px;width:34px;height:34px;border-radius:50%;background:#FF3B30;color:#fff;font:700 18px sans-serif;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 3px #fff">'+n+'</div>';
const h='<body style="margin:0;background:#fff;font:600 22px sans-serif"><div style="display:flex;gap:40px;padding:20px"><div><div style="margin-bottom:10px">Було · Спроба 3</div><img src="'+b64('Try3Dark.png')+'" width=1280></div><div style="position:relative"><div style="margin-bottom:10px">Стало · варіант Б</div><img src="'+b64('Try3BDark.png')+'" width=1280>'
 +m(1230,90,1)+m(500,340,2)+m(220,440,3)+m(820,575,4)+m(220,580,5)+m(220,660,6)+m(1230,710,7)+'</div></div></body>';
const br=await chromium.launch({channel:'chrome'}); const p=await br.newPage({viewport:{width:2660,height:1300}}); await p.setContent(h); await p.screenshot({path:'/private/tmp/claude-501/s/781869695527/scratchpad/rd-gen/compare-3-vs-3b.png',fullPage:true}); await br.close();
