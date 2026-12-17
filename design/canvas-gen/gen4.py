#!/usr/bin/env python3
# Attempt 4: ten layout variants of the budget screen, one light theme, DS-23 usage colours.
import os
OUT = "/private/tmp/claude-501/s/781869695527/scratchpad/rd/project"
NB = " "; MI = "−"
COVER = "/_blob/4e71efc624b887661f410068d2a9b706"
G_MT, G_LAP, G_SAV = "/_blob/c6f6b0c83342ebe1a1e0d14f9841ecdd", "/_blob/5323d9d66dc320fc705f0af69cfb7ee3", "/_blob/0df1430b42b2fc090a386af3c826fee0"

def eur(n, sign=""):
    s = f"{abs(n):,}".replace(",", NB) + NB + "€"
    return (MI if n < 0 else sign) + s

# theme (light, from attempt 3)
BG, CARD, CARD2, LINE, INK, MUT, TRACK = "#F2F2F4", "#FFFFFF", "#F2F2F4", "rgba(0,0,0,.06)", "#0B0B0C", "#6E6E76", "#ECECEF"

# DS-23 usage scale
STOPS = [(0, "#0E7A3B"), (30, "#34A853"), (55, "#7CC242"), (75, "#C9C21A"), (95, "#FBBC05"), (100, "#FBBC05")]
OVER = ["#E3A39B", "#DE7A6F", "#E5584A", "#F2281A", "#D21C10", "#B5180C", "#94130A", "#7A0F08"]
OPT_LIMITS = 3170
def usage_color(p):
    p = max(0, min(100, p))
    for (a, ca), (b, cb) in zip(STOPS, STOPS[1:]):
        if a <= p <= b:
            t = 0 if b == a else (p - a) / (b - a)
            x = [int(ca[i:i+2], 16) for i in (1, 3, 5)]; y = [int(cb[i:i+2], 16) for i in (1, 3, 5)]
            return "#" + "".join(f"{round(x[i] + (y[i]-x[i])*t):02X}" for i in range(3))
    return STOPS[-1][1]
def over_level(amount):
    share = amount / OPT_LIMITS * 100
    for lvl, edge in enumerate([5, 10, 20, 50, 100, 200, 500], start=1):
        if share < edge: return lvl
    return 8

I = {
 "cart": '<circle cx="8" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2.5 3h2.2l2.4 11.2a1.8 1.8 0 0 0 1.8 1.4h8.6a1.8 1.8 0 0 0 1.8-1.4L21 7H5.6"/>',
 "cup": '<path d="M17 8h1a3.5 3.5 0 0 1 0 7h-1"/><path d="M3 8h14v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"/>',
 "bus": '<rect x="4" y="3" width="16" height="14" rx="3"/><path d="M4 11h16"/><circle cx="8" cy="20" r="1.4"/><circle cx="16" cy="20" r="1.4"/>',
 "home": '<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9v12h13V9"/>',
 "kid": '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5s1.3 1.8 3.5 1.8 3.5-1.8 3.5-1.8"/><path d="M9 9.5h.01M15 9.5h.01"/>',
 "heart": '<path d="M19.5 13.5c1.5-1.5 2.5-3 2.5-5A5 5 0 0 0 17 3.5c-1.8 0-3.2.8-5 2.6C10.2 4.3 8.8 3.5 7 3.5a5 5 0 0 0-5 5c0 2 1 3.5 2.5 5L12 21Z"/>',
 "star": '<path d="m12 3 2.8 5.8 6.2.9-4.5 4.3 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.7l6.2-.9Z"/>',
 "plus": '<path d="M12 5v14M5 12h14"/>', "move": '<path d="M7 4 3 8l4 4"/><path d="M3 8h14"/><path d="m17 20 4-4-4-4"/><path d="M21 16H7"/>',
 "sliders": '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
 "dots": '<path d="M5 12h.01M12 12h.01M19 12h.01"/>', "chev": '<path d="m9 18 6-6-6-6"/>', "down": '<path d="m6 9 6 6 6-6"/>',
 "wifi": '<path d="M5 12.5a10 10 0 0 1 14 0"/><path d="M8.5 16a5 5 0 0 1 7 0"/><path d="M12 19.5h.01"/>',
 "dumb": '<path d="M6.5 6.5v11M17.5 6.5v11M3 9.5v5M21 9.5v5M6.5 12h11"/>', "car": '<path d="M5 16V11l2-5h10l2 5v5"/><path d="M3 16h18v3H3z"/>',
 "tx": '<path d="M7 4 3 8l4 4"/><path d="M3 8h14"/><path d="m17 20 4-4-4-4"/><path d="M21 16H7"/>',
 "acc": '<path d="M3 10h18L12 4Z"/><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18"/>',
 "bud": '<rect x="3" y="6" width="18" height="14" rx="3"/><path d="M3 10h18"/>', "goal": '<path d="M5 21V4"/><path d="M5 4h12l-2 4 2 4H5"/>',
 "rec": '<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12"/><path d="m7 22-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>',
 "debt": '<circle cx="12" cy="12" r="9"/><path d="M9 15 15 9"/>',
}
def svg(k, s=18, sw=1.8):
    return f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{I[k]}</svg>'

