#!/usr/bin/env python3
# Attempt 7: one direction from the owner's MyAssets screenshot (calm white, one teal accent, coloured section icons,
# section hero card = photo with one big rounded corner + centred key number + split + map), shown on three screens.
import os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen5.py")).read()
exec(src[:src.index("for k, (title, desc, fn) in V.items()")])
OUT7 = sys.argv[1]

I.update({
 "globe": '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3Z"/>',
 "car": '<path d="M5 16v-4l2-5h10l2 5v4"/><path d="M3 16h18v3H3z"/><circle cx="7.5" cy="16" r="1"/><circle cx="16.5" cy="16" r="1"/>',
 "users": '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.3-5.5 6.5-5.5s5.7 2 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 14.8c1.6.9 2.6 2.6 3 5.2"/>',
 "pin": '<path d="M12 21s-7-6.1-7-11.5A7 7 0 0 1 19 9.5C19 14.9 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5"/>',
 "list": '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
 "panel": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
 "sort": '<path d="M12 5v14M6 13l6 6 6-6"/>',
 "key": '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3"/>',
 "pie": '<path d="M12 3v9h9a9 9 0 1 1-9-9Z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15Z"/>',
 "receipt": '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2Z"/><path d="M9 8h6M9 12h6"/>',
})

INK, MUT, LINE, TEAL, BG = "#111418", "#6B7280", "#E7E9EC", "#0E7C86", "#F7F7F8"
SHADOW = "0 1px 2px rgba(16,24,40,.05),0 6px 20px rgba(16,24,40,.05)"
SEC = [  # sidebar: (label, icon, colour, active-key)
    ("Головна", "globe", "#374151"), ("Гроші", "wallet", "#16A34A"), None,
    ("Нерухомість", "home", "#2563EB"), ("Авто", "car", "#EA580C"), ("Колекції", "gem", "#B45309"), ("Інвестиції", "chart", "#059669"), ("Крипто", "coin", "#CA8A04"), None,
    ("Бюджет", "pie", "#7C3AED"), ("Цілі", "goal", "#DB2777"), ("Регулярні платежі", "rec", "#0891B2"), None,
    ("Сейф", "lock", TEAL), ("Страхування", "shield", "#DC2626"), ("Учасники простору", "users", "#4B5563"), ("Звіти", "receipt", "#4B5563")]

def css():
    return f""".card{{background:#fff;border:1px solid {LINE};border-radius:18px;box-shadow:{SHADOW}}}
.pill{{display:inline-flex;align-items:center;gap:8px;height:38px;padding:0 16px;border-radius:999px;font-size:14px;font-weight:500;white-space:nowrap}}
.lbl{{font-size:11px;letter-spacing:.12em;color:{MUT};font-weight:500}}
.th{{white-space:nowrap;font-size:13px;font-weight:600;color:#374151;padding:12px 16px;text-align:left;border-bottom:1px solid {LINE};background:#FBFBFC}}
.td{{white-space:nowrap;padding:14px 16px;border-bottom:1px solid #F1F2F4;font-size:14px;vertical-align:middle}}
.chip{{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:999px;border:1px solid {LINE};font-size:12.5px;font-weight:500;background:#fff;white-space:nowrap}}
.dot{{width:7px;height:7px;border-radius:50%;display:inline-block}}"""

def topbar():
    return f'''<header style="height:60px;display:flex;align-items:center;gap:16px;padding:0 20px;border-bottom:1px solid {LINE};background:#fff;box-shadow:0 2px 8px rgba(16,24,40,.04);position:relative;z-index:1">
<span style="color:{INK}">{svg("panel",20)}</span>
<span style="display:flex;align-items:center;gap:8px;font-weight:700;font-size:18px;letter-spacing:.02em;color:{INK}"><span style="width:28px;height:28px;border-radius:8px;background:{TEAL};color:#fff;display:flex;align-items:center;justify-content:center;font-size:15px">W</span>Willowsum</span>
<div style="margin-left:auto;display:flex;align-items:center;gap:10px;height:40px;width:260px;padding:0 8px 0 14px;border:1px solid {LINE};border-radius:999px;color:{MUT};font-size:14px">{svg("search",16)}Пошук або питання…<span style="margin-left:auto;font-size:11px;border:1px solid {LINE};border-radius:999px;padding:2px 7px">⌘K</span></div>
<span style="color:{MUT};position:relative">{svg("bell",19)}<span style="position:absolute;top:-1px;right:-2px;width:7px;height:7px;border-radius:50%;background:#E5484D"></span></span>
<a href="#" class="pill" style="background:{TEAL};color:#fff;height:40px">{svg("plus",16,2.2)}Додати</a>
<img src="{G_MT}" alt="Власник" style="width:36px;height:36px;border-radius:50%;object-fit:cover"></header>'''

