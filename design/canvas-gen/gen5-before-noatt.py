#!/usr/bin/env python3
# Attempt 5: ten independent design directions for the whole product, shown on «Головна · Огляд».
# Light theme, full navigation from SCR-01 (L1: Головна, Гроші, Активи, Планування, Ще), DS-23 bar colours.
import os, math
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen4.py")).read()
exec(src[:src.index("CSS = f")])  # eur, usage_color, over_level, OVER, I, svg, NB, MI, COVER, G_MT, G_LAP, G_SAV

I.update({
 "grid": '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
 "wallet": '<path d="M3 7a2 2 0 0 1 2-2h13v4"/><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M16 13.5h.01"/>',
 "gem": '<path d="M6 3h12l3 6-9 12L3 9Z"/><path d="M3 9h18"/>',
 "chart": '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>',
 "lock": '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
 "doc": '<path d="M6 3h8l5 5v13H6Z"/><path d="M14 3v5h5"/>',
 "shield": '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6Z"/>',
 "search": '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
 "bell": '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4Z"/><path d="M10 21h4"/>',
 "eye": '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
 "spark": '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
 "more": '<circle cx="12" cy="12" r="9"/><path d="M8 12h.01M12 12h.01M16 12h.01"/>',
 "alert": '<path d="M12 3 2 20h20Z"/><path d="M12 10v4M12 17h.01"/>',
 "inbox": '<path d="M3 13h5l2 3h4l2-3h5"/><path d="M5 5h14l2 8v6H3v-6Z"/>',
 "building": '<rect x="5" y="3" width="14" height="18" rx="1"/><path d="M9 7h.01M15 7h.01M9 11h.01M15 11h.01M9 15h.01M15 15h.01"/>',
 "coin": '<circle cx="12" cy="12" r="9"/><path d="M9 9.5c0-1 1.3-1.8 3-1.8s3 .8 3 1.8-1.3 1.6-3 2-3 1-3 2 1.3 1.8 3 1.8 3-.8 3-1.8M12 6v2M12 16v2"/>',
 "frame": '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="m3 16 5-5 4 4 3-3 6 6"/>',
})

# ---------------------------------------------------------------- data (one family space «Дім»)
NW, NW_CH = 412380, 3140
ASSETS, LIABS = 498900, 86520
ALLOC = [("Нерухомість", 310000, "#3F6FD8"), ("Інвестиції", 96400, "#13A37F"), ("Гроші", 41800, "#7A8699"), ("Авто", 24500, "#E58A2E"), ("Колекції", 18200, "#B65FCF"), ("Крипто", 8000, "#E2B714")]
LIAB = [("Іпотека · квартира на Подолі", 79300), ("Автокредит · Škoda Octavia", 7220)]
HIST = [371200, 375800, 380100, 377900, 384600, 389300, 393800, 391200, 398700, 403500, 409240, 412380]
MONTHS = ["січ.", "лют.", "бер.", "квіт.", "трав.", "черв.", "лип.", "серп.", "вер.", "жовт.", "лист.", "груд."]
ATT = [("alert", "#C0392B", "Кафе і ресторани: ліміт перевищено на 34 €", "Перенести з «Транспорту»"),
       ("doc", "#B7791F", "Паспорт Олени спливає 3 лют. 2027 р.", "Нагадати про подачу"),
       ("shield", "#B7791F", "Страховка авто закінчується 28 груд. 2026 р.", "Продовжити поліс"),
       ("inbox", "#3F6FD8", "12 транзакцій до розбору", "Розібрати"),
       ("building", "#7A8699", "Оцінка квартири не оновлювалась 14 місяців", "Додати оцінку")]
ACCTS = [("Monobank · картка", 4210), ("ПриватБанк · спільний", 1870), ("Wise · EUR", 12400), ("Interactive Brokers", 96400)]
GOALS = [("Відпустка в Карпатах", 1240, 2000, "1 черв. 2027 р.", G_MT), ("Новий ноутбук", 640, 1600, "1 бер. 2027 р.", G_LAP), ("Подушка безпеки", 5200, 9000, "без строку", G_SAV)]
GALLERY = [("Квартира на Подолі", "Нерухомість", 310000, COVER), ("Škoda Octavia 2022", "Авто", 24500, None), ("Картина О. Сай, 2019", "Колекції", 12600, None), ("Годинник Seiko 1972", "Колекції", 5600, None)]
TX = [("Сільпо", "Продукти", 42, "12 груд. 2026 р."), ("Bolt", "Транспорт", 9, "12 груд. 2026 р."), ("Пузата хата", "Кафе і ресторани", 31, "11 груд. 2026 р."), ("Аптека", "Здоров'я", 18, "11 груд. 2026 р.")]
EVENTS = [("20 груд. 2026 р.", "Інтернет", "регулярний платіж", -25, "rec"), ("22 груд. 2026 р.", "Спортзал", "регулярний платіж", -45, "rec"), ("28 груд. 2026 р.", "Страховка авто", "закінчується поліс", -130, "shield"),
          ("5 січ. 2027 р.", "Іпотека", "платіж за графіком", -890, "building"), ("15 січ. 2027 р.", "Дивіденди VWCE", "очікуваний дохід", 142, "chart"), ("3 лют. 2027 р.", "Паспорт Олени", "спливає строк", None, "doc")]
SPEND_USED = (2638, 3170)

NAV = [("Головна", "grid", ["Огляд", "Net worth"]),
       ("Гроші", "wallet", ["Рахунки", "Транзакції", "Бюджет", "Цілі", "Регулярні платежі", "Борги"]),
       ("Активи", "gem", ["Усі активи", "Зобов'язання", "Портфель", "Локації", "Страхування", "Документи"]),
       ("Планування", "chart", ["Чи можу дозволити", "Звіти", "Прогноз і пенсія"]),
       ("Ще", "more", ["Сейф", "Сповіщення", "Налаштування", "Довідка"])]

def pct(a, b): return round(a / b * 100)
def bar(s, l, h=6, track="#ECECEF"):
    if s <= l:
        return f'<div style="height:{h}px;border-radius:{h}px;background:{track}"><div style="height:{h}px;border-radius:{h}px;width:{s/l*100:.0f}%;background:{usage_color(s/l*100)}"></div></div>'
    c = OVER[over_level(s - l) - 1]
    return f'<div style="height:{h}px;border-radius:{h}px;background:{c}"></div>'
def plainbar(p, color, h=6, track="#ECECEF"):
    return f'<div style="height:{h}px;border-radius:{h}px;background:{track}"><div style="height:{h}px;border-radius:{h}px;width:{p}%;background:{color}"></div></div>'
def money(n, scale=0.5, sign=""):
    s = eur(n, sign); num, cur = s.rsplit(NB, 1)
    return f'{num}<span style="font-size:{scale}em">{NB}{cur}</span>'
def alloc_strip(h=10, gap=2, r=3):
    return f'<div style="display:flex;gap:{gap}px">' + "".join(f'<span style="flex:{v} 1 0;height:{h}px;border-radius:{r}px;background:{c}"></span>' for n, v, c in ALLOC) + '</div>'
def spark(vals, w, h, color, fill=None, sw=2.5):
    lo, hi = min(vals), max(vals); xs = [i / (len(vals) - 1) * w for i in range(len(vals))]
    ys = [h - (v - lo) / (hi - lo) * (h - 6) - 3 for v in vals]
    pts = " ".join(f"{x:.1f},{y:.1f}" for x, y in zip(xs, ys))
    area = f'<polygon points="0,{h} {pts} {w},{h}" fill="{fill}"/>' if fill else ""
    return f'<svg width="100%" height="{h}" viewBox="0 0 {w} {h}" preserveAspectRatio="none" aria-hidden="true">{area}<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="{sw}" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>'
