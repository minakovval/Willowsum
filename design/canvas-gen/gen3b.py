#!/usr/bin/env python3
# Attempt 3: app-like budget screen in the visual language of Revolut / MyAssets / Resend apps.
import os
OUT = "/private/tmp/claude-501/s/781869695527/scratchpad/rd/project"
NB = " "; MI = "−"

def eur(n, sign=""):
    s = f"{abs(n):,}".replace(",", NB) + NB + "€"
    return (MI if n < 0 else sign) + s

I = {
 "cart": '<circle cx="8" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2.5 3h2.2l2.4 11.2a1.8 1.8 0 0 0 1.8 1.4h8.6a1.8 1.8 0 0 0 1.8-1.4L21 7H5.6"/>',
 "cup": '<path d="M17 8h1a3.5 3.5 0 0 1 0 7h-1"/><path d="M3 8h14v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"/>',
 "bus": '<rect x="4" y="3" width="16" height="14" rx="3"/><path d="M4 11h16"/><circle cx="8" cy="20" r="1.4"/><circle cx="16" cy="20" r="1.4"/>',
 "home": '<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9v12h13V9"/>',
 "kid": '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5s1.3 1.8 3.5 1.8 3.5-1.8 3.5-1.8"/><path d="M9 9.5h.01M15 9.5h.01"/>',
 "heart": '<path d="M19.5 13.5c1.5-1.5 2.5-3 2.5-5A5 5 0 0 0 17 3.5c-1.8 0-3.2.8-5 2.6C10.2 4.3 8.8 3.5 7 3.5a5 5 0 0 0-5 5c0 2 1 3.5 2.5 5L12 21Z"/>',
 "star": '<path d="m12 3 2.8 5.8 6.2.9-4.5 4.3 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.7l6.2-.9Z"/>',
 "plus": '<path d="M12 5v14M5 12h14"/>',
 "move": '<path d="M7 4 3 8l4 4"/><path d="M3 8h14"/><path d="m17 20 4-4-4-4"/><path d="M21 16H7"/>',
 "sliders": '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
 "dots": '<path d="M5 12h.01M12 12h.01M19 12h.01"/>',
 "chev": '<path d="m9 18 6-6-6-6"/>',
 "down": '<path d="m6 9 6 6 6-6"/>',
 "wifi": '<path d="M5 12.5a10 10 0 0 1 14 0"/><path d="M8.5 16a5 5 0 0 1 7 0"/><path d="M12 19.5h.01"/>',
 "dumb": '<path d="M6.5 6.5v11M17.5 6.5v11M3 9.5v5M21 9.5v5M6.5 12h11"/>',
 "car": '<path d="M5 16V11l2-5h10l2 5v5"/><path d="M3 16h18v3H3z"/>',
 "search": '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
 # nav
 "tx": '<path d="M7 4 3 8l4 4"/><path d="M3 8h14"/><path d="m17 20 4-4-4-4"/><path d="M21 16H7"/>',
 "acc": '<path d="M3 10h18L12 4Z"/><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18"/>',
 "bud": '<rect x="3" y="6" width="18" height="14" rx="3"/><path d="M3 10h18"/>',
 "goal": '<path d="M5 21V4"/><path d="M5 4h12l-2 4 2 4H5"/>',
 "rec": '<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12"/><path d="m7 22-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>',
 "debt": '<circle cx="12" cy="12" r="9"/><path d="M9 15 15 9"/>',
}
def svg(k, s=18, sw=1.8):
    return f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{I[k]}</svg>'

CATS = [("Дім", "home", "#3D7BFF", 1180, 1300), ("Продукти", "cart", "#2FB36D", 612, 800), ("Діти", "kid", "#FF8A3D", 310, 400),
        ("Кафе і ресторани", "cup", "#FF5C7A", 284, 250), ("Транспорт", "bus", "#14A9C4", 96, 150), ("Розваги", "star", "#8E6BFF", 92, 150),
        ("Здоров'я", "heart", "#E6475B", 64, 120)]
GOALS = [("Відпустка в Карпатах", 1240, 2000, "1 черв. 2027 р.", "/_blob/c6f6b0c83342ebe1a1e0d14f9841ecdd"),
         ("Новий ноутбук", 640, 1600, "1 бер. 2027 р.", "/_blob/5323d9d66dc320fc705f0af69cfb7ee3"),
         ("Подушка безпеки", 5200, 9000, "без строку", "/_blob/0df1430b42b2fc090a386af3c826fee0")]