def sidebar(active):
    items = ""
    for it in SEC:
        if it is None:
            items += f'<div style="height:1px;background:{LINE};margin:10px 14px"></div>'; continue
        n, ic, c = it
        on = n == active
        items += f'<a href="#" style="display:flex;align-items:center;gap:12px;padding:9px 14px;border-radius:12px;font-size:15px;{"background:#F1F5F5;font-weight:600;color:"+INK if on else "color:#1F2937"}"><span style="color:{c}">{svg(ic,18)}</span>{n}{" <span class=chip style=height:22px;margin-left:auto>BETA</span>" if n=="Звіти" else ""}</a>'
    return f'''<aside style="width:252px;flex:0 0 252px;border-right:1px solid {LINE};padding:18px 10px;display:flex;flex-direction:column;gap:1px;background:#fff">
<a href="#" class="pill" style="justify-content:center;background:{TEAL};color:#fff;height:42px;margin-bottom:14px">{svg("plus",16,2.2)}Додати</a>
<div style="display:flex;align-items:center;gap:10px;padding:8px 14px 12px;font-size:14px;color:{MUT}"><img src="{COVER}" alt="" style="width:26px;height:26px;border-radius:8px;object-fit:cover">Простір «Дім» ▾</div>
{items}
<div style="margin-top:auto;padding:14px 14px 0"><div style="height:5px;border-radius:5px;background:#EEF0F2"><div style="width:9%;height:5px;border-radius:5px;background:{TEAL}"></div></div><div style="font-size:12px;color:{MUT};margin-top:6px">Сейф: 1,4 ГБ з 15 ГБ</div></div></aside>'''

def frame(active, main):
    return f'''<div class="app" style="background:{BG};color:{INK}">{topbar()}
<div style="display:flex;min-height:calc(100% - 60px)">{sidebar(active)}
<main style="flex:1;min-width:0;padding:20px 30px 40px">{main}</main></div></div>'''

def page_head(title, right=None):
    right = right or f'<span style="font-size:14px;color:{MUT}">Валюта</span><span class="pill" style="border:1px solid {LINE};height:36px">EUR ▾</span>'
    return f'<div style="display:flex;justify-content:flex-end;align-items:center;gap:10px">{right}</div><h1 style="margin:6px 0 18px;font-size:30px;font-weight:700;letter-spacing:-.01em">{title}</h1>'

def mapcard(title, pins, note):
    dots = "background-image:radial-gradient(#D5DAE0 1.2px,transparent 1.3px);background-size:9px 9px"
    pinhtml = "".join(f'<span style="position:absolute;left:{x}%;top:{y}%;transform:translate(-50%,-100%);display:flex;flex-direction:column;align-items:center"><span style="background:#fff;border:1px solid {LINE};border-radius:999px;padding:2px 8px;font-size:12px;font-weight:600;box-shadow:{SHADOW};white-space:nowrap">{lab}</span><span style="color:{TEAL}">{svg("pin",22,2)}</span></span>' for x, y, lab in pins)
    return f'''<div style="display:flex;flex-direction:column;height:100%"><div class="lbl">{title}</div>
<div style="flex:1;margin-top:12px;border-radius:12px;background:#F4F6F8;position:relative;overflow:hidden"><div style="position:absolute;inset:14px 18px;border-radius:40% 55% 45% 50%;{dots};opacity:.9"></div>{pinhtml}</div>
<div style="font-size:12.5px;color:#C2700B;text-align:right;margin-top:8px">{note}</div></div>'''