CATS = [("Дім", "home", "#3D7BFF", 1180, 1300), ("Продукти", "cart", "#2FB36D", 612, 800), ("Діти", "kid", "#FF8A3D", 310, 400),
        ("Кафе і ресторани", "cup", "#FF5C7A", 284, 250), ("Транспорт", "bus", "#14A9C4", 96, 150), ("Розваги", "star", "#8E6BFF", 92, 150),
        ("Здоров'я", "heart", "#E6475B", 64, 120)]
CATS = sorted(CATS, key=lambda x: -x[3] / x[4])
GOALS = [("Відпустка в Карпатах", 1240, 2000, "1 черв. 2027 р.", G_MT), ("Новий ноутбук", 640, 1600, "1 бер. 2027 р.", G_LAP), ("Подушка безпеки", 5200, 9000, "без строку", G_SAV)]
REC = [("Інтернет", "wifi", 25, "20 груд. 2026 р."), ("Спортзал", "dumb", 45, "22 груд. 2026 р."), ("Страхування авто", "car", 130, "28 груд. 2026 р.")]

def bar(s, l, h=6):
    """DS-23 bar: usage gradient colour up to 100 %, over level colour plus tail beyond."""
    if s <= l:
        p = s / l * 100
        return f'<div style="height:{h}px;border-radius:{h}px;background:{TRACK}"><div style="height:{h}px;border-radius:{h}px;width:{p:.0f}%;background:{usage_color(p)}"></div></div>'
    lvl = over_level(s - l); tail = min(18, 6 + lvl * 3)
    c = OVER[lvl - 1]
    return f'<div style="display:flex;align-items:center;margin-right:-{tail}px"><div style="flex:1;height:{h}px;border-radius:{h}px 0 0 {h}px;background:{c}"></div><div style="width:{tail}px;height:{h+4}px;border-radius:0 {h}px {h}px 0;background:{c}"></div></div>'

def rem_txt(s, l):
    left = l - s
    return (f'<span style="color:{OVER[over_level(-left)-1] if False else "#C0392B"}">{eur(left)}</span>' if left < 0 else eur(left))

CSS = f"""body{{margin:0}} *{{box-sizing:border-box}}
.app{{font-family:Inter,system-ui,sans-serif;color:{INK};background:{BG};display:flex;flex-wrap:wrap;min-height:100%;font-feature-settings:'tnum' 1,'cv11' 1}}
.num{{font-family:'Inter Tight',Inter,sans-serif}}
.nav{{display:flex;align-items:center;gap:10px;height:36px;padding:0 10px;border-radius:10px;color:{MUT};font-size:14px;font-weight:500;text-decoration:none}}
.nav.on{{background:{CARD};color:{INK}}}
.box{{background:{CARD};border-radius:24px}}
.row{{display:flex;align-items:center;gap:14px;padding:12px 20px;border-top:1px solid {LINE}}}
.ico{{width:40px;height:40px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex:0 0 40px}}
.sub{{font-size:13px;color:{MUT}}}
.h{{font-size:17px;font-weight:600}}
.act{{display:flex;flex-direction:column;align-items:center;gap:8px;font-size:13px;font-weight:500;color:{INK};text-decoration:none;width:120px;white-space:nowrap}}
.act span{{width:48px;height:48px;border-radius:50%;background:{CARD};display:flex;align-items:center;justify-content:center}}
.see{{display:block;text-align:center;padding:14px 0 16px;font-size:14px;font-weight:500;color:{INK};text-decoration:none;border-top:1px solid {LINE}}}"""

