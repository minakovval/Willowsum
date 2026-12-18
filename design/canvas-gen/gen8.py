#!/usr/bin/env python3
# Attempt 8: keep the feel of attempt 7 (white, calm, big numbers + small caps labels, photos, assets as a collection)
# but in Willowsum's own language: top navigation, full-bleed photo banner with frosted panel, collection shelf of
# category cards, object cards instead of tables, willow-green accent.
import os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen7.py")).read()
exec(src[:src.index("# ================================================================ Y1")])
OUT8 = sys.argv[1]

ACC, ACC_BG = "#2E6B57", "#EAF2EE"
INK, MUT, LINE = "#15181C", "#6E7480", "#E8E8EC"
SH = "0 1px 2px rgba(20,24,30,.04),0 8px 24px rgba(20,24,30,.05)"

def css8():
    return f""".c{{background:#fff;border:1px solid {LINE};border-radius:20px;box-shadow:{SH}}}
.k{{font-size:11px;letter-spacing:.14em;color:{MUT};font-weight:500;text-transform:uppercase}}
.btn{{display:inline-flex;align-items:center;gap:8px;height:40px;padding:0 18px;border-radius:12px;font-size:14px;font-weight:500;white-space:nowrap}}
.glass{{background:rgba(255,255,255,.14);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border:1px solid rgba(255,255,255,.28);border-radius:16px;color:#fff}}
.tag{{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 10px;border-radius:8px;font-size:12.5px;font-weight:500;white-space:nowrap}}
.num{{font-variant-numeric:tabular-nums}}"""

NAV = ["Головна", "Гроші", "Активи", "Планування", "Ще"]
def header(active):
    nav = "".join(f'<a href="#" style="position:relative;padding:22px 2px;font-size:15px;{"color:"+INK+";font-weight:600" if n==active else "color:"+MUT}">{n}{f"<span style=position:absolute;left:0;right:0;bottom:-1px;height:2px;background:{INK};border-radius:2px></span>" if n==active else ""}</a>' for n in NAV)
    ib = lambda ic: f'<span style="width:40px;height:40px;border-radius:12px;border:1px solid {LINE};display:flex;align-items:center;justify-content:center;color:{INK}">{svg(ic,18)}</span>'
    return f'''<header style="height:68px;display:flex;align-items:center;gap:36px;padding:0 40px;border-bottom:1px solid {LINE};background:#fff">
<span style="display:flex;align-items:center;gap:10px;font-weight:600;font-size:18px;letter-spacing:-.01em"><svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><path d="M13 2c6 5 6 17 0 22C7 19 7 7 13 2Z" fill="{ACC}"/><path d="M13 7v17" stroke="#fff" stroke-width="1.6"/></svg>Willowsum</span>
<nav style="display:flex;gap:30px;height:68px;align-items:center">{nav}</nav>
<div style="margin-left:auto;display:flex;gap:10px;align-items:center">{ib("search")}{ib("eye")}<span style="position:relative">{ib("bell")}<span style="position:absolute;top:9px;right:10px;width:7px;height:7px;border-radius:50%;background:#E5484D;border:2px solid #fff"></span></span>
<a href="#" class="btn" style="background:{ACC};color:#fff">{svg("plus",16,2.2)}Додати</a>
<span style="display:flex;align-items:center;gap:10px;padding-left:10px;border-left:1px solid {LINE};margin-left:4px"><img src="{G_MT}" alt="" style="width:36px;height:36px;border-radius:12px;object-fit:cover"><span style="line-height:1.2"><span style="display:block;font-size:14px;font-weight:600">Дім</span><span style="font-size:12px;color:{MUT}">3 учасники</span></span></span></div></header>'''

def frame8(active, main):
    return f'<div class="app" style="background:#FAFAFA;color:{INK}">{header(active)}<main style="max-width:1200px;margin:0 auto;padding:26px 40px 48px">{main}</main></div>'