def initials_tile(name, bg, fg, size=56, r=14):
    letters = "".join(w[0] for w in name.split()[:2])
    return f'<span style="width:{size}px;height:{size}px;flex:0 0 {size}px;border-radius:{r}px;background:{bg};color:{fg};display:flex;align-items:center;justify-content:center;font-weight:600">{letters}</span>'

def page(name, font, body, extra_css=""):
    fam = font.replace(" ", "+")
    return f'''<!doctype html>
<html lang="uk">
<head>
<meta charset="utf-8">
<title>{name}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family={fam}:wght@300;400;500;600;700&amp;display=swap">
<style>body{{margin:0}} *{{box-sizing:border-box}} .app{{font-family:'{font}',system-ui,sans-serif;font-feature-settings:'tnum' 1,'lnum' 1;min-height:100%}} a{{color:inherit;text-decoration:none}} {extra_css}</style>
</helmet>
{body}
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":1280,"height":HEIGHT}}}}'>
class Component extends DCLogic {{
renderVals() {{ return {{}}; }}
}}
</script>
</body>
</html>
'''

def l0(mut, bg="transparent", border="none", ai_label="Запитати або знайти…"):
    """Global row: search + AI, notifications, hide amounts (SCR-01 L0)."""
    return f'''<div style="display:flex;align-items:center;gap:10px">
<div style="flex:1;max-width:420px;display:flex;align-items:center;gap:10px;height:40px;padding:0 14px;border-radius:12px;background:{bg};border:{border};color:{mut};font-size:14px">{svg("search",16)}{ai_label}<span style="margin-left:auto;font-size:12px;border:1px solid currentColor;border-radius:6px;padding:1px 6px;opacity:.6">⌘K</span></div>
<span style="margin-left:auto;color:{mut}" title="Приховати суми">{svg("eye",19)}</span><span style="color:{mut};position:relative" title="Сповіщення">{svg("bell",19)}<span style="position:absolute;top:-2px;right:-3px;width:8px;height:8px;border-radius:50%;background:#E5484D"></span></span></div>'''

V = {}

# ================================================================ 1. Swiss / editorial
def v1():
    ink, mut, line = "#111", "#767676", "#E3E3E3"
    nav = ""
    for sec, ic, pages in NAV:
        nav += f'<div style="font-size:11px;letter-spacing:.06em;color:{mut};margin:18px 0 6px">{sec}</div>'
        nav += "".join(f'<a href="#" style="display:block;padding:4px 0;font-size:14px;{"font-weight:600;color:"+ink if p=="Огляд" else ""}">{p}</a>' for p in pages[:4])
    alloc_rows = "".join(f'<tr style="border-top:1px solid {line}"><td style="padding:11px 0;width:200px"><span style="display:inline-block;width:8px;height:8px;background:{c};margin-right:10px"></span>{n}</td><td style="text-align:right;width:140px">{eur(v)}</td><td style="text-align:right;width:70px;color:{mut}">{pct(v,ASSETS)}%</td><td style="padding-left:28px">{plainbar(pct(v,ASSETS), ink, 2, "#F1F1F1")}</td></tr>' for n, v, c in ALLOC)
    att = "".join(f'<div style="display:grid;grid-template-columns:24px 1fr auto;gap:10px;padding:11px 0;border-top:1px solid {line};font-size:14px"><span style="color:{c}">{svg(ic,16)}</span><span>{t}</span><a href="#" style="text-decoration:underline;text-underline-offset:3px">{a}</a></div>' for ic, c, t, a in ATT)
    body = f'''<div class="app" style="background:#fff;color:{ink};display:flex">
<aside style="width:210px;padding:28px 28px;border-right:1px solid {line}"><div style="font-weight:700;font-size:15px">Willowsum</div><div style="font-size:12px;color:{mut};margin-top:2px">Простір «Дім» ▾</div>
<a href="#" style="display:block;margin-top:18px;border:1px solid {ink};padding:8px 0;text-align:center;font-size:14px;font-weight:600">+ Додати</a>{nav}</aside>
<main style="flex:1;padding:24px 48px 48px">{l0(mut, "#F5F5F5")}
<div style="display:grid;grid-template-columns:1.5fr 1fr 1fr 1fr;gap:36px;margin-top:48px;align-items:end">
<div><div style="font-size:13px;color:{mut}">Чистий капітал · 12 груд. 2026 р.</div><div style="font-size:96px;line-height:1;font-weight:500;letter-spacing:-.05em;margin-top:8px">412{NB}380</div></div>
{"".join(f'<div style="border-top:2px solid {ink};padding-top:10px"><div style="font-size:12px;color:{mut}">{a}</div><div style="font-size:24px;font-weight:500;letter-spacing:-.02em;margin-top:4px">{b}</div><div style="font-size:12px;color:{mut}">{c}</div></div>' for a,b,c in [("За місяць", "+3 140 €", "+0,8 %"), ("Можна витратити", eur(3802), "до 31 груд. 2026 р."), ("Борги", eur(-86520), "2 зобов'язання")])}</div>
<div style="display:grid;grid-template-columns:1.25fr 1fr;gap:56px;margin-top:56px">
<div><div style="display:flex;justify-content:space-between;align-items:baseline"><div style="font-size:20px;font-weight:600">Розподіл активів</div><span style="font-size:13px;color:{mut}">разом {eur(ASSETS)}</span></div>
<table style="width:100%;border-collapse:collapse;margin-top:12px;font-size:14px">{alloc_rows}</table>
<div style="font-size:20px;font-weight:600;margin-top:44px">Чистий капітал за рік</div><div style="margin-top:16px;border-bottom:1px solid {ink}">{spark(HIST, 600, 120, ink)}</div>
<div style="display:flex;justify-content:space-between;font-size:12px;color:{mut};margin-top:6px"><span>січ. 2026 р.</span><span>груд. 2026 р.</span></div></div>
<div><div style="font-size:20px;font-weight:600">Потребує уваги · 5</div><div style="margin-top:12px">{att}</div>
<div style="font-size:20px;font-weight:600;margin-top:40px">Найближче</div>
{"".join(f'<div style="display:grid;grid-template-columns:130px 1fr auto;padding:10px 0;border-top:1px solid {line};font-size:14px"><span style="color:{mut}">{d}</span><span>{n}</span><span>{eur(a) if a else "—"}</span></div>' for d,n,k,a,ic in EVENTS[:5])}</div></div>
</main></div>'''
    return "IBM Plex Sans", body
V[1] = ("Редакційна швейцарська сітка", "IBM Plex Sans · без карток, лише лінії, дуже велике число, таблиці", v1)