def side():
    navs = [("Огляд", "bud", 0), ("Транзакції", "tx", 0), ("Рахунки", "acc", 0), ("Бюджет", "bud", 1), ("Цілі", "goal", 0), ("Регулярні платежі", "rec", 0), ("Борги", "debt", 0)]
    nav = "".join(f'<a class="nav{" on" if on else ""}" href="#">{svg(ic,17)}{n}</a>' for n, ic, on in navs)
    return f'''<aside style="flex:0 0 224px;padding:22px 14px;display:flex;flex-direction:column;gap:2px">
<div style="display:flex;align-items:center;gap:10px;padding:0 10px 20px;font-weight:600;font-size:16px"><span style="width:26px;height:26px;border-radius:8px;background:{INK};color:#fff;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700">W</span>Willowsum</div>
<a href="#" style="display:flex;align-items:center;justify-content:center;gap:6px;height:38px;border-radius:999px;background:{INK};color:#fff;font-size:14px;font-weight:600;text-decoration:none;margin-bottom:18px">{svg("plus",15,2.2)}Додати</a>
{nav}
<div style="margin-top:auto;display:flex;align-items:center;gap:10px;padding:10px"><span style="width:32px;height:32px;border-radius:50%;background:{CARD};display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:600">В</span><div style="font-size:14px;font-weight:500">Власник<div class="sub" style="font-size:12px">Простір «Дім»</div></div></div></aside>'''

def top(title_extra=""):
    tabs = "".join(f'<a href="#" style="text-decoration:none;font-size:14px;font-weight:500;padding:7px 14px;border-radius:999px;{"background:"+CARD+";color:"+INK if i==0 else "color:"+MUT}">{n}</a>' for i, n in enumerate(["Бюджет", "План", "Порівняння", "Тренд", "Грошовий потік"]))
    return f'''<header style="display:flex;align-items:center;justify-content:space-between;gap:16px">
<div style="display:flex;align-items:center;gap:18px"><h1 style="margin:0;font-size:22px;font-weight:600;letter-spacing:-.01em">Бюджет</h1><nav style="display:flex;gap:2px">{tabs}</nav></div>
<button type="button" style="display:flex;align-items:center;gap:6px;height:36px;padding:0 14px;border-radius:999px;border:0;background:{CARD};color:{INK};font:500 14px Inter,sans-serif">Грудень 2026 {svg("down",15)}</button></header>'''

def photo(h, radius=28, pos="50% 55%", extra_style=""):
    return f'''<img src="{COVER}" alt="Вітальня простору «Дім»" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:{pos}">
<div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.25) 0%,rgba(0,0,0,.38) 50%,rgba(0,0,0,.78) 100%)"></div>'''

def bignum(size=72, color="#fff"):
    small = round(size * 0.55)
    return f'<div class="num" style="font-size:{size}px;line-height:{round(size*1.1)}px;font-weight:500;letter-spacing:-.035em;color:{color}">3{NB}802<span style="font-size:{small}px;letter-spacing:-.02em">{NB}€</span></div>'

def hero_center(h=250):
    return f'''<section style="position:relative;height:{h}px;border-radius:28px;overflow:hidden">{photo(h)}
<div style="position:absolute;inset:0;background:radial-gradient(38% 55% at 50% 45%,rgba(0,0,0,.42) 0%,rgba(0,0,0,0) 100%)"></div>
<div style="position:absolute;left:0;right:0;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;align-items:center;color:#fff;text-shadow:0 1px 12px rgba(0,0,0,.35)">
<div style="font-size:14px;font-weight:500;opacity:.9">Можна витратити до кінця грудня</div>{bignum()}
<span style="margin-top:10px;font-size:13px;font-weight:600;padding:7px 14px;border-radius:999px;background:rgba(255,255,255,.18);backdrop-filter:blur(14px)">190{NB}€ на день · ще 20 днів</span></div></section>'''