REC = [("Інтернет", "wifi", 25, "20 груд. 2026 р."), ("Спортзал", "dumb", 45, "22 груд. 2026 р."), ("Страхування авто", "car", 130, "28 груд. 2026 р.")]

THEMES = {
 "dark": dict(bg="#000000", side="#000000", card="#141416", card2="#1C1C1F", line="rgba(255,255,255,.07)", ink="#F4F4F5", mut="#8C8C93",
              btn="#232327", btnInk="#F4F4F5", primary="#F4F4F5", onPrimary="#000", track="rgba(255,255,255,.10)", over="#FF5A5F", navOn="#1C1C1F",
              iconAlpha="26", overlay="linear-gradient(180deg,rgba(0,0,0,.30) 0%,rgba(0,0,0,.42) 50%,rgba(0,0,0,.85) 100%)", name="темна"),
 "light": dict(bg="#F2F2F4", side="#F2F2F4", card="#FFFFFF", card2="#F2F2F4", line="rgba(0,0,0,.06)", ink="#0B0B0C", mut="#6E6E76",
              btn="#FFFFFF", btnInk="#0B0B0C", primary="#0B0B0C", onPrimary="#fff", track="#ECECEF", over="#E5484D", navOn="#FFFFFF",
              iconAlpha="1F", overlay="linear-gradient(180deg,rgba(0,0,0,.25) 0%,rgba(0,0,0,.38) 50%,rgba(0,0,0,.70) 100%)", name="світла"),
}

