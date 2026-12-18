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

def sum_card(icon, label, value, col, neg=False):
    return f'''<a href="#" style="display:block;border:1px dashed #D9DDE2;border-radius:14px;padding:14px 16px"><div style="display:flex;justify-content:space-between;align-items:center"><span class="lbl" style="display:flex;align-items:center;gap:6px;color:#4B5563">{svg(icon,13)}{label}</span><span style="color:{MUT}">↗</span></div>
<div style="display:flex;align-items:baseline;gap:6px;margin-top:8px;padding-left:10px;border-left:3px solid {col}"><span style="font-size:21px;{"color:#B42318" if neg else ""}">{value}</span><span class="lbl" style="font-size:9.5px">ЧИСТА</span></div></a>'''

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
{"".join(f'<div style="display:flex;gap:12px;align-items:center;padding:9px 0;border-top:{"0" if i==0 else "1px solid #F1F2F4"};margin-top:{8 if i==0 else 0}px">{f"<img src={img} alt=\\"{n}\\" style=width:40px;height:40px;border-radius:50%;object-fit:cover>" if img else avatar(svg(ic,17), c)}<div style="flex:1;min-width:0"><div style="font-size:14px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{n}</div><div style="font-size:12.5px;color:{MUT}">{k} · <b style="color:{INK};font-weight:500">{eur(v)}</b> <span style="color:{"#067647" if ch.startswith("+") else "#B42318"}">{ch}</span></div></div><span style="color:{MUT}">↗</span></div>' for i,(n,k,v,ch,img,ic,c) in enumerate([("Квартира на Подолі","Нерухомість",262000,"+4,8 %",COVER,"home","#2563EB"),("VWCE · IBKR","ETF",62100,"+2,6 %",None,"chart","#059669"),("Годинник Seiko 1972","Колекції",5600,"−1,2 %",None,"gem","#B45309")]))}</section>'''
    vault = f'''<section class="card" style="padding:18px 22px"><div style="display:flex;justify-content:space-between;align-items:center"><span class="lbl" style="display:flex;gap:6px;align-items:center;color:#4B5563"><span style="color:{TEAL}">{svg("lock",14)}</span>СЕЙФ</span><span class="chip"><span class="dot" style="background:#F79009"></span>2 спливають</span></div>
{"".join(f'<div style="display:flex;justify-content:space-between;font-size:14px;padding:9px 0;border-top:{"0" if i==0 else "1px solid #F1F2F4"};margin-top:{8 if i==0 else 0}px"><span>{n}</span><span style="color:{MUT}">{d}</span></div>' for i,(n,d) in enumerate([("Паспорт Олени","до 3 лют. 2027 р."),("Поліс авто","до 28 груд. 2026 р."),("Свідоцтво на квартиру","безстроково")]))}</section>'''
    main = (page_head("Огляд") + nw +
            f'<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:16px">{alloc_card("Розподіл активів", aparts, "Разом, EUR", ASSETS)}{alloc_card("Розподіл зобов’язань", lparts, "Разом, EUR", LIABS)}</div>'
            f'<section class="card" style="padding:18px 22px;margin-top:16px"><div class="lbl" style="color:#4B5563">ЧИСТА ВАРТІСТЬ ЗА КАТЕГОРІЯМИ</div><div style="display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px;margin-top:12px">{sumgrid}</div>'
            f'<div style="font-size:12px;color:{MUT};margin-top:12px">Зобов’язання, прив’язані до активу (іпотека до квартири, автокредит до авто), віднято в його категорії.</div></section>'
            f'<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin-top:16px">{budget}{recent}{vault}</div>')
    return "Onest", frame("Головна", main)

# ================================================================ Y2 · Нерухомість (MyAssets category page pattern)
def folder_card(name, people, assets, docs, value):
    cnt = lambda ic, n: f'<span style="display:inline-flex;align-items:center;gap:4px"><span style="width:24px;height:24px;border-radius:50%;background:#F1F2F4;display:inline-flex;align-items:center;justify-content:center;color:{MUT}">{svg(ic,12)}</span>{n}</span>'
    return f'''<div class="card" style="padding:14px 16px;box-shadow:none"><div style="display:flex;align-items:center;gap:8px;font-size:14px;font-weight:500"><span style="color:#2563EB">{svg("doc",16)}</span>{name}</div>
<div style="display:flex;align-items:center;gap:10px;margin-top:12px;font-size:13px">{cnt("users",people)}{cnt("grid",assets)}{cnt("doc",docs)}<span style="width:1px;height:22px;background:{LINE};margin:0 4px"></span><b style="margin-left:auto">{value}</b></div></div>'''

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
         "14 бер. 2019 р.", "1", eur(185000), eur(262000), f'<div style="text-align:right"><div>{eur(77000, "+")}</div>{gain_chip("+41,6 %")}</div>', f'<span style="color:{MUT}">14 міс. тому</span>'],
        [name_cell("home", "#2563EB", "Будинок у Ворзелі", "Київська обл. · 120 м²"), "2 лип. 2021 р.", "1", eur(52000), eur(48000), f'<div style="text-align:right"><div>{eur(-4000)}</div>{gain_chip("−7,7 %")}</div>', f'<span style="color:{MUT}">3 міс. тому</span>'],
        [name_cell("building", "#B42318", "Іпотека — квартира на Подолі", "ПриватБанк · до 2034 р."), "14 бер. 2019 р.", "—", eur(-120000), eur(-79300), f'<div style="text-align:right;color:{MUT}">66 % залишилось</div>', f'<span style="color:{MUT}">5 груд. 2026 р.</span>'],
    ]
    t = table(["Назва", "Дата придбання", "К-сть", "Вартість придбання", "Поточна вартість", "Прибуток / збиток", "Оновлено ↓"], rows, ["28%", "14%", "7%", "14%", "14%", "13%", "10%"])
    seg = f'<div style="display:flex;padding:16px 16px 0"><span style="display:flex;background:#F4F5F7;border-radius:10px;padding:3px;font-size:13px"><span style="padding:6px 12px;border-radius:8px;background:#fff;box-shadow:{SHADOW};font-weight:600">Упорядковано</span><span style="padding:6px 12px;color:{MUT}">Усі активи</span></span></div>'
    folders = f'''<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 16px 12px"><b style="font-size:15px">˅ Підгрупи</b><span style="font-size:14px">{svg("plus",13,2)} Нова підгрупа</span></div>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;padding:0 16px 16px">{folder_card("Наше житло", 2, 1, 6, eur(182700))}{folder_card("Здаємо в оренду", 0, 1, 3, eur(48000))}{folder_card("На продаж", 0, 0, 0, eur(0))}{folder_card("Для оцінки", 0, 1, 1, eur(262000))}</div>'''
    crumbs = f'<div style="display:flex;align-items:center;gap:8px;font-size:13.5px;color:#374151;margin-bottom:-26px">{svg("home",15)}Активи › Нерухомість</div>'
    main = (crumbs + page_head("Нерухомість") + h +
            f'<section class="card" style="margin-top:20px;padding-bottom:16px">{seg}{toolbar([], "Додати до групи")}{folders}{t}</section>')
    return "Onest", frame("Нерухомість", main)