def actions():
    acts = "".join(f'<a class="act" href="#"><span>{svg(ic,20,2)}</span>{n}</a>' for n, ic in [("Додати витрату", "plus"), ("Перенести ліміт", "move"), ("Ліміти", "sliders"), ("Ще", "dots")])
    return f'<div style="display:flex;justify-content:center;gap:8px">{acts}</div>'

def cat_rows(cats=CATS, compact=False):
    out = []
    for n, ic, c, s, l in cats:
        left = l - s
        out.append(f'''<div class="row"{' style="padding:10px 20px"' if compact else ''}>
<span class="ico" style="background:{c}1F;color:{c}">{svg(ic,19)}</span>
<div style="flex:1;min-width:0"><div style="display:flex;justify-content:space-between;gap:12px;font-size:15px;font-weight:500"><span>{n}</span><span class="num" style="font-weight:600">{rem_txt(s,l)}</span></div>
<div style="display:flex;align-items:center;gap:14px;margin-top:6px"><div style="flex:1">{bar(s,l)}</div>
<span class="sub" style="flex:0 0 190px;text-align:right">витрачено {eur(s)} з {eur(l)}</span></div></div></div>''')
    return "".join(out)

def cats_box(style="", cats=CATS, title="Категорії"):
    return f'''<section class="box" style="min-width:0;{style}">
<div style="display:flex;align-items:baseline;justify-content:space-between;padding:20px 20px 10px"><div class="h">{title}</div><div class="sub">залишилось <span class="num" style="color:{INK};font-weight:600">{eur(532)}</span> з {eur(3170)}</div></div>
{cat_rows(cats)}<a class="see" href="#">Усі категорії</a></section>'''

def tile(label, val, sub, pct=None, style=""):
    b = f'<div style="margin-top:12px">{bar(pct, 100, 4)}</div>' if pct is not None else ""
    return f'<div class="box" style="flex:1;padding:18px 20px;{style}"><div class="sub" style="font-weight:500">{label}</div><div class="num" style="font-size:22px;font-weight:500;letter-spacing:-.02em;margin-top:6px">{val}</div><div class="sub" style="margin-top:2px">{sub}</div>{b}</div>'

def tiles2():
    return f'<div style="display:flex;gap:14px">{tile("Дохід", eur(3900), "з " + eur(6640) + " плану")}{tile("Регулярні платежі", eur(-200), "ще 3 до кінця місяця")}</div>'

def goal_rows():
    return "".join(f'''<div class="row"><img src="{g}" alt="{n}" style="width:52px;height:52px;border-radius:14px;flex:0 0 52px;object-fit:cover">
<div style="flex:1;min-width:0"><div style="display:flex;justify-content:space-between;font-size:15px;font-weight:500"><span>{n}</span><span class="sub" style="font-size:14px">{round(a/t*100)}%</span></div>
<div class="sub" style="margin-top:2px">{eur(a)} з {eur(t)} · {d}</div>
<div style="height:4px;border-radius:4px;background:{TRACK};margin-top:8px"><div style="height:4px;border-radius:4px;width:{round(a/t*100)}%;background:{INK}"></div></div></div></div>''' for n, a, t, d, g in GOALS)

def goals_box():
    return f'<section class="box"><div style="display:flex;justify-content:space-between;align-items:center;padding:18px 20px 10px"><div class="h">Цілі</div><span class="sub">{svg("chev",16)}</span></div>{goal_rows()}</section>'