def banner(img, alt, kicker, value, under, stats, h=300, top_right=""):
    st = "".join(f'<div style="padding:0 20px;{"border-left:1px solid rgba(255,255,255,.25)" if i else ""}"><div class="k" style="color:rgba(255,255,255,.75)">{a}</div><div class="num" style="font-size:20px;font-weight:500;margin-top:4px">{b}</div></div>' for i, (a, b) in enumerate(stats))
    return f'''<section style="position:relative;height:{h}px;border-radius:24px;overflow:hidden;color:#fff">
<img src="{img}" alt="{alt}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover">
<div style="position:absolute;inset:0;background:linear-gradient(90deg,rgba(14,20,18,.78) 0%,rgba(14,20,18,.45) 45%,rgba(14,20,18,.05) 100%)"></div>
<div style="position:absolute;top:22px;right:22px;display:flex;gap:8px">{top_right}</div>
<div style="position:absolute;left:36px;bottom:32px"><div class="k" style="color:rgba(255,255,255,.8)">{kicker}</div>
<div class="num" style="font-size:60px;font-weight:300;letter-spacing:-.02em;line-height:1.05;margin-top:8px">{value}</div><div style="margin-top:10px;font-size:14px;color:rgba(255,255,255,.88)">{under}</div></div>
<div class="glass" style="position:absolute;right:22px;bottom:22px;display:flex;padding:16px 4px">{st}</div></section>'''

def gchip(t):
    return f'<span class="glass" style="display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 14px;border-radius:10px;font-size:13.5px">{t}</span>'

def sec_head(title, right=""):
    return f'<div style="display:flex;align-items:baseline;justify-content:space-between;margin:34px 0 14px"><h2 style="margin:0;font-size:20px;font-weight:600;letter-spacing:-.01em">{title}</h2><span style="font-size:14px;color:{MUT}">{right}</span></div>'

def delta(t):
    up = t.startswith("+"); zero = t.startswith("0") or t.startswith("±")
    col = MUT if zero else ("#137A4B" if up else "#B4372B")
    return f'<span class="num" style="color:{col};font-size:13px;font-weight:500">{t}</span>'

# category "shelf" card: photo or tinted panel with large icon on top, figures below
def shelf_card(name, value, share, ch, img=None, ic="home", tint="#EEF1F6", icol="#3F6FD8"):
    top = (f'<img src="{img}" alt="{name}" style="width:100%;height:100%;object-fit:cover">' if img else
           f'<div style="width:100%;height:100%;background:{tint};display:flex;align-items:center;justify-content:center;color:{icol}">{svg(ic,40,1.4)}</div>')
    return f'''<a href="#" class="c" style="display:block;overflow:hidden;border-radius:18px"><div style="height:118px">{top}</div>
<div style="padding:14px 16px 16px"><div style="font-size:14px;color:{MUT}">{name}</div><div class="num" style="font-size:21px;font-weight:500;margin-top:2px">{value}</div>
<div style="display:flex;justify-content:space-between;margin-top:6px;font-size:13px;color:{MUT}"><span>{share}</span>{delta(ch)}</div></div></a>'''

def seg_bar(parts, h=10):
    tot = sum(v for _, v, _ in parts)
    segs = "".join(f'<span style="flex:{v/tot:.4f};background:{c};height:{h}px"></span>' for _, v, c in parts)
    return f'<div style="display:flex;gap:3px;border-radius:{h}px;overflow:hidden">{segs}</div>'

PAL = {"Нерухомість": "#3F6FD8", "Інвестиції": "#13A37F", "Гроші": "#7A8699", "Авто": "#E58A2E", "Колекції": "#B65FCF", "Крипто": "#E2B714"}