def hero(img, img_label, img_icon, chip, value, value_label, split, actions, right):
    return f'''<section class="card" style="display:grid;grid-template-columns:330px 1fr 330px;gap:0;overflow:hidden;height:254px;border-radius:22px">
<div style="position:relative;border-radius:96px 0 0 0;overflow:hidden;margin:0"><img src="{img}" alt="{img_label}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"><div style="position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,0) 45%,rgba(0,0,0,.55))"></div>
<div style="position:absolute;left:22px;bottom:20px;color:#fff;display:flex;align-items:center;gap:10px;font-size:20px;font-weight:500">{svg(img_icon,20)}{img_label}</div></div>
<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;padding:18px 26px;text-align:center">
<span class="chip" style="background:#F6F7F8;border:0">{chip}</span>
<div style="font-size:40px;font-weight:400;letter-spacing:-.01em;margin-top:10px">{value}</div><div class="lbl" style="margin-top:2px">{value_label}</div>
<div style="width:100%;border-top:1px dashed {LINE};margin:14px 0 10px"></div>
<div style="display:grid;grid-template-columns:1fr 1px 1fr;width:100%;align-items:center">{split[0]}<span style="height:38px;background:{LINE}"></span>{split[1]}</div>
<div style="display:flex;gap:8px;margin-top:14px">{actions}</div></div>
<div style="padding:18px 22px 14px">{right}</div></section>'''

def split_cell(lbl, val, muted=False):
    return f'<div><div class="lbl">{lbl}</div><div style="font-size:19px;font-weight:500;margin-top:2px;{"color:"+MUT if muted else ""}">{val}</div></div>'

def toolbar(filters, cta):
    return f'''<div style="display:flex;align-items:center;gap:10px;padding:16px 16px 12px">
<div style="flex:1;display:flex;align-items:center;gap:10px;height:42px;padding:0 14px;border-radius:999px;background:#F4F5F7;color:{MUT};font-size:14px">{svg("search",16)}Пошук…</div>
<span style="color:{INK}">{svg("sort",17)}</span>
<span style="display:flex;background:#F4F5F7;border-radius:999px;padding:4px"><span style="width:38px;height:32px;border-radius:999px;background:#fff;box-shadow:{SHADOW};display:flex;align-items:center;justify-content:center">{svg("list",16)}</span><span style="width:38px;height:32px;display:flex;align-items:center;justify-content:center;color:{MUT}">{svg("grid",16)}</span></span>
{"".join(f'<span class="pill" style="padding:0 10px">{f} <span style="font-size:10px">▾</span></span>' for f in filters)}
<span style="color:{MUT}">{svg("dots",18)}</span>
<a href="#" class="pill" style="background:{INK};color:#fff;height:40px">{svg("plus",15,2.2)}{cta} <span style="font-size:10px;margin-left:4px">▾</span></a></div>'''

def table(cols, rows, widths):
    head = "".join(f'<th class="th" style="width:{w};{"text-align:right" if i==len(cols)-1 else ""}">{c}</th>' for i, (c, w) in enumerate(zip(cols, widths)))
    body = "".join("<tr>" + "".join(f'<td class="td" style="{"text-align:right" if i==len(r)-1 else ""}">{c}</td>' for i, c in enumerate(r)) + "</tr>" for r in rows)
    return f'<div style="margin:0 16px;border:1px solid {LINE};border-radius:14px;overflow:hidden"><table style="width:100%;border-collapse:collapse">{"<tr>"+head+"</tr>"}{body}</table></div>'

def avatar(text, c):
    return f'<span style="width:38px;height:38px;flex:0 0 38px;border-radius:50%;background:{c}14;color:{c};display:flex;align-items:center;justify-content:center">{text}</span>'

def name_cell(icon, c, title, sub, sublink=False):
    return f'<div style="display:flex;align-items:center;gap:12px">{avatar(svg(icon,18), c)}<div><div style="font-weight:600">{title}</div><div style="font-size:13px;color:{"#2563EB" if sublink else MUT}">{sub}</div></div></div>'