def goal_cards(h=190):
    return "".join(f'''<div style="flex:1;position:relative;height:{h}px;border-radius:24px;overflow:hidden;min-width:0">
<img src="{g}" alt="{n}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover">
<div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,0) 30%,rgba(0,0,0,.72) 100%)"></div>
<div style="position:absolute;left:18px;right:18px;bottom:16px;color:#fff"><div style="font-size:15px;font-weight:600">{n}</div>
<div style="display:flex;justify-content:space-between;font-size:13px;opacity:.9;margin-top:2px"><span class="num">{eur(a)} з {eur(t)}</span><span>{round(a/t*100)}%</span></div>
<div style="height:4px;border-radius:4px;background:rgba(255,255,255,.3);margin-top:8px"><div style="height:4px;border-radius:4px;width:{round(a/t*100)}%;background:#fff"></div></div></div></div>''' for n, a, t, d, g in GOALS)

def rec_rows():
    return "".join(f'''<div class="row" style="padding-top:10px;padding-bottom:10px"><span class="ico" style="width:36px;height:36px;flex-basis:36px;background:{CARD2};color:{INK}">{svg(ic,17)}</span>
<div style="flex:1;font-size:14px;font-weight:500">{n}<div class="sub">{d}</div></div><span class="num" style="font-size:14px;font-weight:500">{eur(-a)}</span></div>''' for n, ic, a, d in REC)

def recs_box():
    return f'<section class="box"><div style="padding:18px 20px 10px" class="h">Найближчі платежі</div>{rec_rows()}</section>'

def page(title, main, h):
    body = f'''<div class="app">{side()}
<main style="flex:999 1 560px;min-width:0;padding:22px 28px 32px;display:flex;flex-direction:column;gap:20px">
{top()}{main}
</main></div>'''
    return f'''<!doctype html>
<html lang="uk">
<head>
<meta charset="utf-8">
<title>{title}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&amp;family=Inter+Tight:wght@500;600&amp;display=swap">
<style>{CSS}</style>
</helmet>
{body}
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":1280,"height":{h}}}}}'>
class Component extends DCLogic {{
renderVals() {{ return {{}}; }}
}}
</script>
</body>
</html>
'''

def two_col(left, right, lf=1.55):
    return f'<div style="display:flex;gap:16px;align-items:flex-start">{left.replace("<section class=\"box\" style=\"", f"<section class=\"box\" style=\"flex:{lf};", 1)}<div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:14px">{right}</div></div>'

V = {}
# 1. Base
V[1] = ("Основа: обкладинка, кнопки, список і права колонка", hero_center() + actions() + two_col(cats_box(), tiles2() + goals_box() + recs_box()))

# 2. Cover strip, number bottom-left, stats inside cover; categories in two columns; goal photo cards
def v2():
    stats = "".join(f'<div style="padding:12px 16px;border-radius:16px;background:rgba(255,255,255,.16);backdrop-filter:blur(14px);min-width:150px"><div style="font-size:12px;opacity:.85">{a}</div><div class="num" style="font-size:18px;font-weight:500;margin-top:2px">{b}</div></div>' for a, b in [("Дохід", eur(3900) + " з " + eur(6640)), ("Регулярні платежі", eur(-200)), ("Відкладено на цілі", eur(1240))])
    hero = f'''<section style="position:relative;height:250px;border-radius:28px;overflow:hidden">{photo(250)}
<div style="position:absolute;left:28px;bottom:24px;color:#fff"><div style="font-size:14px;font-weight:500;opacity:.9">Можна витратити до кінця грудня · 190{NB}€ на день</div>{bignum(64)}</div>
<div style="position:absolute;right:24px;bottom:24px;display:flex;gap:10px;color:#fff">{stats}</div></section>'''
    half = (len(CATS) + 1) // 2
    cats = f'''<section class="box"><div style="display:flex;align-items:baseline;justify-content:space-between;padding:20px 20px 10px"><div class="h">Категорії</div><div class="sub">залишилось <span class="num" style="color:{INK};font-weight:600">{eur(532)}</span> з {eur(3170)}</div></div>
<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:8px"><div>{cat_rows(CATS[:half])}</div><div>{cat_rows(CATS[half:])}</div></div><a class="see" href="#">Усі категорії</a></section>'''
    goals = f'<div><div class="h" style="margin:4px 4px 12px">Цілі</div><div style="display:flex;gap:14px">{goal_cards(170)}</div></div>'
    return hero + actions() + cats + goals
