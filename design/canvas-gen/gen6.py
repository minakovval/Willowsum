#!/usr/bin/env python3
# Attempt 6: six variants combining what the owner liked in attempt 5 (2 section colours, 6 bento, 7 top nav + gallery, 9 capital map),
# with rings (3) and chart (5) only as small elements. Light theme, no «Потребує уваги» block.
import os
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen5.py")).read()
exec(src[:src.index("for k, (title, desc, fn) in V.items()")])  # data, helpers, ring, typo, page, l0, OUT

PAST = {"Гроші": ("#DDF1E4", "#13794F"), "Активи": ("#E2E8FF", "#3F5FC8"), "Планування": ("#FFE9D6", "#B8621B"), "Сейф": ("#EEE4FF", "#7446C2")}
LIME = "#D7F36B"

def topnav(brand, ink, mut, active_line=True, plus_bg=None, plus_fg="#fff"):
    tabs = "".join(f'<a href="#" style="height:64px;display:flex;align-items:center;gap:4px;font-size:15px;{"color:"+ink+";font-weight:600;box-shadow:inset 0 -2px "+ink if s=="Головна" and active_line else ("color:"+ink+";font-weight:600" if s=="Головна" else "color:"+mut)}">{s}{"" if s=="Головна" else " <span style=font-size:10px>▾</span>"}</a>' for s, _, _ in NAV)
    return f'''<header style="height:64px;padding:0 32px;display:flex;align-items:center;gap:28px;background:#fff;border-bottom:1px solid #ECECEC">
<b style="font-size:19px;color:{brand}">Willowsum</b>{tabs}
<div style="flex:1;max-width:330px;margin-left:auto">{l0(mut, "#F3F3F3")}</div>
<a href="#" style="background:{plus_bg or ink};color:{plus_fg};padding:10px 16px;border-radius:999px;font-size:14px;font-weight:600">+ Додати</a>
<span style="display:flex;align-items:center;gap:6px;font-size:14px;color:{mut}"><span style="width:32px;height:32px;border-radius:50%;background:#EDEDED;display:flex;align-items:center;justify-content:center;font-weight:600;color:{ink}">В</span>«Дім» ▾</span></header>'''

def rail(ink, active_bg="#fff"):
    items = "".join(f'<a href="#" title="{s}" style="width:56px;padding:9px 0;border-radius:16px;display:flex;flex-direction:column;align-items:center;gap:4px;font-size:10px;{"background:"+active_bg+";color:"+ink if s=="Головна" else "color:#8A8A8A"}">{svg(ic,20)}{s}</a>' for s, ic, _ in NAV)
    return f'''<aside style="width:88px;padding:20px 0;display:flex;flex-direction:column;align-items:center;gap:6px"><div style="width:42px;height:42px;border-radius:13px;background:{ink};color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;margin-bottom:10px">W</div>
<a href="#" title="Додати" style="width:46px;height:46px;border-radius:50%;background:{LIME};color:{ink};display:flex;align-items:center;justify-content:center;margin-bottom:12px">{svg("plus",20,2.2)}</a>{items}</aside>'''

T = lambda st, inner: f'<div style="border-radius:26px;padding:22px;overflow:hidden;position:relative;min-width:0;{st}">{inner}</div>'

def nw_black(ink, big=84, chips=True, chart_h=56):
    ch = f'<div style="display:flex;gap:8px;margin-top:16px;flex-wrap:wrap"><span style="padding:7px 12px;border-radius:999px;background:{LIME};color:{ink};font-size:14px;font-weight:600">↑ 3 140 € за місяць</span><span style="padding:7px 12px;border-radius:999px;background:rgba(255,255,255,.12);font-size:14px">активи {eur(ASSETS)}</span><span style="padding:7px 12px;border-radius:999px;background:rgba(255,255,255,.12);font-size:14px">борги {eur(-LIABS)}</span></div>' if chips else ""
    return (f'<div style="display:flex;justify-content:space-between;font-size:15px;opacity:.7"><span>Чистий капітал</span><span>груд. 2026 р.</span></div>'
            f'<div><div style="font-size:{big}px;font-weight:600;letter-spacing:-.04em;line-height:1">{money(NW,0.42)}</div>{ch}</div>'
            f'<div style="height:{chart_h}px">{spark(HIST, 500, chart_h, LIME)}</div>')