def pos_cell(chip, value, p, color, under_l, under_r):
    return (f'<div style="display:inline-flex;flex-direction:column;align-items:stretch;min-width:220px"><div style="display:flex;justify-content:flex-end;align-items:center;gap:10px">{chip}<b>{value}</b></div>'
            f'<div style="margin-top:8px">{plainbar(p, color, 5, "#EEF0F2")}</div><div style="display:flex;justify-content:space-between;font-size:12px;color:{MUT};margin-top:4px"><span>{under_l}</span><span>{under_r}</span></div></div>')

# ================================================================ Y1 · Огляд (MyAssets global dashboard pattern)
def donut(parts, size=150, sw=16):
    import math
    r = (size - sw) / 2; c = 2 * math.pi * r; tot = sum(v for _, v, _ in parts); off = 0; segs = ""
    for n, v, col in parts:
        L = c * v / tot; gap = 4 if len(parts) > 1 else 0
        segs += f'<circle r="{r}" fill="none" stroke="{col}" stroke-width="{sw}" stroke-linecap="round" stroke-dasharray="{max(L-gap-sw*0.6,1):.1f} {c:.1f}" stroke-dashoffset="{-off:.1f}" transform="rotate(-90)"/>'
        off += L
    return f'<svg width="{size}" height="{size}" viewBox="{-size/2} {-size/2} {size} {size}" aria-hidden="true">{segs}</svg>'

def money_dim(n):
    s = eur(n); num, cur = s.rsplit(NB, 1)
    return f'{num}<span style="color:#9AA1AB">,00</span>{NB}{cur}'

BLUES = ["#1E3A8A", "#2563EB", "#3B82F6", "#60A5FA", "#93C5FD", "#BFDBFE"]
REDS = ["#B91C1C", "#EF4444"]
def alloc_card(title, parts, total_label, total):
    legend = "".join(f'<div style="display:flex;align-items:center;gap:8px;font-size:13.5px;padding:3px 0"><span class="dot" style="background:{c}"></span>{n} · {eur(v)}</div>' for n, v, c in parts)
    return f'''<section class="card" style="padding:18px 22px"><div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:15px">{title}</b><span style="display:flex;border:1px solid {LINE};border-radius:10px;overflow:hidden"><span style="padding:5px 8px;background:#F4F5F7">{svg("pie",15)}</span><span style="padding:5px 8px;color:{MUT}">{svg("chart",15)}</span></span></div>
<div style="display:flex;align-items:center;gap:34px;margin:12px 0 10px 18px">{donut(parts)}<div>{legend}</div></div>
<div style="display:flex;justify-content:space-between;font-size:13px;color:{MUT};border-top:1px solid #F1F2F4;padding-top:10px"><span>{total_label}</span><b style="color:{INK}">{eur(total)}</b></div></section>'''

def thumb(img, n, ic, c):
    if img:
        return f'<img src="{img}" alt="{n}" style="width:40px;height:40px;border-radius:50%;object-fit:cover">'
    return avatar(svg(ic, 17), c)

def sum_card(icon, label, value, col, neg=False):
    return f'''<a href="#" style="display:block;border:1px dashed #D9DDE2;border-radius:14px;padding:14px 16px"><div style="display:flex;justify-content:space-between;align-items:center"><span class="lbl" style="display:flex;align-items:center;gap:6px;color:#4B5563">{svg(icon,13)}{label}</span><span style="color:{MUT}">↗</span></div>
<div style="display:flex;align-items:baseline;gap:6px;margin-top:8px;padding-left:10px;border-left:3px solid {col}"><span style="font-size:22px;{"color:#B42318" if neg else ""}">{value}</span><span class="lbl" style="font-size:9.5px">ЧИСТА</span></div></a>'''