# ================================================================ 2. Section colours, soft pastel tiles
def v2():
    bg, ink = "#F6F3EE", "#1E1B18"
    SEC = {"Гроші": "#DDF1E4", "Активи": "#E2E8FF", "Планування": "#FFE9D6", "Сейф": "#EEE4FF"}
    navs = "".join(f'<a href="#" style="display:flex;align-items:center;gap:12px;padding:11px 14px;border-radius:16px;font-size:15px;{"background:#fff;font-weight:600" if sec=="Головна" else "opacity:.7"}">{svg(ic,19)}{sec}</a>' for sec, ic, _ in NAV)
    tile = lambda color, inner, extra="": f'<section style="background:{color};border-radius:30px;padding:24px;{extra}">{inner}</section>'
    money_tile = tile(SEC["Гроші"], f'''<div style="display:flex;justify-content:space-between"><b style="font-size:17px">Гроші</b><span style="opacity:.6">{svg("chev",16)}</span></div>
<div style="font-size:14px;opacity:.7;margin-top:18px">Можна витратити до кінця грудня</div><div style="font-size:44px;font-weight:600;letter-spacing:-.02em">{money(3802)}</div>
<div style="margin:14px 0 8px">{bar(*SPEND_USED, 10, "rgba(255,255,255,.8)")}</div><div style="font-size:13px;opacity:.7">витрачено {eur(2638)} з {eur(3170)} · 190{NB}€ на день</div>''')
    assets_tile = tile(SEC["Активи"], f'''<div style="display:flex;justify-content:space-between"><b style="font-size:17px">Активи</b><span style="opacity:.6">{svg("chev",16)}</span></div>
<div style="display:flex;gap:12px;margin-top:16px">{"".join(f'<div style="flex:1;background:#fff;border-radius:20px;overflow:hidden"><div style="height:96px;background:{"url("+img+") center/cover" if img else "#C9D3F5"};display:flex;align-items:center;justify-content:center;color:#3F6FD8">{"" if img else svg("frame",28,1.5)}</div><div style="padding:10px 12px"><div style="font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{n}</div><b style="font-size:16px">{eur(v)}</b></div></div>' for n,t,v,img in GALLERY[:3])}</div>''', "grid-column:span 2")
    plan_tile = tile(SEC["Планування"], f'<b style="font-size:17px">Цілі</b>' + "".join(f'<div style="margin-top:16px"><div style="display:flex;justify-content:space-between;font-size:14px"><span>{n}</span><b>{pct(a,t)}%</b></div><div style="margin-top:6px">{plainbar(pct(a,t), "#E58A2E", 8, "rgba(255,255,255,.8)")}</div></div>' for n,a,t,d,g in GOALS))
    vault_tile = tile(SEC["Сейф"], f'<div style="display:flex;justify-content:space-between"><b style="font-size:17px">Сейф</b><span>{svg("lock",17)}</span></div>' + "".join(f'<div style="display:flex;gap:10px;align-items:center;background:#fff;border-radius:16px;padding:12px;margin-top:10px;font-size:14px"><span style="color:#7C4DCC">{svg(ic,17)}</span><span style="flex:1">{t}</span></div>' for t, ic in [("Паспорт Олени · до 3 лют. 2027 р.", "doc"), ("Поліс авто · до 28 груд. 2026 р.", "shield"), ("Свідоцтво на квартиру", "doc")]))
    body = f'''<div class="app" style="background:{bg};color:{ink};display:flex">
<aside style="width:230px;padding:26px 16px;display:flex;flex-direction:column;gap:2px"><div style="font-size:21px;font-weight:700;padding:0 14px 6px">willowsum</div><div style="font-size:13px;opacity:.6;padding:0 14px 20px">Простір «Дім» ▾</div>
<a href="#" style="margin:0 0 16px;padding:12px;border-radius:16px;background:{ink};color:#fff;text-align:center;font-weight:500">+ Додати</a>{navs}</aside>
<main style="flex:1;padding:26px 32px 40px 8px">{l0("#6E665E", "#fff")}
<div style="display:flex;align-items:flex-end;gap:28px;margin:28px 0 22px"><div><div style="font-size:15px;opacity:.65">Чистий капітал</div><div style="font-size:64px;font-weight:600;letter-spacing:-.03em;line-height:1.05">{money(NW)}</div></div>
<span style="background:#fff;padding:8px 14px;border-radius:999px;font-size:14px;margin-bottom:12px">↑ 3{NB}140{NB}€ за місяць</span></div>
<section style="background:#fff;border-radius:24px;padding:6px 8px;display:flex;gap:4px;margin-bottom:16px">{"".join(f'<a href="#" style="flex:1;display:flex;gap:10px;align-items:center;padding:12px;border-radius:18px;font-size:14px"><span style="color:{c}">{svg(ic,17)}</span><span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{t}</span></a>' for ic,c,t,a in ATT[:3])}</section>
<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px">{money_tile}{assets_tile}{plan_tile}{vault_tile}
{tile("#fff", f'<b style="font-size:17px">Розподіл</b><div style="margin:18px 0 14px">{alloc_strip(14,3,5)}</div>' + "".join(f'<div style="display:flex;justify-content:space-between;font-size:14px;padding:4px 0"><span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:{c};margin-right:8px"></span>{n}</span><span>{pct(v,ASSETS)}%</span></div>' for n,v,c in ALLOC))}</div>
</main></div>'''
    return "Rubik", body
V[2] = ("Розділи кольорами", "Rubik · у кожного розділу свій пастельний колір: Гроші, Активи, Планування, Сейф", v2)

# ================================================================ 3. Rings
def ring(p, color, r, sw, track="#EEF0F3"):
    c = 2 * math.pi * r
    return f'<circle r="{r}" fill="none" stroke="{track}" stroke-width="{sw}"/><circle r="{r}" fill="none" stroke="{color}" stroke-width="{sw}" stroke-linecap="round" stroke-dasharray="{c*min(p,100)/100:.1f} {c:.1f}" transform="rotate(-90)"/>'
def v3():
    ink, mut = "#0D1321", "#6B7280"
    goals_total = sum(a for _, a, *_ in GOALS), sum(t for _, _, t, *_ in GOALS)
    rings = [("Бюджет місяця", pct(*SPEND_USED), usage_color(pct(*SPEND_USED)), f"{eur(2638)} з {eur(3170)}"), ("Цілі", pct(*goals_total), "#2F80ED", f"{eur(goals_total[0])} з {eur(goals_total[1])}"), ("Іпотека погашено", 34, "#111827", f"{eur(40700)} з {eur(120000)}")]
    big = f'<svg width="220" height="220" viewBox="-125 -125 250 250" role="img" aria-label="Кільця">' + "".join(ring(p, c, 108 - i * 26, 20) for i, (_, p, c, _) in enumerate(rings)) + '</svg>'
    legend = "".join(f'<div style="display:flex;gap:12px;padding:12px 0;border-top:{"0" if i==0 else "1px solid #EEF0F3"}"><span style="width:12px;height:12px;border-radius:50%;background:{c};margin-top:5px"></span><div style="flex:1"><div style="font-size:14px;color:{mut}">{n}</div><div style="font-size:17px;font-weight:700;white-space:nowrap">{s}</div></div><b style="padding-top:18px">{p}%</b></div>' for i, (n, p, c, s) in enumerate(rings))
    mini = lambda label, val, sub, p, c: f'<div style="background:#fff;border-radius:22px;padding:18px;display:flex;gap:14px;align-items:center"><svg width="56" height="56" viewBox="-28 -28 56 56" aria-hidden="true">{ring(p, c, 22, 7)}</svg><div><div style="font-size:13px;color:{mut}">{label}</div><div style="font-size:20px;font-weight:700">{val}</div><div style="font-size:12px;color:{mut}">{sub}</div></div></div>'
    minis = mini("Документи в порядку", "14 з 16", "2 спливають", 88, "#13A37F") + mini("Застраховано активів", "3 з 5", "картина й годинник без поліса", 60, "#E58A2E") + mini("Транзакції розібрано", "236 з 248", "12 до розбору", 95, "#3F6FD8") + mini("Свіжість оцінок", "7 з 9", "квартира — 14 міс.", 78, "#B65FCF")
    navs = "".join(f'<a href="#" style="display:flex;gap:10px;align-items:center;padding:10px 12px;border-radius:12px;font-size:14px;{"background:#fff;font-weight:700;box-shadow:0 1px 2px rgba(0,0,0,.05)" if s=="Головна" else "color:"+mut}">{svg(ic,18)}{s}</a>' for s, ic, _ in NAV)
    body = f'''<div class="app" style="background:#F2F3F6;color:{ink};display:flex">
<aside style="width:210px;padding:24px 14px;display:flex;flex-direction:column;gap:2px"><b style="font-size:16px;padding:0 12px 4px">Willowsum</b><div style="font-size:13px;color:{mut};padding:0 12px 18px">Простір «Дім» ▾</div>
<a href="#" style="margin-bottom:14px;padding:10px;border-radius:12px;background:#2F80ED;color:#fff;text-align:center;font-weight:600;font-size:14px">+ Додати</a>{navs}</aside>
<main style="flex:1;padding:24px 32px 40px 12px">{l0(mut, "#fff")}
<div style="display:grid;grid-template-columns:1.35fr 1fr;gap:16px;margin-top:20px">
<section style="background:#fff;border-radius:28px;padding:28px;display:flex;gap:36px;align-items:center">{big}<div style="flex:1">{legend}</div></section>
<section style="background:#fff;border-radius:28px;padding:28px;display:flex;flex-direction:column;justify-content:space-between">
<div><div style="font-size:14px;color:{mut}">Чистий капітал</div><div style="font-size:46px;font-weight:700;letter-spacing:-.03em">{money(NW)}</div><div style="font-size:14px;color:#13A37F;font-weight:600">↑ 3{NB}140{NB}€ · +0,8 % за місяць</div></div>
<div style="margin-top:18px">{spark(HIST, 400, 90, "#2F80ED", "rgba(47,128,237,.08)")}</div>
<div style="display:flex;justify-content:space-between;font-size:14px;margin-top:10px"><span style="color:{mut}">Активи <b style="color:{ink}">{eur(ASSETS)}</b></span><span style="color:{mut}">Борги <b style="color:{ink}">{eur(-LIABS)}</b></span></div></section></div>
<div style="display:flex;justify-content:space-between;margin:26px 4px 12px"><b style="font-size:19px">Стан родинних справ</b><span style="font-size:14px;color:{mut}">5 дій · Усі ›</span></div>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px">{minis}</div>
<section style="background:#fff;border-radius:22px;padding:6px 20px;margin-top:16px">{"".join(f'<div style="display:flex;gap:14px;align-items:center;padding:13px 0;border-top:{"0" if i==0 else "1px solid #EEF0F3"}"><span style="color:{c}">{svg(ic,18)}</span><span style="flex:1;font-size:15px">{t}</span><a href="#" style="font-size:14px;font-weight:600;color:#2F80ED">{a}</a></div>' for i,(ic,c,t,a) in enumerate(ATT[:4]))}</section>
</main></div>'''
    return "Manrope", body