def photo_tile(img, kicker, title, sub, value):
    return (f'<img src="{img}" alt="{title}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"><div style="position:absolute;inset:0;background:linear-gradient(transparent 40%,rgba(0,0,0,.72))"></div>'
            f'<div style="position:absolute;left:22px;right:22px;bottom:20px;color:#fff;display:flex;justify-content:space-between;align-items:flex-end;gap:12px"><div><div style="font-size:13px;opacity:.85">{kicker}</div><div style="font-size:22px;font-weight:600">{title}</div><div style="font-size:13px;opacity:.85">{sub}</div></div><b style="font-size:24px;white-space:nowrap">{value}</b></div>')

def goal_photo(g):
    n, a, t, d, img = g
    return (f'<img src="{img}" alt="{n}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"><div style="position:absolute;inset:0;background:linear-gradient(90deg,rgba(0,0,0,.66),rgba(0,0,0,.1))"></div>'
            f'<div style="position:absolute;left:22px;top:18px;bottom:18px;color:#fff;display:flex;flex-direction:column;justify-content:space-between;width:60%"><div style="font-size:13px;opacity:.85">Ціль · {"до " + d if d != "без строку" else "без строку"}</div><div><div style="font-size:20px;font-weight:600">{n}</div><div style="font-size:13px;margin:3px 0 8px">{eur(a)} з {eur(t)} · {pct(a,t)}%</div>{plainbar(pct(a,t), "#fff", 5, "rgba(255,255,255,.3)")}</div></div>')

def head(label, color, link=True):
    return f'<div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:16px;color:{color}">{label}</b>{f"<span style=opacity:.6>{svg(chr(99)+chr(104)+chr(101)+chr(118),16)}</span>" if link else ""}</div>'

def can_spend(bg, ink, track, big=34):
    return (f'<div style="font-size:14px;opacity:.75">Можна витратити до кінця грудня</div><div style="font-size:{big}px;font-weight:600;margin:4px 0 10px">{money(3802)}</div>'
            f'{bar(*SPEND_USED, 7, track)}<div style="font-size:13px;opacity:.7;margin-top:8px">витрачено {eur(2638)} з {eur(3170)} · 190{NB}€ на день</div>')

def vault_list(accent):
    return "".join(f'<div style="display:flex;gap:10px;align-items:center;background:#fff;border-radius:14px;padding:10px 12px;margin-top:8px;font-size:13px"><span style="color:{accent}">{svg(ic,16)}</span><span style="flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{t}</span></div>' for t, ic in [("Паспорт Олени · до 3 лют. 2027 р.", "doc"), ("Поліс авто · до 28 груд. 2026 р.", "shield"), ("Свідоцтво на квартиру", "doc")])