def y1():
    nw = f'''<section class="card" style="padding:22px 24px;display:flex;align-items:center;gap:20px">
<div style="flex:1"><div class="lbl">ЧИСТИЙ КАПІТАЛ · ПРОСТІР «ДІМ»</div><div style="font-size:40px;font-weight:600;letter-spacing:-.01em;margin-top:6px">{money_dim(NW)}</div>
<div style="font-size:13.5px;color:#067647;margin-top:2px">↗ +3{NB}140{NB}€ · +0,8 % за грудень</div></div>
<div style="width:1px;height:64px;background:{LINE}"></div>
{"".join(f'<div style="border:1px solid {LINE};background:#FAFAFB;border-radius:12px;padding:12px 16px;min-width:150px"><div class="lbl">{a}</div><div style="font-size:19px;font-weight:600;margin-top:4px">{b}</div></div>' for a,b in [("АКТИВИ", eur(ASSETS)), ("ЗОБОВ’ЯЗАННЯ", eur(LIABS))])}</section>'''
    aparts = [(n, v, BLUES[i]) for i, (n, v, c) in enumerate(ALLOC)]
    lparts = [("Іпотека · нерухомість", 79300, REDS[0]), ("Автокредит · авто", 7220, REDS[1])]
    sums = [("home", "НЕРУХОМІСТЬ", eur(230700), "#2563EB"), ("chart", "ІНВЕСТИЦІЇ", eur(96400), "#059669"), ("wallet", "ГРОШІ", eur(41800), "#16A34A"),
            ("car", "АВТО", eur(17280), "#EA580C"), ("gem", "КОЛЕКЦІЇ", eur(18200), "#B45309"), ("coin", "КРИПТО", eur(8000), "#CA8A04")]
    sumgrid = "".join(sum_card(*s) for s in sums)
    budget = f'''<section class="card" style="padding:18px 22px"><div style="display:flex;justify-content:space-between;align-items:center"><span class="lbl" style="display:flex;gap:6px;align-items:center;color:#4B5563"><span style="color:#7C3AED">{svg("pie",14)}</span>БЮДЖЕТ ГРУДНЯ</span><span style="color:{MUT}">↗</span></div>
<div style="display:flex;align-items:baseline;gap:10px;margin-top:10px"><span style="font-size:28px;font-weight:600">{eur(3802)}</span><span class="lbl" style="font-size:9.5px">МОЖНА ВИТРАТИТИ</span></div>
<div style="margin-top:10px">{bar(*SPEND_USED, 6, "#EEF0F2")}</div><div style="display:flex;justify-content:space-between;font-size:12.5px;color:{MUT};margin-top:6px"><span>витрачено {eur(2638)} з {eur(3170)}</span><span>190{NB}€ на день</span></div></section>'''
    recent = f'''<section class="card" style="padding:18px 22px"><div style="display:flex;justify-content:space-between;align-items:center"><span class="lbl" style="color:#4B5563">НЕЩОДАВНО ДОДАНІ</span><span style="color:{MUT}">→</span></div>
{"".join(f'<div style="display:flex;gap:12px;align-items:center;padding:9px 0;border-top:{"0" if i==0 else "1px solid #F1F2F4"};margin-top:{8 if i==0 else 0}px">{thumb(img, n, ic, c)}<div style="flex:1;min-width:0"><div style="font-size:14px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{n}</div><div style="font-size:12.5px;color:{MUT}">{k} · <b style="color:{INK};font-weight:500">{eur(v)}</b> <span style="color:{"#067647" if ch.startswith("+") else "#B42318"}">{ch}</span></div></div><span style="color:{MUT}">↗</span></div>' for i,(n,k,v,ch,img,ic,c) in enumerate([("Квартира на Подолі","Нерухомість",262000,"+4,8 %",COVER,"home","#2563EB"),("VWCE · IBKR","ETF",62100,"+2,6 %",None,"chart","#059669"),("Годинник Seiko 1972","Колекції",5600,"−1,2 %",None,"gem","#B45309")]))}</section>'''
    vault = f'''<section class="card" style="padding:18px 22px"><div style="display:flex;justify-content:space-between;align-items:center"><span class="lbl" style="display:flex;gap:6px;align-items:center;color:#4B5563"><span style="color:{TEAL}">{svg("lock",14)}</span>СЕЙФ</span><span class="chip"><span class="dot" style="background:#F79009"></span>2 спливають</span></div>
{"".join(f'<div style="display:flex;justify-content:space-between;font-size:14px;padding:9px 0;border-top:{"0" if i==0 else "1px solid #F1F2F4"};margin-top:{8 if i==0 else 0}px"><span>{n}</span><span style="color:{MUT}">{d}</span></div>' for i,(n,d) in enumerate([("Паспорт Олени","до 3 лют. 2027 р."),("Поліс авто","до 28 груд. 2026 р."),("Свідоцтво на квартиру","безстроково")]))}</section>'''
    main = (page_head("Огляд") + nw +
            f'<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:16px">{alloc_card("Розподіл активів", aparts, "Разом, EUR", ASSETS)}{alloc_card("Розподіл зобов’язань", lparts, "Разом, EUR", LIABS)}</div>'
            f'<section class="card" style="padding:18px 22px;margin-top:16px"><div class="lbl" style="color:#4B5563">ЧИСТА ВАРТІСТЬ ЗА КАТЕГОРІЯМИ</div><div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-top:12px">{sumgrid}</div>'
            f'<div style="font-size:12px;color:{MUT};margin-top:12px">Зобов’язання, прив’язані до активу (іпотека до квартири, автокредит до авто), віднято в його категорії.</div></section>'
            f'<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin-top:16px">{budget}{recent}{vault}</div>')
    return "Onest", frame("Головна", main)