# ================================================================ Z1 · Головна
def z1():
    top = gchip("Простір «Дім» ▾") + gchip("EUR ▾")
    b = banner(COVER, "Вітальня", "Чистий капітал · 17 груд. 2026 р.", money(NW, .55),
               f'<span style="color:#9BE3BC">↗ +3{NB}140{NB}€</span> · +0,8 % за грудень', [("Активи", eur(ASSETS)), ("Зобов’язання", eur(LIABS)), ("Об’єктів", "14")], 320, top)
    parts = [(n, v, PAL[n]) for n, v, _ in ALLOC]
    legend = "".join(f'<span style="display:inline-flex;align-items:center;gap:8px;font-size:13.5px"><span style="width:9px;height:9px;border-radius:3px;background:{c}"></span>{n} <span style="color:{MUT}">{pct(v,ASSETS)} %</span></span>' for n, v, c in parts)
    # owner 2026-12-17 (question 7, «А»): assets and debts as two bars on one scale; the gap is net worth
    debts = [("Іпотека", 79300, "#B23A3A"), ("Автокредит", 5200, "#C97070"), ("Картки", 2020, "#DFA3A3")]
    dleg = "".join(f'<span style="display:inline-flex;align-items:center;gap:8px;font-size:13.5px"><span style="width:9px;height:9px;border-radius:3px;background:{c}"></span>{n} <span style="color:{MUT}">{pct(v,LIABS)} %</span></span>' for n, v, c in debts)
    row = lambda lab, val, bar, leg: (f'<div style="display:grid;grid-template-columns:120px 1fr;gap:18px;align-items:start"><div><div style="font-size:13.5px;font-weight:500">{lab}</div><div class="num" style="font-size:13.5px;color:{MUT};margin-top:2px">{val}</div></div>'
                                      f'<div style="padding-top:4px">{bar}<div style="display:flex;flex-wrap:wrap;gap:8px 22px;margin-top:12px">{leg}</div></div></div>')
    dbar = (f'<div style="position:relative;height:10px"><div style="width:{LIABS/ASSETS*100:.2f}%">{seg_bar(debts)}</div>'
            f'<div style="position:absolute;left:calc({LIABS/ASSETS*100:.2f}% + 6px);right:0;top:-5px;height:20px;border:1.5px dashed #CBD0D8;border-left:0;border-radius:0 8px 8px 0;display:flex;align-items:center;justify-content:center;font-size:12px;color:{MUT};background:#fff"><span class="num">чистий капітал {eur(NW)}</span></div></div>')
    alloc = (f'<div class="c" style="padding:20px 22px;display:grid;gap:22px">{row("Активи", eur(ASSETS), seg_bar(parts), legend)}'
             f'{row("Зобов’язання", eur(-LIABS), dbar, dleg)}</div>')
    shelf = "".join([
        shelf_card("Нерухомість", eur(230700), "2 об’єкти", "+4,1 %", COVER),
        shelf_card("Інвестиції", eur(96400), "IBKR, ОВДП", "+2,6 %", None, "chart", "#E8F5F0", "#13A37F"),
        shelf_card("Гроші", eur(41800), "4 рахунки", "+1,2 %", None, "wallet", "#F0F2F4", "#7A8699"),
        shelf_card("Авто", eur(17280), "Škoda Octavia", "−2,0 %", None, "car", "#FBF0E4", "#C76E18"),
        shelf_card("Колекції", eur(18200), "2 предмети", "0,0 %", None, "gem", "#F5EAF8", "#9446AE"),
        shelf_card("Крипто", eur(8000), "2 гаманці", "+6,4 %", None, "coin", "#FBF5DC", "#A88507"),
    ])
    budget = f'''<div class="c" style="padding:22px 24px"><div style="display:flex;justify-content:space-between"><span class="k">Бюджет · грудень 2026 р.</span><span style="color:{MUT}">→</span></div>
<div class="num" style="font-size:34px;font-weight:300;letter-spacing:-.01em;margin-top:12px">{eur(3802)}</div><div style="font-size:14px;color:{MUT}">можна витратити до 31 груд. 2026 р.</div>
<div style="margin-top:16px">{bar(*SPEND_USED, 8, "#EEEFF2")}</div><div class="num" style="display:flex;justify-content:space-between;font-size:13px;color:{MUT};margin-top:8px"><span>{eur(2638)} з {eur(3170)}</span><span>190{NB}€ на день</span></div></div>'''
    goals = f'''<div class="c" style="padding:22px 24px"><div style="display:flex;justify-content:space-between"><span class="k">Цілі</span><span style="color:{MUT}">→</span></div>
{"".join(f'<div style="display:flex;gap:14px;align-items:center;margin-top:16px"><img src="{gi}" alt="{n}" style="width:48px;height:48px;border-radius:14px;object-fit:cover"><div style="flex:1"><div style="display:flex;justify-content:space-between;font-size:14px"><span style="font-weight:500">{n}</span><span class="num" style="color:{MUT}">{pct(a,t)} %</span></div><div style="margin-top:8px">{plainbar(pct(a,t), ACC, 6, "#EEEFF2")}</div><div class="num" style="font-size:12.5px;color:{MUT};margin-top:5px">{eur(a)} з {eur(t)} · {d}</div></div></div>' for n,a,t,d,gi in GOALS[:2])}</div>'''
    vault = f'''<div class="c" style="padding:22px 24px"><div style="display:flex;justify-content:space-between"><span class="k">Сейф</span><span style="color:{MUT}">→</span></div>
<div style="display:flex;gap:14px;align-items:center;margin-top:14px"><span style="width:48px;height:48px;border-radius:14px;background:{ACC_BG};color:{ACC};display:flex;align-items:center;justify-content:center">{svg("lock",22)}</span><div><div class="num" style="font-size:22px;font-weight:500">38 документів</div><div style="font-size:13px;color:{MUT}">1,4 ГБ з 15 ГБ</div></div></div>
{"".join(f'<div style="display:flex;justify-content:space-between;font-size:14px;padding:10px 0;border-top:1px solid #F0F0F3;margin-top:{12 if i==0 else 0}px"><span>{n}</span><span style="color:{c}">{d}</span></div>' for i,(n,d,c) in enumerate([("Поліс авто","до 28 груд. 2026 р.","#B4372B"),("Паспорт Олени","до 3 лют. 2027 р.",MUT)]))}</div>'''
    main = (b + sec_head("Склад капіталу", f"чистий капітал {eur(NW)}") + alloc +
            sec_head("Колекція активів", "Усі активи →") + f'<div style="display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:14px">{shelf}</div>' +
            f'<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin-top:34px">{budget}{goals}{vault}</div>')
    return "Onest", frame8("Головна", main)