def treemap(h, rad=14, gap=6, colors="type", ink="#1B1B1F"):
    pal = {"Нерухомість": "#3F6FD8", "Інвестиції": "#13A37F", "Гроші": "#7A8699", "Авто": "#E58A2E", "Колекції": "#B65FCF", "Крипто": "#E2B714"}
    if colors == "section":
        pal = {"Нерухомість": PAST["Активи"][0], "Інвестиції": "#D9F0E8", "Гроші": PAST["Гроші"][0], "Авто": PAST["Планування"][0], "Колекції": PAST["Сейф"][0], "Крипто": "#FFF3C4"}
    def cell(n, v, kind, grow, sub="", img=None):
        small = v < 20000
        st = f"background:linear-gradient(rgba(0,0,0,.12),rgba(0,0,0,.62)),url({img}) center/cover;color:#fff;" if img else (f"background:{pal[kind]};" if colors == "section" else f"background:{pal[kind]}22;")
        return (f'<div style="flex:{grow} 1 0;min-width:0;border-radius:{rad}px;padding:{12 if small else 16}px;{st}display:flex;flex-direction:column;justify-content:space-between;color:{"#fff" if img else ink}">'
                f'<div style="display:flex;justify-content:space-between;gap:6px;font-size:13px;font-weight:500"><span>{n}</span>{"" if small else f"<span style=opacity:.7>{pct(v,ASSETS)}%</span>"}</div>'
                f'<div><div style="font-size:{28 if v > 100000 else (15 if small else 18)}px;font-weight:600">{eur(v)}</div>{"" if small or not sub else f"<div style=font-size:12px;opacity:.75>{sub}</div>"}</div></div>')
    return f'''<div style="display:flex;gap:{gap}px;height:{h}px">
<div style="flex:310000 1 0;display:flex">{cell("Квартира на Подолі", 310000, "Нерухомість", 1, "іпотека 79 300 €", COVER)}</div>
<div style="flex:188900 1 0;display:flex;flex-direction:column;gap:{gap}px">
<div style="flex:96400 1 0;display:flex;gap:{gap}px">{cell("VWCE · IBKR", 62100, "Інвестиції", 62100, "+2,6 % за місяць")}{cell("ОВДП", 34300, "Інвестиції", 34300, "до 2028 р.")}</div>
<div style="flex:92500 1 0;display:flex;gap:{gap}px">{cell("Гроші", 41800, "Гроші", 41800, "4 рахунки")}<div style="flex:50700 1 0;display:flex;flex-direction:column;gap:{gap}px"><div style="flex:24500 1 0;display:flex">{cell("Škoda Octavia", 24500, "Авто", 1, "авто")}</div><div style="flex:26200 1 0;display:flex;gap:{gap}px">{cell("Колекції", 18200, "Колекції", 15000)}{cell("Крипто", 8000, "Крипто", 11200)}</div></div></div></div></div>'''

def ring_tile(label, val, sub, p, color, ink, mut):
    return f'<div style="display:flex;gap:14px;align-items:center"><svg width="60" height="60" viewBox="-30 -30 60 60" aria-hidden="true">{ring(p, color, 24, 8, "rgba(0,0,0,.07)")}</svg><div><div style="font-size:13px;color:{mut}">{label}</div><div style="font-size:20px;font-weight:600;color:{ink}">{val}</div><div style="font-size:12px;color:{mut}">{sub}</div></div></div>'

def chip(x):
    return f'<span style="padding:7px 12px;border-radius:999px;background:rgba(255,255,255,.7);font-size:13px">{x}</span>'

def gal_card(n, t, v, img, ink):
    if img:
        inner = f'<img src="{img}" alt="{n}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"><div style="position:absolute;inset:0;background:linear-gradient(transparent 35%,rgba(0,0,0,.75))"></div>'
        fg = "#fff"
    else:
        inner = f'<div style="position:absolute;top:24px;left:0;right:0;display:flex;justify-content:center;color:#B9B9B2">{svg("frame",40,1.2)}</div>'
        fg = ink
    return (f'<div style="flex:0 0 220px;height:180px;border-radius:22px;overflow:hidden;position:relative;background:#fff">{inner}'
            f'<div style="position:absolute;left:16px;right:16px;bottom:14px;color:{fg}"><div style="font-size:12px;opacity:.8">{t}</div><div style="font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{n}</div><b style="font-size:16px">{eur(v)}</b></div></div>')

V6 = {}

