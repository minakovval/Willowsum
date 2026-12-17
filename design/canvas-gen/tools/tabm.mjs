const { chromium } = await import(process.env.PLAYWRIGHT_INDEX ?? new URL('../../../node_modules/.pnpm/playwright@1.63.0/node_modules/playwright/index.mjs', import.meta.url).href);
const b = await chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
await p.goto('file:///private/tmp/claude-501/s/781869695527/scratchpad/rd-gen/tmp.html');
await p.evaluate(() => { const L=['Категорії','План','Порівняння','Тренд']; const e0=document.querySelector('[data-mtab]'); const par=e0.parentElement; par.innerHTML=''; L.forEach((t,i)=>{const e=document.createElement('button'); e.setAttribute('data-mtab','1'); e.textContent=t; e.style.cssText='height:40px;border:0;background:none;font-size:15px;padding:0;white-space:nowrap;font-weight:500;margin-right:28px'; par.appendChild(e);}); });
console.log(await p.evaluate(() => { const els=[...document.querySelectorAll('[data-mtab]')]; const x0=els[0].offsetLeft; return JSON.stringify(els.map(e=>[e.offsetLeft-x0,e.offsetWidth])); }));
await b.close();