V[3] = ("Кільця прогресу", "Manrope · усе як «закрити кільце»: бюджет, цілі, іпотека, документи, страховки, розбір", v3)

# ================================================================ 4. Briefing document
def v4():
    ink, mut = "#2B2A28", "#8A877F"
    nav = "".join(f'<span style="{"color:"+ink+";font-weight:600" if s=="Головна" else ""}">{s}</span>' for s, _, _ in NAV)
    hl = lambda t: f'<span style="background:linear-gradient(transparent 62%,#FCE7A8 62%)">{t}</span>'
    body = f'''<div class="app" style="background:#FFFEFB;color:{ink}">
<nav style="display:flex;align-items:center;gap:26px;padding:16px 40px;font-size:14px;color:{mut};border-bottom:1px solid #F0EEE9"><b style="color:{ink}">Willowsum</b>{nav}
<span style="margin-left:auto;display:flex;align-items:center;gap:8px;border:1px solid #E8E5DE;border-radius:999px;padding:7px 14px;width:300px">{svg("spark",15)}Запитайте про свої гроші…</span><span>Простір «Дім» ▾</span></nav>
<main style="max-width:780px;margin:0 auto;padding:56px 0 64px;font-size:17px;line-height:1.65">
<div style="font-size:14px;color:{mut}">Огляд · субота, 12 груд. 2026 р.</div>
<h1 style="font-size:42px;line-height:1.2;font-weight:600;letter-spacing:-.02em;margin:10px 0 16px">Родина «Дім» сьогодні має {hl("412 380 €")} чистого капіталу — на 3{NB}140{NB}€ більше, ніж місяць тому.</h1>
<p style="margin:0;color:#55524C">Найбільше додали інвестиції (+2{NB}410{NB}€ на ринку) і внески на цілі. Активи — {eur(ASSETS)}, з них дві третини — квартира на Подолі. Боргів {eur(LIABS)}: іпотека й автокредит.</p>
<div style="margin:26px 0 8px">{alloc_strip(12, 2, 2)}</div>
<div style="display:flex;flex-wrap:wrap;gap:6px 18px;font-size:13px;color:{mut}">{"".join(f'<span><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:{c};margin-right:6px"></span>{n} {pct(v,ASSETS)}%</span>' for n,v,c in ALLOC)}</div>
<h2 style="font-size:23px;margin:46px 0 6px">Що варто зробити</h2>
<ol style="margin:0;padding-left:22px">{"".join(f'<li style="margin:6px 0">{t.rstrip('.')}. <a href="#" style="text-decoration:underline;text-underline-offset:3px">{a}</a></li>' for ic,c,t,a in ATT)}</ol>
<h2 style="font-size:23px;margin:46px 0 6px">Гроші цього місяця</h2>
<p style="margin:0">До кінця грудня можна витратити ще <b>3{NB}802{NB}€</b>, приблизно 190{NB}€ на день. Ліміти використано на 83 %:</p>
<div style="display:grid;grid-template-columns:180px 1fr 90px;gap:8px 18px;align-items:center;margin-top:14px;font-size:15px">
{"".join(f'<span>{n}</span>{bar(s,l,4,"#EDEBE7")}<span style="text-align:right;{"color:#B3261E" if s>l else ""}">{eur(l-s)}</span>' for n,s,l in [("Дім",1180,1300),("Продукти",612,800),("Кафе і ресторани",284,250),("Транспорт",96,150)])}</div>
<h2 style="font-size:23px;margin:46px 0 6px">Попереду</h2>
{"".join(f'<p style="margin:4px 0"><span style="color:{mut};display:inline-block;width:150px">{d}</span>{n} — {k}{", " + eur(a) if a else ""}</p>' for d,n,k,a,ic in EVENTS)}
</main></div>'''
    return "Golos Text", body
V[4] = ("Щоденний лист", "Golos Text · «Огляд» читається як короткий звіт: речення з числами, список дій, без карток", v4)