# ---------------------------------------------------------------- 1. Bento in section colours (6 + 2)
def a1():
    ink = "#141414"
    g = lambda n: PAST[n]
    body = f'''<div class="app" style="background:#F1F0ED;color:{ink};display:flex">{rail(ink)}
<main style="flex:1;padding:20px 28px 32px 6px">
<div style="display:flex;align-items:center;gap:14px;margin-bottom:16px"><h1 style="margin:0;font-size:26px;font-weight:600">Доброго ранку</h1><span style="background:#fff;padding:7px 14px;border-radius:999px;font-size:14px">Простір «Дім» ▾</span><div style="flex:1">{l0("#777", "#fff")}</div></div>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));grid-auto-rows:150px;gap:14px">
{T("grid-column:span 2;grid-row:span 2;background:"+ink+";color:#fff;display:flex;flex-direction:column;justify-content:space-between;padding:28px", nw_black(ink))}
{T("grid-column:span 2;grid-row:span 2;padding:0", photo_tile(COVER, "Нерухомість · 62 % активів", "Квартира на Подолі", "іпотека 79 300 € · LTV 26 %", eur(310000)))}
{T("background:"+g("Гроші")[0], head("Гроші", g("Гроші")[1]) + f'<div style="font-size:30px;font-weight:600;margin:10px 0 10px">{money(3802)}</div>{bar(*SPEND_USED, 7, "rgba(255,255,255,.8)")}<div style="font-size:12px;opacity:.7;margin-top:6px">можна витратити · 190 € на день</div>')}
{T("background:"+g("Активи")[0], head("Інвестиції", g("Активи")[1]) + f'<div style="font-size:30px;font-weight:600;margin-top:10px">{eur(96400)}</div><div style="font-size:13px;color:#13794F;font-weight:600">+2,6 % за місяць</div><div style="height:34px;margin-top:6px">{spark([88,89,91,90,92,94,93,96], 200, 34, g("Активи")[1])}</div>')}
{T("grid-column:span 2;grid-row:span 2;background:"+g("Сейф")[0], head("Сейф", g("Сейф")[1]) + f'<div style="font-size:14px;margin-top:6px;opacity:.75">16 документів · 2 спливають</div>' + vault_list(g("Сейф")[1]) + f'<div style="display:flex;gap:8px;margin-top:12px">{"".join(chip(x) for x in ["Обрані", "В подорож", "Картки"])}</div>')}
{T("grid-column:span 2;background:"+g("Планування")[0], head("Цілі", g("Планування")[1]) + "".join(f'<div style="display:grid;grid-template-columns:1fr 120px 40px;gap:10px;align-items:center;font-size:13px;margin-top:10px"><span>{n}</span>{plainbar(pct(a,t), g("Планування")[1], 6, "rgba(255,255,255,.8)")}<b style="text-align:right">{pct(a,t)}%</b></div>' for n,a,t,d,i in GOALS))}
{T("grid-column:span 2;background:#fff", f'<b style="font-size:16px">Розподіл активів</b><div style="margin:16px 0 12px">{alloc_strip(22,4,8)}</div><div style="display:flex;flex-wrap:wrap;gap:4px 16px;font-size:13px">' + "".join(f'<span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:{c};margin-right:6px"></span>{n} {pct(v,ASSETS)}%</span>' for n,v,c in ALLOC) + '</div>')}
{T("grid-column:span 2;padding:0", goal_photo(GOALS[0]))}
</div></main></div>'''
    return "Onest", body
V6[1] = ("Бенто в кольорах розділів", "з 6 і 2 · чорна плитка капіталу й фото, решта плиток — пастель свого розділу: Гроші, Інвестиції, Сейф, Цілі", a1)