# ================================================================ Y2 · Нерухомість (MyAssets category page pattern)
def folder_card(name, people, assets, docs, value):
    cnt = lambda ic, n: f'<span style="display:inline-flex;align-items:center;gap:4px"><span style="width:24px;height:24px;border-radius:50%;background:#F1F2F4;display:inline-flex;align-items:center;justify-content:center;color:{MUT}">{svg(ic,12)}</span>{n}</span>'
    return f'''<div class="card" style="padding:14px 16px;box-shadow:none"><div style="display:flex;align-items:center;gap:8px;font-size:14px;font-weight:500"><span style="color:#2563EB">{svg("doc",16)}</span>{name}</div>
<div style="display:flex;align-items:center;gap:10px;margin-top:12px;font-size:13px">{cnt("users",people)}{cnt("grid",assets)}{cnt("doc",docs)}</div><div style="border-top:1px solid #F1F2F4;margin-top:12px;padding-top:10px;font-weight:600">{value}</div></div>'''

def gain_chip(t):
    up = t.startswith("+")
    return f'<span class="chip" style="height:22px;color:{"#067647" if up else "#B42318"};border-color:{"#ABEFC6" if up else "#FECDCA"};background:{"#ECFDF3" if up else "#FEF3F2"}">{"↗" if up else "↘"} {t}</span>'