# ================================================================ 5. Chart-first analytic
def v5():
    ink, mut, acc = "#101828", "#667085", "#4F46E5"
    W, H = 1000, 240
    lo, hi = 360000, 420000
    sx = lambda i: i / 11 * W; sy = lambda v: H - (v - lo) / (hi - lo) * H
    pts = " ".join(f"{sx(i):.1f},{sy(v):.1f}" for i, v in enumerate(HIST))
    grid = "".join(f'<line x1="0" x2="{W}" y1="{sy(v):.1f}" y2="{sy(v):.1f}" stroke="#EAECF0"/><text x="{W+10}" y="{sy(v)+4:.1f}" font-size="12" fill="{mut}">{v//1000}{NB}тис.</text>' for v in (370000, 390000, 410000))
    labels = "".join(f'<text x="{sx(i):.1f}" y="{H+20}" font-size="12" fill="{mut}" text-anchor="middle">{m}</text>' for i, m in enumerate(MONTHS))
    chart = f'<svg viewBox="-10 0 {W+80} {H+28}" width="100%" role="img" aria-label="Чистий капітал за 2026 рік">{grid}<polygon points="0,{H} {pts} {W},{H}" fill="{acc}" opacity=".08"/><polyline points="{pts}" fill="none" stroke="{acc}" stroke-width="3" stroke-linejoin="round"/><circle cx="{W}" cy="{sy(NW):.1f}" r="6" fill="#fff" stroke="{acc}" stroke-width="3"/>{labels}</svg>'
    navs = ""
    for s, ic, pages in NAV:
        navs += f'<a href="#" style="display:flex;gap:10px;align-items:center;padding:9px 12px;border-radius:8px;font-size:14px;{"background:#F2F4F7;font-weight:600" if s=="Головна" else "color:"+mut}">{svg(ic,17)}{s}</a>'
        if s == "Головна": navs += "".join(f'<a href="#" style="padding:6px 12px 6px 39px;font-size:13px;{"color:"+ink+";font-weight:600" if p=="Огляд" else "color:"+mut}">{p}</a>' for p in pages)
    kpi = lambda a, b, c, col="#067647": f'<div style="padding:18px 20px;border:1px solid #EAECF0;border-radius:14px"><div style="font-size:13px;color:{mut}">{a}</div><div style="font-size:26px;font-weight:600;letter-spacing:-.02em;margin-top:4px">{b}</div><div style="font-size:13px;color:{col}">{c}</div></div>'
    body = f'''<div class="app" style="background:#fff;color:{ink};display:flex">
<aside style="width:220px;padding:22px 12px;border-right:1px solid #EAECF0;display:flex;flex-direction:column;gap:1px"><div style="font-weight:700;padding:0 12px 4px;display:flex;gap:8px;align-items:center"><span style="width:22px;height:22px;border-radius:6px;background:{acc}"></span>Willowsum</div><div style="font-size:13px;color:{mut};padding:0 12px 16px">Простір «Дім» ▾</div>
<a href="#" style="margin:0 0 12px;padding:9px;border-radius:8px;background:{acc};color:#fff;text-align:center;font-weight:600;font-size:14px">+ Додати</a>{navs}</aside>
<main style="flex:1;padding:22px 36px 40px">{l0(mut, "#fff", "1px solid #EAECF0")}
<div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:26px">
<div><div style="font-size:14px;color:{mut}">Чистий капітал</div><div style="font-size:48px;font-weight:600;letter-spacing:-.03em">{money(NW)}</div><div style="font-size:14px;color:#067647">↑ 41{NB}180{NB}€ · +11,1 % за рік</div></div>
<div style="display:flex;gap:2px;border:1px solid #EAECF0;border-radius:10px;padding:3px">{"".join(f'<span style="padding:6px 12px;border-radius:7px;font-size:13px;{"background:#F2F4F7;font-weight:600" if p=="1Р" else "color:"+mut}">{p}</span>' for p in ["1М","3М","1Р","5Р","Усе"])}</div></div>
<div style="margin-top:16px">{chart}</div>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-top:20px">{kpi("Можна витратити", eur(3802), "190 € на день")}{kpi("Дохід грудня", eur(3900), "з 6 640 € очікуваних", mut)}{kpi("Норма заощаджень", "23 %", "+4 п. п. до середнього")}{kpi("Портфель", eur(96400), "+2,6 % за місяць")}</div>
<div style="display:grid;grid-template-columns:1.2fr 1fr;gap:40px;margin-top:28px">
<div><div style="display:flex;justify-content:space-between"><b style="font-size:17px">Що змінило капітал за місяць</b><span style="font-size:13px;color:{mut}">разом +3{NB}140{NB}€</span></div>
{"".join(f'<div style="display:grid;grid-template-columns:1fr 160px 90px;gap:14px;align-items:center;padding:11px 0;border-top:1px solid #EAECF0;font-size:14px"><span>{n}</span><div style="height:8px;display:flex;justify-content:{"flex-start" if v>0 else "flex-end"}"><span style="width:{abs(v)/2410*100:.0f}%;background:{"#12B76A" if v>0 else "#F04438"};border-radius:3px"></span></div><b style="text-align:right">{eur(v, "+")}</b></div>' for n,v in [("Зміна ціни інвестицій",2410),("Внески на цілі",900),("Погашення іпотеки",640),("Курс валют",-310),("Знос авто",-500)])}</div>
<div><b style="font-size:17px">Потребує уваги</b>{"".join(f'<div style="display:flex;gap:12px;align-items:center;padding:11px 0;border-top:1px solid #EAECF0;font-size:14px"><span style="color:{c}">{svg(ic,16)}</span><span style="flex:1">{t}</span><span style="color:{mut}">{svg("chev",14)}</span></div>' for ic,c,t,a in ATT)}</div></div>
</main></div>'''
    return "Geologica", body
V[5] = ("Аналітика спершу", "Geologica · великий графік капіталу за рік, показники й «що змінило капітал»", v5)

# ================================================================ 6. Bento
def v6():
    ink = "#141414"
    t = lambda st, inner: f'<div style="border-radius:26px;padding:22px;overflow:hidden;position:relative;{st}">{inner}</div>'
    rail = "".join(f'<a href="#" title="{s}" style="width:52px;padding:8px 0;border-radius:14px;display:flex;flex-direction:column;align-items:center;gap:4px;font-size:10px;{"background:#fff;color:"+ink if s=="Головна" else "color:#888"}">{svg(ic,20)}{s}</a>' for s, ic, _ in NAV)
    body = f'''<div class="app" style="background:#ECEBE8;color:{ink};display:flex">
<aside style="width:84px;padding:20px 0;display:flex;flex-direction:column;align-items:center;gap:6px"><div style="width:40px;height:40px;border-radius:12px;background:{ink};color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;margin-bottom:10px">W</div>
<a href="#" title="Додати" style="width:44px;height:44px;border-radius:50%;background:#D7F36B;display:flex;align-items:center;justify-content:center;margin-bottom:10px">{svg("plus",20,2.2)}</a>{rail}</aside>
<main style="flex:1;padding:20px 28px 32px 6px">
<div style="display:flex;align-items:center;gap:14px;margin-bottom:16px"><h1 style="margin:0;font-size:26px;font-weight:600">Доброго ранку</h1><span style="background:#fff;padding:7px 14px;border-radius:999px;font-size:14px">Простір «Дім» ▾</span><div style="flex:1">{l0("#777", "#fff")}</div></div>
<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));grid-auto-rows:146px;gap:14px">
{t("grid-column:span 2;grid-row:span 2;background:"+ink+";color:#fff;display:flex;flex-direction:column;justify-content:space-between;padding:28px", f'<div style="display:flex;justify-content:space-between;font-size:15px;opacity:.7"><span>Чистий капітал</span><span>груд. 2026 р.</span></div><div><div style="font-size:84px;font-weight:600;letter-spacing:-.04em;line-height:1">{money(NW,0.42)}</div><div style="display:flex;gap:8px;margin-top:16px"><span style="padding:7px 12px;border-radius:999px;background:#D7F36B;color:{ink};font-size:14px;font-weight:600">↑ 3 140 € за місяць</span><span style="padding:7px 12px;border-radius:999px;background:rgba(255,255,255,.12);font-size:14px">активи 498 900 €</span><span style="padding:7px 12px;border-radius:999px;background:rgba(255,255,255,.12);font-size:14px">борги −86 520 €</span></div></div><div style="height:56px">{spark(HIST, 500, 56, "#D7F36B")}</div>')}
{t("grid-column:span 2;grid-row:span 2;padding:0", f'<img src="{COVER}" alt="Квартира на Подолі" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"><div style="position:absolute;inset:0;background:linear-gradient(transparent 45%,rgba(0,0,0,.72))"></div><div style="position:absolute;left:24px;right:24px;bottom:22px;color:#fff;display:flex;justify-content:space-between;align-items:flex-end"><div><div style="font-size:14px;opacity:.85">Нерухомість · 62 % активів</div><div style="font-size:24px;font-weight:600">Квартира на Подолі</div><div style="font-size:14px;opacity:.85">оцінка 14 міс. тому · іпотека LTV 26 %</div></div><b style="font-size:28px">310 000 €</b></div>')}
{t("background:#D7F36B", f'<div style="font-size:14px;opacity:.7">Можна витратити</div><div style="font-size:34px;font-weight:600;margin:4px 0 10px">{money(3802)}</div>{bar(*SPEND_USED, 6, "rgba(0,0,0,.1)")}')}
{t("background:#fff", f'<div style="font-size:14px;color:#777">Портфель</div><div style="font-size:30px;font-weight:600;margin-top:4px">96 400 €</div><div style="font-size:14px;color:#13A37F">+2,6 % за місяць</div>')}
{t("grid-column:span 2;background:#FFD9D2", f'<div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:16px">Потребує уваги · 5</b><a href="#" style="font-size:14px;text-decoration:underline">Усі</a></div>' + "".join(f'<div style="display:flex;gap:10px;align-items:center;font-size:14px;margin-top:10px"><span style="color:{c}">{svg(ic,16)}</span>{tt}</div>' for ic,c,tt,a in ATT[:3]))}
{t("background:#fff", f'<div style="display:flex;justify-content:space-between"><div style="font-size:14px;color:#777">Сейф</div>{svg("lock",17)}</div><div style="font-size:30px;font-weight:600;margin-top:4px">16</div><div style="font-size:14px;color:#B7791F">2 документи спливають</div>')}
{t("background:#fff", f'<div style="font-size:14px;color:#777">Наступний платіж</div><div style="font-size:30px;font-weight:600;margin-top:4px">−25 €</div><div style="font-size:14px;color:#777">Інтернет · 20 груд. 2026 р.</div>')}
{t("grid-column:span 2;background:#fff", f'<b style="font-size:16px">Розподіл активів</b><div style="margin:16px 0 12px">{alloc_strip(22,4,8)}</div><div style="display:flex;flex-wrap:wrap;gap:4px 16px;font-size:13px">' + "".join(f'<span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:{c};margin-right:6px"></span>{n} {pct(v,ASSETS)}%</span>' for n,v,c in ALLOC) + '</div>')}
{t("grid-column:span 2;padding:0", f'<img src="{G_MT}" alt="Карпати" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"><div style="position:absolute;inset:0;background:linear-gradient(90deg,rgba(0,0,0,.65),transparent)"></div><div style="position:absolute;left:22px;top:20px;bottom:20px;color:#fff;display:flex;flex-direction:column;justify-content:space-between;width:55%"><div style="font-size:14px;opacity:.85">Ціль · до 1 черв. 2027 р.</div><div><div style="font-size:22px;font-weight:600">Відпустка в Карпатах</div><div style="font-size:14px;margin:4px 0 8px">1 240 € з 2 000 € · 62 %</div>{plainbar(62, "#fff", 6, "rgba(255,255,255,.3)")}</div></div>')}
{t("grid-column:span 2;background:#fff", '<div style="display:flex;justify-content:space-between"><b style="font-size:16px">Рахунки</b><span style="font-size:14px;color:#777">гроші разом 114 880 €</span></div>' + "".join(f'<div style="display:flex;justify-content:space-between;font-size:14px;padding:6px 0;border-top:{"0" if i==0 else "1px solid #F0EFEC"};margin-top:{8 if i==0 else 0}px"><span>{n}</span><b>{eur(v)}</b></div>' for i,(n,v) in enumerate(ACCTS[:3])))}
</div></main></div>'''
    return "Onest", body