# ---------------------------------------------------------------- 2. Top nav + capital map in bento (7 + 9 + 6)
def a2():
    ink, mut = "#16171A", "#72747A"
    body = f'''<div class="app" style="background:#F4F4F2;color:{ink}">{topnav(ink, ink, mut)}
<main style="padding:24px 32px 36px">
<div style="display:flex;align-items:flex-end;gap:40px;margin-bottom:20px"><div><div style="font-size:14px;color:{mut}">Чистий капітал · 12 груд. 2026 р.</div><div style="font-size:56px;font-weight:600;letter-spacing:-.03em;line-height:1.05">{money(NW)}</div></div>
<span style="background:{LIME};padding:8px 14px;border-radius:999px;font-size:14px;font-weight:600;margin-bottom:10px">↑ 3 140 € за місяць</span>
<div style="margin-left:auto;display:flex;gap:4px;background:#fff;border-radius:12px;padding:4px;font-size:13px;margin-bottom:8px">{"".join(f'<span style="padding:6px 12px;border-radius:9px;{"background:"+ink+";color:#fff;font-weight:600" if i==0 else "color:"+mut}">{x}</span>' for i,x in enumerate(["За типом","За власником","За локацією","За валютою"]))}</div></div>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));grid-auto-rows:150px;gap:14px">
<div style="grid-column:span 3;grid-row:span 3">{treemap(478, 20, 8)}</div>
{T("background:"+LIME, can_spend(LIME, ink, "rgba(0,0,0,.1)", 30))}
{T("background:#fff", f'<div style="font-size:14px;color:{mut}">Борги</div><div style="font-size:30px;font-weight:600;margin-top:4px">{eur(-LIABS)}</div><div style="font-size:13px;color:{mut}">іпотека й автокредит · LTV 26 %</div>')}
{T("background:#fff", f'<div style="display:flex;justify-content:space-between"><div style="font-size:14px;color:{mut}">Сейф</div>{svg("lock",17)}</div><div style="font-size:30px;font-weight:600;margin-top:4px">16</div><div style="font-size:13px;color:#B7791F">2 документи спливають</div>')}
{T("grid-column:span 2;background:#fff", f'<div style="display:flex;justify-content:space-between"><b style="font-size:16px">Рахунки</b><span style="font-size:13px;color:{mut}">гроші разом {eur(114880)}</span></div>' + "".join(f'<div style="display:flex;justify-content:space-between;font-size:14px;padding:6px 0;border-top:{"0" if i==0 else "1px solid #F0F0EE"};margin-top:{8 if i==0 else 0}px"><span>{n}</span><b>{eur(v)}</b></div>' for i,(n,v) in enumerate(ACCTS[:3])))}
{T("grid-column:span 2;padding:0", goal_photo(GOALS[0]))}
</div></main></div>'''
    return "Fira Sans", body
V6[2] = ("Мапа капіталу в бенто", "з 9, 7 і 6 · меню зверху; мапа займає три чверті, поруч лаймова «Можна витратити», борги, Сейф", a2)

# ---------------------------------------------------------------- 3. Top nav + section colour columns + gallery (7 + 2)
def a3():
    ink, mut = "#111827", "#6B7280"
    gal = "".join(f'<div style="min-width:0"><div style="height:112px;border-radius:16px;background:{"url("+img+") center/cover" if img else "rgba(255,255,255,.75)"};display:flex;align-items:center;justify-content:center;color:{PAST["Активи"][1]}">{"" if img else svg("frame",26,1.5)}</div><div style="font-size:13px;font-weight:500;margin-top:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{n}</div><b style="font-size:15px">{eur(v)}</b></div>' for n, t, v, img in GALLERY)
    col = lambda sec, title, inner, span=1: f'<section style="grid-column:span {span};background:{PAST[sec][0]};border-radius:28px;padding:22px">{head(title, PAST[sec][1])}{inner}</section>'
    body = f'''<div class="app" style="background:#FAFAF8;color:{ink}">{topnav(PAST["Гроші"][1], ink, mut, True, ink)}
<main style="padding:26px 32px 36px">
<div style="display:grid;grid-template-columns:1fr 1.2fr;gap:28px;align-items:end;margin-bottom:22px">
<div><div style="font-size:14px;color:{mut}">Простір «Дім» · чистий капітал</div><div style="font-size:60px;font-weight:700;letter-spacing:-.03em;line-height:1.05">{money(NW)}</div><div style="font-size:14px;color:#13794F;font-weight:600;margin-top:4px">↑ 3 140 € · +0,8 % за місяць</div></div>
<div><div style="height:84px">{spark(HIST, 600, 84, ink, "rgba(17,24,39,.05)")}</div><div style="margin-top:12px">{alloc_strip(10,3,4)}</div></div></div>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px">
{col("Активи", "Активи", f'<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-top:14px">{gal}</div>', 3)}
{col("Гроші", "Гроші", can_spend("", ink, "rgba(255,255,255,.85)", 30).replace("font-size:14px;opacity:.75", "font-size:13px;opacity:.75;margin-top:14px"))}
{col("Планування", "Цілі", "".join(f'<div style="display:flex;gap:12px;align-items:center;margin-top:14px"><img src="{gi}" alt="{n}" style="width:46px;height:46px;border-radius:12px;object-fit:cover"><div style="flex:1;min-width:0"><div style="display:flex;justify-content:space-between;font-size:14px"><span>{n}</span><b>{pct(a,t)}%</b></div><div style="margin-top:7px">{plainbar(pct(a,t), PAST["Планування"][1], 6, "rgba(255,255,255,.85)")}</div></div></div>' for n,a,t,d,gi in GOALS), 2)}
{col("Сейф", "Сейф", vault_list(PAST["Сейф"][1]))}
{col("Гроші", "Рахунки", "".join(f'<div style="display:flex;justify-content:space-between;font-size:14px;padding:7px 0;margin-top:{8 if i==0 else 0}px"><span>{n}</span><b>{eur(v)}</b></div>' for i,(n,v) in enumerate(ACCTS[:3])))}
</div></main></div>'''
    return "Commissioner", body