def y2():
    right = mapcard("ЛОКАЦІЇ АКТИВІВ", [(58, 46, "Київ, Поділ"), (36, 64, "Ворзель")], "2 регіони · 2 об’єкти").replace('color:#C2700B', 'color:'+MUT)
    h = hero(COVER, "Нерухомість", "home", f'{svg("grid",14)} <b>3</b> <span class=lbl>У ГРУПІ</span>', money(230700, .6), "ЧИСТА ВАРТІСТЬ",
             [split_cell("АКТИВИ", eur(310000)), split_cell("ЗОБОВ’ЯЗАННЯ", eur(79300), True)],
             f'<span class="pill" style="background:#F4F5F7">Доступ {svg("key",15)}</span><span class="pill" style="border:1px solid {LINE}">Розподіл ▾</span>', right)
    th = lambda: None
    rows = [
        [f'<div style="display:flex;align-items:center;gap:12px"><img src="{COVER}" alt="Квартира на Подолі" style="width:40px;height:40px;border-radius:50%;object-fit:cover"><div><div style="font-weight:600">Квартира на Подолі</div><div style="font-size:13px;color:{MUT}">Київ · 74 м²</div></div></div>',
         "14 бер. 2019 р.", eur(185000), eur(262000), f'<div style="text-align:right"><div>{eur(77000, "+")}</div>{gain_chip("+41,6 %")}</div>', f'<span style="color:{MUT}">жовт. 2025 р.</span>'],
        [name_cell("home", "#2563EB", "Будинок у Ворзелі", "Київська обл. · 120 м²"), "2 лип. 2021 р.", eur(52000), eur(48000), f'<div style="text-align:right"><div>{eur(-4000)}</div>{gain_chip("−7,7 %")}</div>', f'<span style="color:{MUT}">вер. 2026 р.</span>'],
        [name_cell("building", "#B42318", "Іпотека — квартира", "ПриватБанк · до 2034 р."), "14 бер. 2019 р.", eur(-120000), eur(-79300), f'<div style="text-align:right;color:{MUT}">66 % залишилось</div>', f'<span style="color:{MUT}">груд. 2026 р.</span>'],
    ]
    t = table(["Назва", "Придбано", "Ціна придбання", "Поточна", "Прибуток", "Оновлено ↓"], rows, ["31%", "15%", "15%", "13%", "14%", "12%"])
    seg = f'<div style="display:flex;padding:16px 16px 0"><span style="display:flex;background:#F4F5F7;border-radius:10px;padding:3px;font-size:13px"><span style="padding:6px 12px;border-radius:8px;background:#fff;box-shadow:{SHADOW};font-weight:600">Упорядковано</span><span style="padding:6px 12px;color:{MUT}">Усі активи</span></span></div>'
    folders = f'''<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 16px 12px"><b style="font-size:15px">˅ Підгрупи</b><span style="font-size:14px">{svg("plus",13,2)} Нова підгрупа</span></div>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;padding:0 16px 16px">{folder_card("Наше житло", 2, 1, 6, eur(182700))}{folder_card("Здаємо в оренду", 0, 1, 3, eur(48000))}{folder_card("На продаж", 0, 0, 0, eur(0))}{folder_card("Для оцінки", 0, 1, 1, eur(262000))}</div>'''
    crumbs = f'<div style="display:flex;align-items:center;gap:8px;font-size:13.5px;color:#374151;margin-bottom:-26px">{svg("home",15)}Активи › Нерухомість</div>'
    main = (crumbs + page_head("Нерухомість") + h +
            f'<section class="card" style="margin-top:20px;padding-bottom:16px">{seg}{toolbar([], "Додати до групи")}{folders}{t}</section>')
    return "Onest", frame("Нерухомість", main)