V[6] = ("Бенто різних розмірів", "Onest · чорна плитка з капіталом, фото квартири й цілі, лаймовий акцент", v6)

# ================================================================ 7. Top navigation with section menus
def v7():
    ink, mut, brand = "#0F172A", "#64748B", "#0E9F6E"
    tabs = "".join(f'<a href="#" style="height:60px;display:flex;align-items:center;font-size:14px;{"color:"+ink+";font-weight:600;box-shadow:inset 0 -2px "+brand if s=="Головна" else "color:"+mut}">{s} {"" if s=="Головна" else "▾"}</a>' for s, _, _ in NAV)
    dd = "".join(f'<div style="padding:6px 0;font-size:14px">{p}</div>' for p in NAV[2][2])
    card = lambda title, inner, st="": f'<section style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:18px 20px;{st}"><div style="display:flex;justify-content:space-between;margin-bottom:8px"><b style="font-size:16px">{title}</b><span style="font-size:13px;color:{mut}">Усі ›</span></div>{inner}</section>'
    gallery = "".join(f'<div style="flex:1;min-width:0"><div style="height:110px;border-radius:12px;background:{"url("+img+") center/cover" if img else "#F1F5F9"};display:flex;align-items:center;justify-content:center;color:{mut}">{"" if img else svg("frame",26,1.5)}</div><div style="font-size:14px;font-weight:500;margin-top:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{n}</div><div style="font-size:13px;color:{mut}">{eur(v)}</div></div>' for n, tt, v, img in GALLERY)
    body = f'''<div class="app" style="background:#F8FAFC;color:{ink};position:relative">
<header style="background:#fff;border-bottom:1px solid #E2E8F0;padding:0 32px;height:60px;display:flex;align-items:center;gap:28px"><b style="font-size:18px;color:{brand}">Willowsum</b>{tabs}
<div style="flex:1;max-width:320px;margin-left:auto">{l0(mut, "#F1F5F9")}</div><a href="#" style="background:{brand};color:#fff;padding:9px 16px;border-radius:10px;font-size:14px;font-weight:600">+ Додати</a><span style="width:34px;height:34px;border-radius:50%;background:#E2E8F0;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:600">В</span></header>
<div style="position:absolute;top:56px;left:330px;width:230px;background:#fff;border:1px solid #E2E8F0;border-radius:14px;box-shadow:0 12px 32px rgba(15,23,42,.12);padding:10px 16px;z-index:2"><div style="font-size:12px;color:{mut};margin-bottom:4px">Активи</div>{dd}</div>
<main style="padding:26px 32px 40px">
<div style="display:flex;justify-content:space-between;align-items:flex-end"><div><div style="font-size:14px;color:{mut}">Простір «Дім» · чистий капітал</div><div style="font-size:52px;font-weight:700;letter-spacing:-.03em">{money(NW)}</div></div>
<div style="display:flex;gap:34px;padding-bottom:10px">{"".join(f'<div><div style="font-size:13px;color:{mut}">{a}</div><div style="font-size:20px;font-weight:600">{b}</div></div>' for a,b in [("Активи", eur(ASSETS)), ("Борги", eur(-LIABS)), ("Можна витратити", eur(3802)), ("За місяць", "+3 140 €")])}</div></div>
<div style="display:flex;gap:10px;margin:20px 0">{"".join(f'<a href="#" style="flex:1;display:flex;gap:10px;align-items:center;background:#fff;border:1px solid #E2E8F0;border-left:3px solid {c};border-radius:12px;padding:12px 14px;font-size:13px">{tt}</a>' for ic,c,tt,a in ATT[:4])}</div>
<div style="display:grid;grid-template-columns:1.6fr 1fr;gap:16px">
{card("Активи", f'<div style="display:flex;gap:14px">{gallery}</div>')}
{card("Рахунки", "".join(f'<div style="display:flex;justify-content:space-between;padding:9px 0;border-top:1px solid #F1F5F9;font-size:14px"><span>{n}</span><b>{eur(v)}</b></div>' for n,v in ACCTS))}
{card("Останні транзакції", "".join(f'<div style="display:flex;justify-content:space-between;padding:9px 0;border-top:1px solid #F1F5F9;font-size:14px"><span>{m} <span style="color:{mut}">· {c} · {d}</span></span><b>{eur(-a)}</b></div>' for m,c,a,d in TX))}
{card("Бюджет грудня", f'<div style="font-size:28px;font-weight:700">{eur(3802)}</div><div style="font-size:13px;color:{mut};margin-bottom:12px">можна витратити · 190 € на день</div>{bar(*SPEND_USED, 8, "#F1F5F9")}<div style="font-size:13px;color:{mut};margin-top:8px">витрачено 2 638 € з 3 170 €</div>')}
</div></main></div>'''
    return "Commissioner", body