V6[3] = ("Меню зверху і кольорові розділи", "з 7 і 2 · меню зверху, під капіталом графік і розподіл; блоки розділів у своїх кольорах, галерея активів з фото", a3)

# ---------------------------------------------------------------- 4. Bento with chart and rings (6 + 5 + 3)
def a4():
    ink, mut = "#141414", "#777"
    W, H = 520, 150
    body = f'''<div class="app" style="background:#ECEBE8;color:{ink};display:flex">{rail(ink)}
<main style="flex:1;padding:20px 28px 32px 6px">
<div style="display:flex;align-items:center;gap:14px;margin-bottom:16px"><h1 style="margin:0;font-size:26px;font-weight:600">Огляд</h1><span style="background:#fff;padding:7px 14px;border-radius:999px;font-size:14px">Простір «Дім» ▾</span><div style="flex:1">{l0(mut, "#fff")}</div></div>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));grid-auto-rows:150px;gap:14px">
{T("grid-column:span 3;grid-row:span 2;background:"+ink+";color:#fff;display:flex;flex-direction:column;justify-content:space-between;padding:28px", f'<div style="display:flex;justify-content:space-between;align-items:flex-start"><div><div style="font-size:15px;opacity:.7">Чистий капітал</div><div style="font-size:72px;font-weight:600;letter-spacing:-.04em;line-height:1.05">{money(NW,0.42)}</div></div><div style="display:flex;gap:2px;background:rgba(255,255,255,.08);border-radius:10px;padding:3px;font-size:13px">' + "".join(f'<span style="padding:5px 10px;border-radius:7px;{"background:"+LIME+";color:"+ink+";font-weight:600" if p=="1Р" else "opacity:.7"}">{p}</span>' for p in ["1М","3М","1Р","Усе"]) + f'</div></div><div style="height:120px">{spark(HIST, 900, 120, LIME, "rgba(215,243,107,.08)")}</div><div style="display:flex;gap:28px;font-size:14px"><span style="color:{LIME};font-weight:600">↑ 41 180 € за рік</span><span style="opacity:.7">активи {eur(ASSETS)}</span><span style="opacity:.7">борги {eur(-LIABS)}</span></div>')}
{T("background:"+LIME, can_spend(LIME, ink, "rgba(0,0,0,.1)", 28))}
{T("background:#fff;display:flex;align-items:center", ring_tile("Бюджет місяця", "83 %", "2 638 € з 3 170 €", 83, usage_color(83), ink, mut))}
{T("background:#fff;display:flex;align-items:center", ring_tile("Цілі", "56 %", "7 080 € з 12 600 €", 56, "#3F6FD8", ink, mut))}
{T("background:#fff;display:flex;align-items:center", ring_tile("Іпотека погашено", "34 %", "40 700 € з 120 000 €", 34, ink, ink, mut))}
{T("background:#fff;display:flex;align-items:center", ring_tile("Документи в порядку", "14 з 16", "2 спливають", 88, "#7446C2", ink, mut))}
{T("background:#fff;display:flex;align-items:center", ring_tile("Застраховано активів", "3 з 5", "2 без поліса", 60, "#E58A2E", ink, mut))}
{T("grid-column:span 2;grid-row:span 2;padding:0", photo_tile(COVER, "Нерухомість · 62 % активів", "Квартира на Подолі", "іпотека 79 300 € · LTV 26 %", eur(310000)))}
{T("grid-column:span 2;background:#fff", f'<b style="font-size:16px">Розподіл активів</b><div style="margin:16px 0 12px">{alloc_strip(22,4,8)}</div><div style="display:flex;flex-wrap:wrap;gap:4px 16px;font-size:13px">' + "".join(f'<span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:{c};margin-right:6px"></span>{n} {pct(v,ASSETS)}%</span>' for n,v,c in ALLOC) + '</div>')}
{T("grid-column:span 2;padding:0", goal_photo(GOALS[0]))}
</div></main></div>'''
    return "Onest", body