# ================================================================ Y3 · Бюджет
def y3():
    # right block: pace chart (spent vs plan) instead of a map
    W, H = 280, 120
    cum = [1290, 1430, 1525, 1685, 1805, 1890, 2040, 2100, 2275, 2385, 2515, 2638]
    sx = lambda i: i / 30 * W; sy = lambda v: H - v / 3400 * H
    pts = " ".join(f"{sx(i):.1f},{sy(v):.1f}" for i, v in enumerate(cum))
    chart = f'''<div style="display:flex;flex-direction:column;height:100%"><div class="lbl">ТЕМП МІСЯЦЯ</div>
<svg viewBox="0 0 {W} {H+18}" width="100%" style="margin-top:12px;flex:1" role="img" aria-label="Витрати проти плану"><rect x="0" y="0" width="{W}" height="{H}" rx="10" fill="#F4F6F8"/>
<line x1="0" y1="{sy(1290):.1f}" x2="{W}" y2="{sy(3170):.1f}" stroke="#9AA4B2" stroke-dasharray="4 4"/><polyline points="{pts}" fill="none" stroke="{TEAL}" stroke-width="2.5"/><circle cx="{sx(11):.1f}" cy="{sy(2638):.1f}" r="4.5" fill="#fff" stroke="{TEAL}" stroke-width="2.5"/>
<text x="0" y="{H+14}" font-size="10.5" fill="{MUT}">1 груд. 2026 р.</text><text x="{W}" y="{H+14}" font-size="10.5" fill="{MUT}" text-anchor="end">31 груд. 2026 р.</text></svg>
<div style="font-size:12.5px;color:#067647;text-align:right;margin-top:6px">на 210{NB}€ нижче плану на сьогодні</div></div>'''
    tabs = "".join(f'<span style="padding:7px 14px;border-radius:999px;font-size:14px;{"background:#fff;box-shadow:"+SHADOW+";font-weight:600" if i==0 else "color:"+MUT}">{t}</span>' for i, t in enumerate(["Бюджет", "План", "Порівняння", "Тренд", "Грошовий потік"]))
    head_right = f'<span style="display:flex;background:#F4F5F7;border-radius:999px;padding:4px;margin-right:auto">{tabs}</span><span class="pill" style="border:1px solid {LINE};height:36px">‹ Грудень 2026 ›</span>'
    h = hero(G_SAV, "Бюджет", "pie", f'{svg("pie",14)} <b>7</b> <span class=lbl>КАТЕГОРІЙ</span>', money(3802, .6), "МОЖНА ВИТРАТИТИ ДО 31 ГРУДНЯ",
             [split_cell("ВИТРАЧЕНО", eur(2638)), split_cell("ЛІМІТИ", eur(3170), True)],
             f'<span class="pill" style="background:#F4F5F7">{svg("move",15)}Перенести ліміт</span><span class="pill" style="border:1px solid {LINE}">{svg("sliders",15)}Ліміти</span>', chart)
    C = [("Дім", "home", "#2563EB", 1180, 1300, "обов’язкова"), ("Продукти", "cart", "#16A34A", 612, 800, "обов’язкова"), ("Діти", "kid", "#EA580C", 310, 400, "обов’язкова"),
         ("Кафе і ресторани", "cup", "#DB2777", 284, 250, "необов’язкова"), ("Транспорт", "bus", "#0891B2", 96, 150, "необов’язкова"), ("Розваги", "star", "#7C3AED", 92, 150, "необов’язкова"), ("Здоров'я", "heart", "#DC2626", 64, 120, "обов’язкова")]
    def state(s, l):
        if s > l: return f'<span class="chip"><span class="dot" style="background:{OVER[over_level(s-l)-1]}"></span>Перевищено</span>'
        if s / l >= .9: return f'<span class="chip"><span class="dot" style="background:{usage_color(95)}"></span>Майже вичерпано</span>'
        return f'<span class="chip"><span class="dot" style="background:{usage_color(s/l*100)}"></span>Є залишок</span>'
    rows = [[name_cell(ic, c, n, k), state(s, l), f'<span style="color:{MUT}">{eur(s)} з {eur(l)}</span>',
             f'<div style="display:inline-flex;flex-direction:column;min-width:220px"><div style="text-align:right;font-weight:600;{"color:#B42318" if s>l else ""}">{eur(l-s)}</div><div style="margin-top:8px">{bar(s,l,5,"#EEF0F2")}</div><div style="display:flex;justify-content:space-between;font-size:12px;color:{MUT};margin-top:4px"><span>{round(s/l*100)} % ліміту</span><span>{"понад ліміт" if s>l else "залишок"}</span></div></div>']
            for n, ic, c, s, l, k in sorted(C, key=lambda x: -x[3] / x[4])]
    t = table(["Категорія", "Стан", "Витрачено", "Залишок"], rows, ["36%", "20%", "18%", "26%"])
    main = (page_head("Бюджет", head_right) + h +
            f'<section class="card" style="margin-top:20px;padding-bottom:16px">{toolbar(["Усі групи", "Усі учасники"], "Нова витрата")}<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 16px 12px"><b style="font-size:16px">Категорії</b><span style="font-size:14px;color:{MUT}">залишилось <b style="color:{INK}">{eur(532)}</b> з {eur(3170)}</span></div>{t}</section>')
    return "Onest", frame("Бюджет", main)

for k, (title, fn) in {1: ("Огляд", y1), 2: ("Нерухомість", y2), 3: ("Бюджет", y3)}.items():
    font, body = fn()
    open(os.path.join(OUT7, f"Y{k:02d}.dc.html"), "w").write(typo(page(f"Спроба 7 · {title}", font, body, css())))
print("ok")