# ================================================================ Z2 · Активи → Нерухомість
def obj_card(img, name, place, value, ch, owners, loan, status):
    photo = (f'<img src="{img}" alt="{name}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover">' if img else
             f'<div style="position:absolute;inset:0;background:#EEF1F6;display:flex;flex-direction:column;gap:8px;align-items:center;justify-content:center;color:#3F6FD8">{svg("home",42,1.3)}<span style="font-size:13px;color:{MUT}">+ Додати фото</span></div>')
    loan_html = ""
    if loan:
        lname, rest, total = loan
        loan_html = f'''<div style="margin-top:16px;padding:14px 16px;border-radius:14px;background:#F7F7F9"><div style="display:flex;justify-content:space-between;font-size:13.5px"><span>{svg("building",14)} {lname}</span><span class="num" style="font-weight:500">{eur(-rest)}</span></div>
<div style="margin-top:10px">{plainbar(pct(total-rest,total), ACC, 6, "#E6E8EC")}</div><div class="num" style="display:flex;justify-content:space-between;font-size:12.5px;color:{MUT};margin-top:6px"><span>сплачено {pct(total-rest,total)} %</span><span>з {eur(total)}</span></div></div>'''
    av = "".join(f'<span style="width:28px;height:28px;border-radius:50%;background:{c};color:#fff;font-size:12px;font-weight:600;display:flex;align-items:center;justify-content:center;border:2px solid #fff;margin-left:{-8 if i else 0}px">{t}</span>' for i, (t, c) in enumerate(owners))
    return f'''<article class="c" style="overflow:hidden;border-radius:22px"><div style="position:relative;height:220px">{photo}<span style="position:absolute;left:16px;top:16px">{status}</span></div>
<div style="padding:20px 22px 22px"><div style="display:flex;justify-content:space-between;align-items:flex-start"><div><div style="font-size:18px;font-weight:600">{name}</div><div style="font-size:14px;color:{MUT};margin-top:2px">{place}</div></div><div style="display:flex">{av}</div></div>
<div style="display:flex;align-items:baseline;gap:12px;margin-top:16px"><span class="num" style="font-size:30px;font-weight:300;letter-spacing:-.01em">{value}</span>{delta(ch)}</div>{loan_html}</div></article>'''