V[2] = ("Смуга-обкладинка: сума зліва внизу, підсумки на склі; категорії у два стовпчики; цілі фото-картками", v2())

# 3. Photo card left + 2x2 tiles right; then categories + goals/payments
def v3():
    left = f'''<section style="position:relative;flex:1.2;height:300px;border-radius:28px;overflow:hidden">{photo(300)}
<div style="position:absolute;left:28px;bottom:26px;color:#fff"><div style="font-size:14px;font-weight:500;opacity:.9">Можна витратити до кінця грудня</div>{bignum(68)}<div style="font-size:14px;opacity:.9;margin-top:2px">190{NB}€ на день · ще 20 днів</div></div></section>'''
    grid = f'''<div style="flex:1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px">
{tile("Дохід", eur(3900), "з " + eur(6640) + " плану", style="padding:22px")}{tile("Витрачено", eur(-2638), "з " + eur(3170) + " лімітів", style="padding:22px")}
{tile("Регулярні платежі", eur(-200), "ще 3 до кінця місяця", style="padding:22px")}{tile("Відкладено на цілі", eur(1240), "3 цілі", style="padding:22px")}</div>'''
    return f'<div style="display:flex;gap:16px">{left}{grid}</div>' + two_col(cats_box(), goals_box() + recs_box())
V[3] = ("Фото-картка зліва, чотири плитки справа; нижче список і права колонка", v3())

# 4. One centered column
def v4():
    inner = hero_center(240) + actions() + cats_box() + f'<div><div class="h" style="margin:4px 4px 12px">Цілі</div><div style="display:flex;gap:12px">{goal_cards(150)}</div></div>' + recs_box()
    return f'<div style="max-width:760px;width:100%;margin:0 auto;display:flex;flex-direction:column;gap:20px">{inner}</div>'
V[4] = ("Одна колонка по центру, як застосунок Revolut на десктопі", v4())

# 5. No cover; number on plain background; goals as big photo cards are the visual accent
def v5():
    days = "".join(f'<span style="flex:1;height:8px;border-radius:4px;background:{INK if i < 11 else (TRACK if i > 11 else usage_color(83))}"></span>' for i in range(31))
    head = f'''<section style="display:flex;gap:16px;align-items:stretch">
<div class="box" style="flex:1.4;padding:28px 30px"><div class="sub" style="font-size:14px;font-weight:500">Можна витратити до кінця грудня</div>{bignum(72, INK)}
<div class="sub" style="font-size:14px;margin-top:4px">190{NB}€ на день · ще 20 днів</div><div style="display:flex;gap:3px;margin-top:22px">{days}</div>
<div class="sub" style="display:flex;justify-content:space-between;margin-top:6px"><span>1 груд. 2026 р.</span><span>сьогодні, 12 груд. 2026 р.</span><span>31 груд. 2026 р.</span></div></div>
<div style="flex:1;display:flex;flex-direction:column;gap:14px">{tile("Дохід", eur(3900), "з " + eur(6640) + " плану")}{tile("Регулярні платежі", eur(-200), "ще 3 до кінця місяця")}</div></section>'''
    goals = f'<div style="display:flex;gap:14px">{goal_cards(200)}</div>'
    return head + goals + two_col(cats_box(), recs_box())
V[5] = ("Без обкладинки: сума на білому з днями місяця; фото — у великих картках цілей", v5())

# 6. Category tiles grid
def v6():
    tiles = "".join(f'''<div class="box" style="padding:18px;display:flex;flex-direction:column;gap:12px;min-width:0">
<div style="display:flex;align-items:center;gap:10px"><span class="ico" style="width:34px;height:34px;flex-basis:34px;background:{c}1F;color:{c}">{svg(ic,17)}</span><span style="font-size:14px;font-weight:500">{n}</span></div>
<div><div class="num" style="font-size:24px;font-weight:500;letter-spacing:-.02em">{rem_txt(s,l)}</div><div class="sub">залишилось з {eur(l)}</div></div>{bar(s,l)}</div>''' for n, ic, c, s, l in CATS)
    tiles += f'<a class="box" href="#" style="display:flex;align-items:center;justify-content:center;gap:8px;color:{INK};text-decoration:none;font-weight:500;font-size:14px;min-height:150px">{svg("plus",16)}Категорія</a>'
    grid = f'<div style="flex:1.55;min-width:0"><div style="display:flex;justify-content:space-between;align-items:baseline;margin:0 4px 12px"><div class="h">Категорії</div><div class="sub">залишилось <span class="num" style="color:{INK};font-weight:600">{eur(532)}</span> з {eur(3170)}</div></div><div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px">{tiles}</div></div>'
    return hero_center(220) + actions() + f'<div style="display:flex;gap:16px;align-items:flex-start">{grid}<div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:14px;margin-top:34px">{tiles2()}{goals_box()}</div></div>'