V[7] = ("Меню зверху", "Commissioner · без бічної панелі, розділи вгорі з випадними підсторінками, більше ширини для даних", v7)

# ================================================================ 8. Solid colour header
def v8():
    g, ink, mut, lime = "#0F3B2E", "#14211C", "#66736B", "#D7F36B"
    navs = "".join(f'<span style="{"font-weight:600;opacity:1" if s=="Головна" else "opacity:.6"}">{s}</span>' for s, _, _ in NAV)
    card = lambda inner, st="": f'<section style="background:#fff;border-radius:22px;padding:22px 24px;box-shadow:0 10px 30px rgba(15,59,46,.07);{st}">{inner}</section>'
    body = f'''<div class="app" style="background:#F3F5F3;color:{ink}">
<div style="background:{g};color:#fff;padding:20px 40px 116px">
<div style="display:flex;align-items:center;gap:26px;font-size:14px"><b style="font-size:18px">Willowsum</b>{navs}<span style="margin-left:auto;display:flex;align-items:center;gap:8px;background:rgba(255,255,255,.1);border-radius:999px;padding:8px 14px;width:300px;opacity:.85">{svg("spark",15)}Запитайте про свої гроші…</span><span style="opacity:.8">{svg("bell",18)}</span><span style="border:1px solid rgba(255,255,255,.3);padding:7px 14px;border-radius:999px">Простір «Дім» ▾</span></div>
<div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:46px">
<div><div style="font-size:16px;opacity:.75">Чистий капітал родини</div><div style="font-size:84px;font-weight:500;letter-spacing:-.03em;line-height:1.05">{money(NW,0.5)}</div><div style="font-size:16px"><span style="color:{lime}">↑ 3 140 € · +0,8 %</span> <span style="opacity:.7">за грудень</span></div></div>
<div style="width:420px">{spark(HIST, 420, 90, lime, "rgba(215,243,107,.10)")}</div></div></div>
<main style="padding:0 40px 40px;margin-top:-76px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px;align-items:start">
{card(f'<div style="display:flex;justify-content:space-between"><b style="font-size:17px">Потребує уваги</b><span style="background:{g};color:#fff;border-radius:999px;font-size:12px;padding:2px 9px">5</span></div>' + "".join(f'<div style="display:flex;gap:12px;padding:12px 0;border-top:{"0" if i==0 else "1px solid #EEF1EE"};margin-top:{8 if i==0 else 0}px;font-size:14px"><span style="color:{c}">{svg(ic,17)}</span><div><div>{tt}</div><a href="#" style="font-weight:600;color:{g}">{a} ›</a></div></div>' for i,(ic,c,tt,a) in enumerate(ATT[:4])), "grid-row:span 2")}
{card(f'<div style="font-size:14px;color:{mut}">Можна витратити до кінця грудня</div><div style="font-size:40px;font-weight:600">{money(3802)}</div><div style="margin:12px 0 8px">{bar(*SPEND_USED, 8, "#EEF1EE")}</div><div style="font-size:13px;color:{mut}">витрачено 2 638 € з 3 170 € · 190 € на день</div>')}
{card(f'<b style="font-size:17px">Активи і борги</b>' + "".join(f'<div style="display:flex;justify-content:space-between;padding:9px 0;font-size:14px;border-top:{"0" if i==0 else "1px solid #EEF1EE"};margin-top:{10 if i==0 else 0}px"><span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:{c};margin-right:8px"></span>{n}</span><b>{eur(v)}</b></div>' for i,(n,v,c) in enumerate(ALLOC)) + "".join(f'<div style="display:flex;justify-content:space-between;padding:9px 0;font-size:14px;border-top:1px solid #EEF1EE;color:#9B2C2C"><span>{n}</span><b>{eur(-v)}</b></div>' for n,v in LIAB), "grid-row:span 2")}
{card(f'<b style="font-size:17px">Цілі</b>' + "".join(f'<div style="display:flex;gap:12px;align-items:center;margin-top:14px"><img src="{gi}" alt="{n}" style="width:44px;height:44px;border-radius:12px;object-fit:cover"><div style="flex:1"><div style="display:flex;justify-content:space-between;font-size:14px"><span>{n}</span><span style="color:{mut}">{pct(a,t)}%</span></div><div style="margin-top:7px">{plainbar(pct(a,t), g, 6, "#EEF1EE")}</div></div></div>' for n,a,t,d,gi in GOALS))}
</main></div>'''
    return "Jost", body
V[8] = ("Кольорова шапка", "Jost · глибокий зелений замість темно-синього, лаймовий акцент, картки наїжджають на шапку", v8)

# ================================================================ 9. Wealth map (treemap)
def v9():
    ink, mut = "#1B1B1F", "#707078"
    def cell(n, v, c, grow, sub, big=False, img=None):
        bgimg = f"background:linear-gradient(rgba(0,0,0,.15),rgba(0,0,0,.6)),url({img}) center/cover;color:#fff;" if img else f"background:{c}1F;"
        return f'<div style="flex:{grow} 1 0;min-width:0;border-radius:16px;padding:{16 if v >= 20000 else 12}px;{bgimg}display:flex;flex-direction:column;justify-content:space-between"><div style="display:flex;justify-content:space-between;gap:6px;font-size:14px;font-weight:500"><span>{n}</span>{"" if v < 20000 else f'<span style="opacity:.7">{pct(v,ASSETS)}%</span>'}</div><div><div style="font-size:{30 if big else (16 if v < 20000 else 20)}px;font-weight:600">{eur(v)}</div>{"" if v < 20000 else f'<div style="font-size:12px;opacity:.75">{sub}</div>'}</div></div>'
    tree = f'''<div style="display:flex;gap:8px;height:430px">
<div style="flex:310000 1 0;display:flex">{cell("Квартира на Подолі", 310000, "#3F6FD8", 1, "нерухомість · іпотека 79 300 €", True, COVER)}</div>
<div style="flex:188900 1 0;display:flex;flex-direction:column;gap:8px">
<div style="flex:96400 1 0;display:flex;gap:8px">{cell("VWCE · IBKR", 62100, "#13A37F", 62100, "ETF · +2,6 % за місяць", True)}{cell("Облігації ОВДП", 34300, "#13A37F", 34300, "до 2028 р.")}</div>
<div style="flex:92500 1 0;display:flex;gap:8px">{cell("Гроші", 41800, "#7A8699", 41800, "4 рахунки")}<div style="flex:50700 1 0;display:flex;flex-direction:column;gap:8px"><div style="flex:24500 1 0;display:flex">{cell("Škoda Octavia", 24500, "#E58A2E", 1, "авто")}</div><div style="flex:26200 1 0;display:flex;gap:8px">{cell("Колекції", 18200, "#B65FCF", 15000, "2 предмети")}{cell("Крипто", 8000, "#E2B714", 11200, "2 гаманці")}</div></div></div></div></div>'''
    navs = ""
    for s, ic, pages in NAV:
        navs += f'<div style="display:flex;gap:10px;align-items:center;padding:9px 12px;font-size:14px;font-weight:600;color:{ink if s=="Головна" else mut}">{svg(ic,17)}{s}</div>'
    body = f'''<div class="app" style="background:#fff;color:{ink};display:flex">
<aside style="width:220px;padding:22px 12px;background:#F7F7F8;display:flex;flex-direction:column;gap:1px"><b style="padding:0 12px 4px;font-size:16px">Willowsum</b><div style="font-size:13px;color:{mut};padding:0 12px 16px">Простір «Дім» ▾</div>
<a href="#" style="margin:0 0 12px;padding:9px;border-radius:10px;background:{ink};color:#fff;text-align:center;font-weight:600;font-size:14px">+ Додати</a>{navs}</aside>
<main style="flex:1;padding:22px 34px 40px">{l0(mut, "#F4F4F6")}
<div style="display:flex;gap:44px;align-items:flex-end;margin:26px 0 20px">
<div><div style="font-size:14px;color:{mut}">Чистий капітал</div><div style="font-size:56px;font-weight:600;letter-spacing:-.03em;line-height:1.05">{money(NW)}</div></div>
{"".join(f'<div style="padding-bottom:8px"><div style="font-size:13px;color:{mut}">{a}</div><div style="font-size:20px;font-weight:600">{b}</div></div>' for a,b in [("Активи", eur(ASSETS)), ("Борги", eur(-LIABS)), ("За місяць", "+3 140 €"), ("Можна витратити", eur(3802))])}</div>
<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px"><b style="font-size:18px">Мапа капіталу</b><div style="display:flex;gap:4px;background:#F4F4F6;border-radius:10px;padding:3px;font-size:13px">{"".join(f'<span style="padding:5px 11px;border-radius:7px;{"background:#fff;font-weight:600" if i==0 else "color:"+mut}">{x}</span>' for i,x in enumerate(["За типом","За власником","За локацією","За валютою"]))}</div></div>
{tree}
<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-top:18px">{"".join(f'<div style="display:flex;gap:12px;align-items:center;padding:14px;border-radius:14px;background:#F7F7F8;font-size:14px"><span style="color:{c}">{svg(ic,17)}</span><span>{tt}</span></div>' for ic,c,tt,a in ATT[:3])}</div>
</main></div>'''
    return "Fira Sans", body