def z2():
    top = gchip(f'{svg("users",15)} Доступ') + gchip("EUR ▾")
    b = banner(COVER, "Квартира", "Активи · Нерухомість", money(230700, .55), "чиста вартість двох об’єктів після іпотеки",
               [("Вартість", eur(310000)), ("Іпотека", eur(79300)), ("За рік", "+4,1 %")], 280, top)
    tabs = "".join(f'<a href="#" style="padding:8px 0;font-size:15px;{"font-weight:600;border-bottom:2px solid "+INK if i==0 else "color:"+MUT}">{t}</a>' for i, t in enumerate(["Об’єкти", "Документи · 9", "Витрати на утримання", "Історія вартості"]))
    st_ok = f'<span class="tag" style="background:rgba(255,255,255,.92);color:#137A4B"><span class="dot" style="background:#12B76A"></span>Застраховано</span>'
    st_w = f'<span class="tag" style="background:rgba(255,255,255,.92);color:#A15C07"><span class="dot" style="background:#F79009"></span>Без поліса</span>'
    cards = (obj_card(COVER, "Квартира на Подолі", "Київ · 74 м² · куплено 14 бер. 2019 р.", eur(262000), "+41,6 % від ціни купівлі", [("В", ACC), ("О", "#9446AE")], ("Іпотека · ПриватБанк", 79300, 120000), st_ok) +
             obj_card(None, "Будинок у Ворзелі", "Київська обл. · 120 м² · куплено 2 лип. 2021 р.", eur(48000), "−7,7 % від ціни купівлі", [("В", ACC)], None, st_w))
    add = f'<a href="#" class="c" style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;border-radius:22px;box-shadow:none;background:transparent;color:{MUT};font-size:15px"><span style="width:52px;height:52px;border-radius:16px;background:#fff;border:1px solid {LINE};display:flex;align-items:center;justify-content:center;color:{INK}">{svg("plus",22,1.8)}</span>Додати об’єкт<span style="font-size:13px">квартира, будинок, ділянка, гараж</span></a>'
    crumbs = f'<div style="font-size:14px;color:{MUT};margin-bottom:14px">Активи <span style="margin:0 6px">/</span> <span style="color:{INK}">Нерухомість</span></div>'
    main = (crumbs + b + f'<div style="display:flex;gap:28px;border-bottom:1px solid {LINE};margin:28px 0 22px">{tabs}<span style="margin-left:auto;display:flex;gap:10px;padding-bottom:8px"><span class="btn" style="border:1px solid {LINE};background:#fff;height:36px">Сортувати: вартість ▾</span></span></div>'
            + f'<div style="display:grid;grid-template-columns:1fr 1fr 300px;gap:18px;align-items:stretch">{cards}{add}</div>')
    return "Onest", frame8("Активи", main)