V[6] = ("Категорії плитками: у кожній залишок крупно", v6())

# 7. Glass stats strip in cover; wide category rows; goals and payments side by side
def v7():
    strip = "".join(f'<div style="flex:1;padding:4px 18px;border-left:{"0" if i==0 else "1px solid rgba(255,255,255,.25)"}"><div style="font-size:12px;opacity:.85">{a}</div><div class="num" style="font-size:18px;font-weight:500">{b}</div></div>' for i, (a, b) in enumerate([("Дохід", eur(3900)), ("Витрачено", eur(-2638)), ("Регулярні", eur(-200)), ("На цілі", eur(1240))]))
    hero = f'''<section style="position:relative;height:260px;border-radius:28px;overflow:hidden">{photo(260)}
<div style="position:absolute;left:0;right:0;top:44px;display:flex;flex-direction:column;align-items:center;color:#fff"><div style="font-size:14px;font-weight:500;opacity:.9">Можна витратити до кінця грудня</div>{bignum(64)}</div>
<div style="position:absolute;left:16px;right:16px;bottom:16px;display:flex;padding:12px 4px;border-radius:18px;background:rgba(255,255,255,.14);backdrop-filter:blur(16px);color:#fff">{strip}</div></section>'''
    rows = "".join(f'''<div class="row" style="padding:12px 20px"><span class="ico" style="background:{c}1F;color:{c}">{svg(ic,19)}</span>
<span style="flex:0 0 190px;font-size:15px;font-weight:500">{n}</span><div style="flex:1">{bar(s,l)}</div>
<span class="sub" style="flex:0 0 170px;text-align:right">{eur(s)} з {eur(l)}</span><span class="num" style="flex:0 0 90px;text-align:right;font-size:15px;font-weight:600">{rem_txt(s,l)}</span></div>''' for n, ic, c, s, l in CATS)
    cats = f'''<section class="box"><div style="display:flex;align-items:baseline;justify-content:space-between;padding:20px 20px 10px"><div class="h">Категорії</div><div class="sub">залишилось <span class="num" style="color:{INK};font-weight:600">{eur(532)}</span> з {eur(3170)}</div></div>{rows}<a class="see" href="#">Усі категорії</a></section>'''
    return hero + actions() + cats + f'<div style="display:flex;gap:16px;align-items:flex-start"><div style="flex:1;min-width:0">{goals_box()}</div><div style="flex:1;min-width:0">{recs_box()}</div></div>'
V[7] = ("Скляна смуга з підсумками в обкладинці; широкі рядки категорій; цілі й платежі поруч", v7())

# 8. Right panel with vertical photo
def v8():
    panel = f'''<aside style="flex:0 0 340px;display:flex;flex-direction:column;gap:14px">
<section style="position:relative;height:420px;border-radius:28px;overflow:hidden">{photo(420, pos="62% 50%")}
<div style="position:absolute;left:24px;right:24px;bottom:24px;color:#fff"><div style="font-size:14px;font-weight:500;opacity:.9">Можна витратити до кінця грудня</div>{bignum(60)}<div style="font-size:14px;opacity:.9">190{NB}€ на день · ще 20 днів</div>
<div style="display:flex;gap:8px;margin-top:16px">{"".join(f'<a href="#" style="flex:1;height:40px;border-radius:999px;background:rgba(255,255,255,.18);backdrop-filter:blur(12px);color:#fff;display:flex;align-items:center;justify-content:center;gap:6px;font-size:13px;font-weight:500;text-decoration:none">{svg(ic,15,2)}{n}</a>' for n, ic in [("Витрата", "plus"), ("Перенести", "move")])}</div></div></section>
<div style="display:flex;gap:14px">{tile("Дохід", eur(3900), "з " + eur(6640))}{tile("Регулярні", eur(-200), "ще 3 платежі")}</div>{recs_box()}</aside>'''
    return f'<div style="display:flex;gap:16px;align-items:flex-start"><div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:16px">{cats_box()}{goals_box()}</div>{panel}</div>'