def board(t):
    T = THEMES[t]
    css = f"""body{{margin:0}} *{{box-sizing:border-box}}
.app{{font-family:Inter,system-ui,sans-serif;color:{T['ink']};background:{T['bg']};display:flex;flex-wrap:wrap;min-height:100%;font-feature-settings:'tnum' 1,'cv11' 1}}
.num{{font-family:'Inter Tight',Inter,sans-serif;font-feature-settings:'tnum' 1}}
.nav{{display:flex;align-items:center;gap:10px;height:36px;padding:0 10px;border-radius:10px;color:{T['mut']};font-size:14px;font-weight:500;text-decoration:none}}
.nav.on{{background:{T['navOn']};color:{T['ink']}}}
.box{{background:{T['card']};border-radius:24px}}
.row{{display:flex;align-items:center;gap:14px;padding:12px 20px}}
.ico{{width:40px;height:40px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex:0 0 40px}}
.sub{{font-size:13px;color:{T['mut']}}}
.act{{display:flex;flex-direction:column;align-items:center;gap:8px;font-size:13px;font-weight:500;color:{T['ink']};text-decoration:none;width:120px;white-space:nowrap}}
.act span{{width:48px;height:48px;border-radius:50%;background:{T['btn']};display:flex;align-items:center;justify-content:center}}
.see{{display:block;text-align:center;padding:14px 0 16px;font-size:14px;font-weight:500;color:{T['ink']};text-decoration:none}}"""
    navs = [("Огляд", "bud", 0), ("Транзакції", "tx", 0), ("Рахунки", "acc", 0), ("Бюджет", "bud", 1), ("Цілі", "goal", 0), ("Регулярні платежі", "rec", 0), ("Борги", "debt", 0)]
    nav = "".join(f'<a class="nav{" on" if on else ""}" href="#">{svg(ic,17)}{n}</a>' for n, ic, on in navs)
    side = f'''<aside style="flex:0 0 224px;padding:22px 14px;display:flex;flex-direction:column;gap:2px;background:{T['side']}">
<div style="display:flex;align-items:center;gap:10px;padding:0 10px 20px;font-weight:600;font-size:16px"><span style="width:26px;height:26px;border-radius:8px;background:{T['ink']};color:{T['bg']};display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700">W</span>Willowsum</div>
<a href="#" style="display:flex;align-items:center;justify-content:center;gap:6px;height:38px;border-radius:999px;background:{T['primary']};color:{T['onPrimary']};font-size:14px;font-weight:600;text-decoration:none;margin-bottom:18px">{svg("plus",15,2.2)}Додати</a>
{nav}
<div style="margin-top:auto;display:flex;align-items:center;gap:10px;padding:10px"><span style="width:32px;height:32px;border-radius:50%;background:{T['card']};display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:600">В</span><div style="font-size:14px;font-weight:500">Власник<div class="sub" style="font-size:12px">Простір «Дім»</div></div></div></aside>'''

    tabs = "".join(f'<a href="#" style="text-decoration:none;font-size:14px;font-weight:500;padding:7px 14px;border-radius:999px;{"background:"+T["card"]+";color:"+T["ink"] if i==0 else "color:"+T["mut"]}">{n}</a>' for i, n in enumerate(["Бюджет", "План", "Порівняння", "Тренд", "Грошовий потік"]))
    top = f'''<header style="display:flex;align-items:center;justify-content:space-between;gap:16px">
<div style="display:flex;align-items:center;gap:18px"><h1 style="margin:0;font-size:22px;font-weight:600;letter-spacing:-.01em">Бюджет</h1><nav style="display:flex;gap:2px">{tabs}</nav></div>
<button type="button" style="display:flex;align-items:center;gap:6px;height:36px;padding:0 14px;border-radius:999px;border:0;background:{T['card']};color:{T['ink']};font:500 14px Inter,sans-serif">Грудень 2026 {svg("down",15)}</button></header>'''

    hero = f'''<section style="position:relative;height:250px;border-radius:28px;overflow:hidden">
<img src="/_blob/4e71efc624b887661f410068d2a9b706" alt="Вітальня простору «Дім»" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:50% 55%">
<div style="position:absolute;inset:0;background:{T['overlay']};pointer-events:none"></div>
<div style="position:absolute;inset:0;background:radial-gradient(38% 55% at 50% 45%,rgba(0,0,0,.42) 0%,rgba(0,0,0,0) 100%);pointer-events:none"></div>
<div style="position:absolute;left:0;right:0;top:52px;display:flex;flex-direction:column;align-items:center;color:#fff;text-align:center;text-shadow:0 1px 12px rgba(0,0,0,.35)">
<div style="font-size:14px;font-weight:500;opacity:.88">Можна витратити до кінця грудня</div>
<div class="num" style="font-size:72px;line-height:80px;font-weight:500;letter-spacing:-.035em;margin-top:4px">3{NB}802<span style="font-size:40px;letter-spacing:-.02em">{NB}€</span></div>
<span style="margin-top:10px;font-size:13px;font-weight:600;padding:7px 14px;border-radius:999px;background:rgba(255,255,255,.18);backdrop-filter:blur(14px)">190{NB}€ на день · ще 20 днів</span></div>
</section>'''

    acts = "".join(f'<a class="act" href="#"><span style="{st}">{svg(ic,20,2)}</span>{n}</a>' for n, ic, st in [("Додати витрату", "plus", f"background:{T['primary']};color:{T['onPrimary']}"), ("Перенести ліміт", "move", ""), ("Ліміти", "sliders", ""), ("Ще", "dots", "")])
    actions = f'<div style="display:flex;justify-content:center;gap:8px;margin-top:-4px">{acts}</div>'
    attn = f'''<div class="box" style="display:flex;align-items:center;gap:14px;padding:14px 20px;box-shadow:inset 0 0 0 1px {T['over']}55">
<span class="ico" style="width:36px;height:36px;flex-basis:36px;background:{T['over']}22;color:{T['over']}">{svg("cup",18)}</span>
<div style="flex:1;font-size:15px;font-weight:500">Кафе і ресторани перевищили ліміт на {eur(34)}<div class="sub">Можна перенести з «Транспорту»: там залишилось {eur(54)}</div></div>
<a href="#" style="text-decoration:none;font-size:14px;font-weight:600;padding:9px 16px;border-radius:999px;background:{T['primary']};color:{T['onPrimary']}">Перенести {eur(34)}</a></div>'''

    rows = []
    for n, ic, c, s, l in sorted(CATS, key=lambda x: -x[3]/x[4]):
        left = l - s; pct = min(100, round(s / l * 100)); over = s > l
        sub = f'витрачено {eur(s)} з {eur(l)}'
        warn = pct >= 90 and not over
        barc = T['over'] if over else ('#F5A524' if warn else T['mut'])
        rem = f'{MI}{eur(-left)}' if False else eur(left)
        rows.append(f'''<div class="row" style="border-top:1px solid {T['line']}">
<span class="ico" style="background:{c}{T['iconAlpha']};color:{c}">{svg(ic,19)}</span>
<div style="flex:1;min-width:0"><div style="display:flex;justify-content:space-between;gap:12px;font-size:15px;font-weight:500"><span>{n}</span><span class="num" style="font-weight:600;{('color:'+T['over']) if over else ''}">{eur(left)}</span></div>
<div style="display:flex;align-items:center;gap:12px;margin-top:6px"><div style="flex:1;height:4px;border-radius:4px;background:{T['track']}"><div style="height:4px;border-radius:4px;width:{pct}%;background:{barc}"></div></div>
<span class="sub" style="flex:0 0 200px;text-align:right">{sub}</span></div></div></div>''')
    cats = f'''<section class="box" style="flex:1.55;min-width:0">
<div style="display:flex;align-items:baseline;justify-content:space-between;padding:20px 20px 10px"><div style="font-size:17px;font-weight:600">Категорії</div><div class="sub">залишилось <span class="num" style="color:{T['ink']};font-weight:600">{eur(532)}</span> з {eur(3170)}</div></div>
{"".join(rows)}
<a class="see" href="#" style="border-top:1px solid {T['line']}">Усі категорії</a></section>'''

    def tile(label, val, sub, bar=None):
        b = f'<div style="height:4px;border-radius:4px;background:{T["track"]};margin-top:14px"><div style="height:4px;border-radius:4px;width:{bar}%;background:{T["ink"]}"></div></div>' if bar else ""
        return f'<div class="box" style="flex:1;padding:18px 20px"><div class="sub" style="font-weight:500">{label}</div><div class="num" style="font-size:22px;font-weight:500;letter-spacing:-.02em;margin-top:6px">{val}</div><div class="sub" style="margin-top:2px">{sub}</div>{b}</div>'
    tiles = f'<div style="display:flex;gap:14px">{tile("Дохід", eur(3900), "з " + eur(6640) + " плану", 59)}{tile("Регулярні платежі", eur(-200), "ще 3 до кінця місяця")}</div>'

    grows = "".join(f'''<div class="row" style="border-top:1px solid {T['line']}">
<img src="{g}" alt="{n}" style="width:52px;height:52px;border-radius:14px;flex:0 0 52px;object-fit:cover">
<div style="flex:1;min-width:0"><div style="display:flex;justify-content:space-between;font-size:15px;font-weight:500"><span>{n}</span><span class="num sub" style="font-size:14px">{round(a/t*100)}%</span></div>
<div class="sub" style="margin-top:2px">{eur(a)} з {eur(t)} · {d}</div>
<div style="height:4px;border-radius:4px;background:{T['track']};margin-top:8px"><div style="height:4px;border-radius:4px;width:{round(a/t*100)}%;background:{T['ink']}"></div></div></div></div>''' for n, a, t, d, g in GOALS)
    goals = f'''<section class="box"><div style="display:flex;justify-content:space-between;align-items:center;padding:18px 20px 10px"><div style="font-size:17px;font-weight:600">Цілі</div><span class="sub">{svg("chev",16)}</span></div>{grows}</section>'''

    rrows = "".join(f'''<div class="row" style="border-top:1px solid {T['line']};padding-top:10px;padding-bottom:10px"><span class="ico" style="width:36px;height:36px;flex-basis:36px;background:{T['card2']};color:{T['ink']}">{svg(ic,17)}</span>
<div style="flex:1;font-size:14px;font-weight:500">{n}<div class="sub">{d}</div></div><span class="num" style="font-size:14px;font-weight:500">{eur(-a)}</span></div>''' for n, ic, a, d in REC)
    recs = f'<section class="box"><div style="padding:18px 20px 10px;font-size:17px;font-weight:600">Найближчі платежі</div>{rrows}</section>'

    body = f'''<div class="app">{side}
<main style="flex:999 1 560px;min-width:0;padding:22px 28px 32px;display:flex;flex-direction:column;gap:20px">
{top}{hero}{actions}{attn}
<div style="display:flex;gap:16px;align-items:flex-start;flex-wrap:wrap">{cats}
<div style="flex:1;min-width:320px;display:flex;flex-direction:column;gap:14px">{tiles}{goals}{recs}</div></div>
</main></div>'''
    return f'''<!doctype html>
<html lang="uk">
<head>
<meta charset="utf-8">
<title>Спроба 3 · варіант Б · Бюджет · {T['name']}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&amp;family=Inter+Tight:wght@500;600&amp;display=swap">
<style>{css}</style>
</helmet>
{body}
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":1280,"height":1180}}}}'>
class Component extends DCLogic {{
renderVals() {{ return {{}}; }}
}}
</script>
</body>
</html>
'''

for t, f in [("dark", "Try3BDark.dc.html"), ("light", "Try3BLight.dc.html")]:
    open(os.path.join(OUT, f), "w").write(board(t))
print("ok")