# ================================================================ Z3 · Гроші → Бюджет
def z3():
    top = gchip("‹ Грудень 2026 р. ›") + gchip(f'{svg("sliders",15)} Ліміти')
    b = banner(G_SAV, "Заощадження", "Бюджет · залишилось 14 днів", money(3802, .55), f"можна витратити до 31 груд. 2026 р. · 190{NB}€ на день",
               [("Витрачено", eur(2638)), ("Ліміти", eur(3170)), ("Дохід", eur(6440))], 280, top)
    tabs = "".join(f'<a href="#" style="padding:8px 0;font-size:15px;{"font-weight:600;border-bottom:2px solid "+INK if i==0 else "color:"+MUT}">{t}</a>' for i, t in enumerate(["Категорії", "План", "Порівняння", "Тренд", "Грошовий потік"]))
    C = [("Кафе і ресторани", "cup", "#C2417A", 284, 250, "необов’язкова"), ("Дім", "home", "#3F6FD8", 1180, 1300, "обов’язкова"), ("Діти", "kid", "#E58A2E", 310, 400, "обов’язкова"),
         ("Продукти", "cart", "#13A37F", 612, 800, "обов’язкова"), ("Транспорт", "bus", "#2B8DB3", 96, 150, "необов’язкова"), ("Розваги", "star", "#8A5CD6", 92, 150, "необов’язкова"), ("Здоров'я", "heart", "#D14343", 64, 120, "обов’язкова")]
    rows = ""
    for i, (n, ic, c, s, l, k) in enumerate(C):
        over = s > l
        rows += f'''<div style="display:grid;grid-template-columns:44px 1.2fr 2fr 130px;gap:16px;align-items:center;padding:16px 22px;{"border-top:1px solid #F0F0F3" if i else ""}">
<span style="width:44px;height:44px;border-radius:14px;background:{c}14;color:{c};display:flex;align-items:center;justify-content:center">{svg(ic,20)}</span>
<div><div style="font-weight:500">{n}</div><div style="font-size:13px;color:{MUT}">{k}</div></div>
<div><div>{bar(s, l, 8, "#EEEFF2")}</div><div class="num" style="font-size:12.5px;color:{MUT};margin-top:6px">{eur(s)} з {eur(l)} · {round(s/l*100)} %</div></div>
<div style="text-align:right"><div class="num" style="font-size:17px;font-weight:500;{"color:#B4372B" if over else ""}">{eur(l-s)}</div><div style="font-size:12.5px;color:{MUT}">{"понад ліміт" if over else "залишок"}</div></div></div>'''
    cats = f'<div class="c" style="overflow:hidden">{rows}</div>'
    W, H = 300, 130
    cum = [1290, 1430, 1525, 1685, 1805, 1890, 2040, 2100, 2275, 2385, 2515, 2638]
    sx = lambda i: i / 30 * W; sy = lambda v: H - v / 3400 * H
    pts = " ".join(f"{sx(i):.1f},{sy(v):.1f}" for i, v in enumerate(cum))
    area = f"0,{H} " + pts + f" {sx(11):.1f},{H}"
    pace = f'''<div class="c" style="padding:22px 24px"><span class="k">Темп місяця</span>
<svg viewBox="0 0 {W} {H+20}" width="100%" style="margin-top:14px;display:block" role="img" aria-label="Витрати наростаючим підсумком проти плану"><polygon points="{area}" fill="{ACC}" opacity=".1"/>
<line x1="0" y1="{sy(1290):.1f}" x2="{W}" y2="{sy(3170):.1f}" stroke="#A3A8B2" stroke-dasharray="4 4"/><polyline points="{pts}" fill="none" stroke="{ACC}" stroke-width="2.5"/><circle cx="{sx(11):.1f}" cy="{sy(2638):.1f}" r="5" fill="#fff" stroke="{ACC}" stroke-width="2.5"/>
<text x="0" y="{H+16}" font-size="11" fill="{MUT}">1 груд. 2026 р.</text><text x="{W}" y="{H+16}" font-size="11" fill="{MUT}" text-anchor="end">31 груд. 2026 р.</text></svg>
<div style="font-size:14px;margin-top:10px"><span style="color:#137A4B;font-weight:500">на 210{NB}€ нижче плану</span> <span style="color:{MUT}">на сьогодні</span></div></div>'''
    regs = [("Іпотека · ПриватБанк", "20 груд. 2026 р.", 840), ("Інтернет і телефон", "22 груд. 2026 р.", 32), ("Спортзал", "28 груд. 2026 р.", 45)]
    rec = f'''<div class="c" style="padding:22px 24px"><span class="k">Ще спишеться цього місяця</span>
{"".join(f'<div style="display:flex;justify-content:space-between;align-items:center;padding:11px 0;border-top:1px solid #F0F0F3;margin-top:{14 if i==0 else 0}px"><div><div style="font-size:14px">{n}</div><div style="font-size:12.5px;color:{MUT}">{d}</div></div><span class="num" style="font-weight:500">{eur(-v)}</span></div>' for i,(n,d,v) in enumerate(regs))}
<div class="num" style="display:flex;justify-content:space-between;font-size:14px;padding-top:12px;border-top:1px solid {LINE}"><span style="color:{MUT}">Разом</span><b>{eur(-917)}</b></div></div>'''
    main = (b + f'<div style="display:flex;gap:28px;border-bottom:1px solid {LINE};margin:28px 0 22px">{tabs}<span style="margin-left:auto;padding-bottom:8px"><a href="#" class="btn" style="background:{INK};color:#fff;height:36px">{svg("plus",15,2.2)}Витрата</a></span></div>'
            + f'<div style="display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:18px;align-items:start">{cats}<div style="display:flex;flex-direction:column;gap:18px">{pace}{rec}</div></div>')
    return "Onest", frame8("Гроші", main)

for k, (title, fn) in {1: ("Головна", z1), 2: ("Нерухомість", z2), 3: ("Бюджет", z3)}.items():
    font, body = fn()
    open(os.path.join(OUT8, f"Z{k:02d}.dc.html"), "w").write(typo(page(f"Спроба 8 · {title}", font, body, css() + css8())))
print("ok")