V6[4] = ("Бенто з графіком і кільцями", "з 6, 5 і 3 · у чорній плитці графік капіталу з періодами; малі кільця — бюджет, цілі, іпотека, документи, страховки", a4)

# ---------------------------------------------------------------- 5. Section colours + map (2 + 9)
def a5():
    bg, ink = "#F6F3EE", "#1E1B18"
    navs = "".join(f'<a href="#" style="display:flex;align-items:center;gap:12px;padding:11px 14px;border-radius:16px;font-size:15px;{"background:#fff;font-weight:600" if s=="Головна" else "opacity:.7"}">{svg(ic,19)}{s}</a>' for s, ic, _ in NAV)
    tile = lambda sec, inner, extra="": f'<section style="background:{PAST[sec][0]};border-radius:28px;padding:22px;{extra}">{inner}</section>'
    body = f'''<div class="app" style="background:{bg};color:{ink};display:flex">
<aside style="width:230px;padding:26px 16px;display:flex;flex-direction:column;gap:2px"><div style="font-size:21px;font-weight:700;padding:0 14px 6px">willowsum</div><div style="font-size:13px;opacity:.6;padding:0 14px 20px">Простір «Дім» ▾</div>
<a href="#" style="margin:0 0 16px;padding:12px;border-radius:16px;background:{ink};color:#fff;text-align:center;font-weight:500">+ Додати</a>{navs}</aside>
<main style="flex:1;padding:26px 32px 40px 8px">{l0("#6E665E", "#fff")}
<div style="display:flex;align-items:flex-end;gap:24px;margin:26px 0 18px"><div><div style="font-size:15px;opacity:.65">Чистий капітал</div><div style="font-size:60px;font-weight:600;letter-spacing:-.03em;line-height:1.05">{money(NW)}</div></div>
<span style="background:#fff;padding:8px 14px;border-radius:999px;font-size:14px;margin-bottom:10px">↑ 3 140 € за місяць</span><span style="background:#fff;padding:8px 14px;border-radius:999px;font-size:14px;margin-bottom:10px">борги {eur(-LIABS)}</span></div>
<section style="background:#fff;border-radius:30px;padding:16px">{treemap(330, 18, 8, "section", ink)}</section>
<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin-top:16px">
{tile("Гроші", head("Гроші", PAST["Гроші"][1]) + '<div style="height:10px"></div>' + can_spend("", ink, "rgba(255,255,255,.85)", 34))}
{tile("Планування", head("Цілі", PAST["Планування"][1]) + "".join(f'<div style="margin-top:14px"><div style="display:flex;justify-content:space-between;font-size:14px"><span>{n}</span><b>{pct(a,t)}%</b></div><div style="margin-top:6px">{plainbar(pct(a,t), PAST["Планування"][1], 8, "rgba(255,255,255,.85)")}</div></div>' for n,a,t,d,g in GOALS))}
{tile("Сейф", head("Сейф", PAST["Сейф"][1]) + vault_list(PAST["Сейф"][1]))}
</div></main></div>'''
    return "Rubik", body