V[8] = ("Вертикальне фото в правій панелі з сумою; основна площа — категорії й цілі", v8())

# 9. Ring of total usage
def v9():
    used = round(2638 / 3170 * 100); c = usage_color(used)
    r = 70; circ = 2 * 3.14159 * r
    ring = f'''<svg width="190" height="190" viewBox="0 0 190 190" role="img" aria-label="Використано {used}% лімітів"><circle cx="95" cy="95" r="{r}" fill="none" stroke="rgba(255,255,255,.25)" stroke-width="14"/>
<circle cx="95" cy="95" r="{r}" fill="none" stroke="{c}" stroke-width="14" stroke-linecap="round" stroke-dasharray="{circ*used/100:.1f} {circ:.1f}" transform="rotate(-90 95 95)"/>
<text x="95" y="92" text-anchor="middle" fill="#fff" font-family="Inter Tight" font-size="34" font-weight="500">{used}%</text><text x="95" y="116" text-anchor="middle" fill="#fff" opacity=".85" font-family="Inter" font-size="11">лімітів</text></svg>'''
    hero = f'''<section style="position:relative;height:260px;border-radius:28px;overflow:hidden">{photo(260)}
<div style="position:absolute;left:32px;top:50%;transform:translateY(-50%);color:#fff"><div style="font-size:14px;font-weight:500;opacity:.9">Можна витратити до кінця грудня</div>{bignum(72)}<div style="font-size:14px;opacity:.9">190{NB}€ на день · ще 20 днів</div></div>
<div style="position:absolute;right:40px;top:50%;transform:translateY(-50%)">{ring}</div></section>'''
    return hero + actions() + two_col(cats_box(), tiles2() + goals_box() + recs_box())
V[9] = ("Кільце загального використання лімітів поруч із сумою на обкладинці", v9())

# 10. Daily spend bars under the cover
def v10():
    import random
    random.seed(4)
    vals = [random.choice([40, 65, 90, 120, 150, 210, 260, 95, 70]) for _ in range(12)] + [0] * 19
    mx = max(vals)
    bars = "".join(f'<div style="flex:1;display:flex;flex-direction:column;justify-content:flex-end;height:110px"><div style="height:{max(4, v/mx*100) if v else 4:.0f}px;border-radius:5px;background:{INK if i < 12 and v > 190 else ("#C9C9CF" if i < 12 else TRACK)}"></div></div>' for i, v in enumerate(vals))
    chart = f'''<section class="box" style="padding:18px 20px"><div style="display:flex;justify-content:space-between;align-items:baseline"><div class="h">Витрати по днях</div><div class="sub">у середньому <span class="num" style="color:{INK};font-weight:600">165{NB}€</span> на день · план 190{NB}€</div></div>
<div style="position:relative;display:flex;gap:5px;margin-top:14px">{bars}<div style="position:absolute;left:0;right:0;bottom:{190/mx*100:.0f}px;border-top:1px dashed {MUT}"></div></div>
<div class="sub" style="display:flex;justify-content:space-between;margin-top:6px"><span>1 груд. 2026 р.</span><span>сьогодні, 12 груд. 2026 р.</span><span>31 груд. 2026 р.</span></div></section>'''
    return hero_center(220) + chart + two_col(cats_box(), tiles2() + goals_box())
V[10] = ("Під обкладинкою — витрати по днях проти денного плану", v10())

for k, (desc, main) in V.items():
    open(os.path.join(OUT, f"V{k:02d}.dc.html"), "w").write(page(f"Варіант {k} · Бюджет", main, 1200))
print("ok", len(V))