V[9] = ("Мапа капіталу", "Fira Sans · головний елемент — мапа: площа — вартість, перемикач «за типом, власником, локацією, валютою»", v9)

# ================================================================ 10. Timeline
def v10():
    ink, mut, acc = "#16181D", "#737782", "#E4572E"
    ev = ""
    for i, (d, n, k, a, ic) in enumerate(EVENTS):
        col = acc if ic in ("shield", "doc") else ink
        ev += f'''<div style="display:grid;grid-template-columns:120px 28px 1fr auto;column-gap:14px;align-items:stretch;min-height:74px">
<div style="font-size:13px;color:{mut};padding-top:3px;text-align:right">{d}</div>
<div style="display:flex;flex-direction:column;align-items:center;height:100%"><span style="width:28px;height:28px;border-radius:50%;background:{col if ic in ("shield","doc") else "#fff"};color:{"#fff" if ic in ("shield","doc") else ink};border:1.5px solid {col};display:flex;align-items:center;justify-content:center">{svg(ic,14,2)}</span>{"" if i==len(EVENTS)-1 else '<span style="flex:1;width:2px;background:#E3E4E8;margin:4px 0"></span>'}</div>
<div><div style="font-size:15px;font-weight:600">{n}</div><div style="font-size:13px;color:{mut}">{k}</div></div><b style="font-size:15px">{eur(a, "+") if a else ""}</b></div>'''
    navs = "".join(f'<a href="#" style="display:flex;gap:10px;align-items:center;padding:10px 12px;border-radius:10px;font-size:14px;{"background:"+ink+";color:#fff;font-weight:600" if s=="Головна" else "color:"+mut}">{svg(ic,17)}{s}</a>' for s, ic, _ in NAV)
    side = lambda title, inner: f'<section style="background:#fff;border:1px solid #ECEDEF;border-radius:20px;padding:20px">{"<b style=font-size:16px>"+title+"</b>" if title else ""}{inner}</section>'
    body = f'''<div class="app" style="background:#FAFAFB;color:{ink};display:flex">
<aside style="width:210px;padding:24px 14px;display:flex;flex-direction:column;gap:2px"><b style="padding:0 12px 4px;font-size:16px">Willowsum</b><div style="font-size:13px;color:{mut};padding:0 12px 18px">Простір «Дім» ▾</div>
<a href="#" style="margin-bottom:14px;padding:10px;border-radius:10px;background:{acc};color:#fff;text-align:center;font-weight:600;font-size:14px">+ Додати</a>{navs}</aside>
<main style="flex:1;padding:24px 32px 36px 12px">{l0(mut, "#fff", "1px solid #ECEDEF")}
<div style="display:grid;grid-template-columns:1fr 340px;gap:28px;margin-top:24px">
<div>
<div style="display:flex;gap:40px;align-items:flex-end"><div><div style="font-size:14px;color:{mut}">Чистий капітал · 12 груд. 2026 р.</div><div style="font-size:52px;font-weight:600;letter-spacing:-.03em">{money(NW)}</div></div><div style="padding-bottom:12px;font-size:14px;color:#1E7F4F;font-weight:600">↑ 3 140 € за місяць</div></div>
<div style="display:flex;justify-content:space-between;align-items:baseline;margin:30px 0 18px"><b style="font-size:20px">Що попереду</b><div style="display:flex;gap:6px;font-size:13px">{"".join(f'<span style="padding:6px 12px;border-radius:999px;{"background:"+ink+";color:#fff" if i==0 else "background:#fff;border:1px solid #ECEDEF"}">{x}</span>' for i,x in enumerate(["Усе","Платежі","Документи","Страхування","Інвестиції"]))}</div></div>
{ev}</div>
<div style="display:flex;flex-direction:column;gap:14px">
{side("", f'<div style="font-size:14px;color:{mut}">Можна витратити до кінця грудня</div><div style="font-size:34px;font-weight:600">{money(3802)}</div><div style="margin:12px 0 8px">{bar(*SPEND_USED, 6, "#F0F1F3")}</div><div style="font-size:13px;color:{mut}">2 638 € з 3 170 € · 190 € на день</div>')}
{side("Розподіл", f'<div style="margin:14px 0 10px">{alloc_strip(10,2,3)}</div>' + "".join(f'<div style="display:flex;justify-content:space-between;font-size:13px;padding:3px 0"><span>{n}</span><span style="color:{mut}">{eur(v)}</span></div>' for n,v,c in ALLOC))}
{side("Цілі", "".join(f'<div style="margin-top:12px"><div style="display:flex;justify-content:space-between;font-size:13px"><span>{n}</span><span style="color:{mut}">{pct(a,t)}%</span></div><div style="margin-top:6px">{plainbar(pct(a,t), ink, 5, "#F0F1F3")}</div></div>' for n,a,t,d,gi in GOALS))}
</div></div></main></div>'''
    return "Montserrat", body
V[10] = ("Стрічка подій", "Montserrat · головне — що попереду: платежі, строки документів і полісів, дивіденди", v10)

import re
def typo(html):
    def fix(m):
        t = m.group(0)
        t = re.sub(r"(?<=\d) (?=\d{3}\b)", "\u00a0", t)
        t = re.sub(r"(?<=\d) (?=€|%|тис\.)", "\u00a0", t)
        t = re.sub(r"(?<=\d)%", "\u00a0%", t)
        t = re.sub(r"(^|[\s(>·])-(?=\d)", lambda k: k.group(1) + "\u2212", t)
        return t
    head, sep, rest = html.partition("</helmet>")
    return head + sep + re.sub(r">[^<]+<", fix, rest)
OUT = "/private/tmp/claude-501/s/781869695527/scratchpad/rd/project"
for k, (title, desc, fn) in V.items():
    font, body = fn()
    open(os.path.join(OUT, f"W{k:02d}.dc.html"), "w").write(typo(page(f"Спроба 5 · {k} · {title}", font, body)))
print("ok")