V6[5] = ("Кольорові розділи і мапа", "з 2 і 9 · м’яка палітра й Rubik; мапа капіталу пастельними кольорами розділів, під нею Гроші, Цілі, Сейф", a5)

# ---------------------------------------------------------------- 6. Top nav + bento + gallery strip (7 + 6)
def a6():
    ink, mut = "#141414", "#74746F"
    gal = "".join(gal_card(n, t, v, img, ink) for n, t, v, img in GALLERY)
    body = f'''<div class="app" style="background:#EEEDE9;color:{ink}">{topnav(ink, ink, mut, True, LIME, ink)}
<main style="padding:22px 32px 36px">
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));grid-auto-rows:150px;gap:14px">
{T("grid-column:span 2;grid-row:span 2;background:"+ink+";color:#fff;display:flex;flex-direction:column;justify-content:space-between;padding:28px", nw_black(ink, 80))}
{T("background:"+LIME, can_spend(LIME, ink, "rgba(0,0,0,.1)", 30))}
{T("background:#fff", f'<div style="font-size:14px;color:{mut}">Портфель</div><div style="font-size:30px;font-weight:600;margin-top:4px">{eur(96400)}</div><div style="font-size:13px;color:#13794F;font-weight:600">+2,6 % за місяць</div><div style="height:30px;margin-top:6px">{spark([88,89,91,90,92,94,93,96], 200, 30, "#13A37F")}</div>')}
{T("background:#fff", f'<div style="display:flex;justify-content:space-between"><div style="font-size:14px;color:{mut}">Сейф</div>{svg("lock",17)}</div><div style="font-size:30px;font-weight:600;margin-top:4px">16</div><div style="font-size:13px;color:#B7791F">2 документи спливають</div>')}
{T("background:#fff", f'<div style="font-size:14px;color:{mut}">Наступний платіж</div><div style="font-size:30px;font-weight:600;margin-top:4px">{eur(-25)}</div><div style="font-size:13px;color:{mut}">Інтернет · 20 груд. 2026 р.</div>')}
</div>
<div style="display:flex;justify-content:space-between;align-items:baseline;margin:26px 4px 12px"><b style="font-size:19px">Активи</b><span style="font-size:14px;color:{mut}">{eur(ASSETS)} · 9 активів · Усі ›</span></div>
<div style="display:flex;gap:14px">{gal}
<div style="flex:1 1 0;height:180px;border-radius:22px;border:2px dashed rgba(0,0,0,.15);display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:500;color:{mut}">+ Додати актив</div>
</div>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-top:14px">
{T("grid-column:span 2;background:#fff", f'<b style="font-size:16px">Розподіл активів</b><div style="margin:16px 0 12px">{alloc_strip(22,4,8)}</div><div style="display:flex;flex-wrap:wrap;gap:4px 16px;font-size:13px">' + "".join(f'<span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:{c};margin-right:6px"></span>{n} {pct(v,ASSETS)}%</span>' for n,v,c in ALLOC) + '</div>')}
{T("grid-column:span 2;background:#fff", f'<div style="display:flex;justify-content:space-between"><b style="font-size:16px">Останні транзакції</b><span style="font-size:13px;color:{mut}">Усі</span></div>' + "".join(f'<div style="display:flex;justify-content:space-between;font-size:14px;padding:6px 0;border-top:{"0" if i==0 else "1px solid #F0EFEC"};margin-top:{8 if i==0 else 0}px"><span>{m} <span style="color:{mut}">· {c}</span></span><b>{eur(-a)}</b></div>' for i,(m,c,a,d) in enumerate(TX[:3])))}
</div></main></div>'''
    return "Onest", body
V6[6] = ("Меню зверху, бенто і галерея", "з 7 і 6 · меню зверху з лаймовою «+ Додати»; бенто з капіталом, під ним стрічка карток активів із фото", a6)

for k, (title, desc, fn) in V6.items():
    font, body = fn()
    open(os.path.join(OUT, f"X{k:02d}.dc.html"), "w").write(typo(page(f"Спроба 6 · {k} · {title}", font, body)))
print("ok")
