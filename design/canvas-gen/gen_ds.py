#!/usr/bin/env python3
# Willowsum design system (from attempt 8г): DS01 foundations, DS02 components, DS03 patterns.
import os, sys, re
HERE = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(HERE, "gen11.py")).read()
exec(src[:src.index('CTL = f".ctl')])
OUTDS = sys.argv[1]
CTL = f".ctl{{display:inline-flex;align-items:center;gap:6px;height:38px;padding:0 14px;border-radius:12px;font-size:14px;background:#fff;border:1px solid {LINE};color:{INK}}}"

def board(title, sub, body):
    return f'''<div class="app" style="background:#FAFAFA;color:{INK};padding:48px 56px 56px">
<div style="display:flex;align-items:flex-end;justify-content:space-between;border-bottom:1px solid {LINE};padding-bottom:20px"><div><div class="k">Willowsum · дизайн-система</div><h1 style="margin:8px 0 0;font-size:34px;font-weight:600;letter-spacing:-.015em">{title}</h1></div><div style="font-size:14px;color:{MUT};max-width:460px;text-align:right">{sub}</div></div>{body}</div>'''

def sect(title, ref, body, note=""):
    return f'''<section style="margin-top:40px"><div style="display:flex;align-items:baseline;gap:12px"><h2 style="margin:0;font-size:20px;font-weight:600">{title}</h2><span class="k">{ref}</span></div>{f'<p style="margin:6px 0 0;font-size:14px;color:{MUT};max-width:900px">{note}</p>' if note else ""}<div style="margin-top:16px">{body}</div></section>'''

def card(inner, pad=24):
    return f'<div class="c" style="padding:{pad}px">{inner}</div>'

def code(t): return f'<code style="font-family:ui-monospace,Menlo,monospace;font-size:12px;background:#F4F5F7;border-radius:6px;padding:2px 6px;color:#3B4048">{t}</code>'

# ---------------------------------------------------------------- DS01 · Основи
def swatch(name, hexv, role, dark=False, border=False):
    return (f'<div><div style="height:64px;border-radius:12px;background:{hexv};{"border:1px solid "+LINE if border else ""}"></div>'
            f'<div style="margin-top:8px;font-size:13.5px;font-weight:600">{name}</div><div style="font-size:12px;color:{MUT}">{hexv.upper()} · {role}</div></div>')

def ds01():
    groups = [
        ("Поверхні й текст", [("surface-100", "#FAFAFA", "тло сторінки", 1), ("surface-200", "#FFFFFF", "картки, поля", 1), ("surface-300", "#F4F5F7", "заглиблення, вкладені панелі", 0), ("track", "#EEEFF2", "доріжка смуги", 0),
                              ("ink", "#15181C", "текст, суми, дія сторінки", 0), ("ink-muted", "#6E7480", "підписи, 4,8 : 1 на білому", 0), ("line", "#E8E8EC", "рамки карток", 0), ("line-soft", "#F0F0F3", "роздільники рядків", 0)]),
        ("Бренд «верба»", [("brand", ACC, "основна кнопка, ціль, фокус", 0), ("brand-hover", "#275C4B", "наведення", 0), ("brand-pressed", "#1F4B3D", "натискання", 0), ("brand-tint", ACC_BG, "тонові плитки, Сейф", 0),
                            ("brand-tint-2", "#DCE8E2", "минулі капсули", 0), ("on-brand", "#FFFFFF", "текст на brand", 1), ("border-control", "#8A909B", "рамка поля, 3 : 1", 0), ("notify", "#E5484D", "крапка нового", 0)]),
        ("Зміна й стан (DS-07, CMP-08)", [("gain", GAIN, "краще, понад 10 %", 0), ("gain-soft", GAIN_S, "краще, до 10 %", 0), ("loss", LOSS, "гірше, понад 10 %", 0), ("loss-soft", LOSS_S, "гірше, до 10 %", 0),
                                          ("ok-dot", "#12B76A", "застраховано, активний", 0), ("warn", "#A15C07", "текст попередження", 0), ("warn-dot", "#F79009", "спливає, без поліса", 0), ("neutral-dot", "#9AA3AF", "не почато", 0)]),
    ]
    g = "".join(sect(t, "DS-06" if i < 2 else "DS-07", f'<div style="display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:14px">{"".join(swatch(n,h,r,border=b) for n,h,r,b in items)}</div>') for i, (t, items) in enumerate(groups))
    cats = [("Нерухомість", "home", "#3F6FD8", "#EEF1F6"), ("Інвестиції", "chart", "#13A37F", "#E8F5F0"), ("Гроші", "wallet", "#7A8699", "#F0F2F4"), ("Авто", "car", "#C76E18", "#FBF0E4"), ("Колекції", "gem", "#9446AE", "#F5EAF8"), ("Крипто", "coin", "#A88507", "#FBF5DC")]
    catrow = "".join(f'<div class="c" style="padding:16px;display:flex;gap:12px;align-items:center;box-shadow:none"><span style="width:44px;height:44px;border-radius:14px;background:{t};color:{c};display:flex;align-items:center;justify-content:center">{svg(ic,20)}</span><div><div style="font-size:14px;font-weight:600">{n}</div><div style="font-size:12px;color:{MUT}">{c.upper()} · {t.upper()}</div></div></div>' for n, ic, c, t in cats)
    usage = [("usage-0", "#0E7A3B", "0 %"), ("usage-30", "#34A853", "30 %"), ("usage-55", "#7CC242", "55 %"), ("usage-75", "#C9C21A", "75 %"), ("usage-95", "#FBBC05", "95–100 %")]
    over = [("over-1", "#E3A39B", "<5 %"), ("over-2", "#D98579", "5–10"), ("over-3", "#CC6455", "10–20"), ("over-4", "#BD4636", "20–50"), ("over-5", "#A93222", "50–100"), ("over-6", "#952416", "100–200"), ("over-7", "#86190D", "200–500"), ("over-8", "#7A0F08", "≥500 %")]
    scale = (f'<div style="display:grid;grid-template-columns:5fr 8fr;gap:20px">' +
             card(f'<div class="k">Використання ліміту</div><div style="height:14px;border-radius:7px;margin-top:12px;background:linear-gradient(90deg,#0E7A3B 0%,#34A853 30%,#7CC242 55%,#C9C21A 75%,#FBBC05 95%,#FBBC05 100%)"></div><div style="display:flex;justify-content:space-between;font-size:12px;color:{MUT};margin-top:8px">{"".join(f"<span>{p}</span>" for _,_,p in usage)}</div>') +
             card(f'<div class="k">Перевищення: частка перевитрати від суми необов’язкових лімітів</div><div style="display:grid;grid-template-columns:repeat(8,1fr);gap:4px;margin-top:12px">{"".join(f"<div><div style=\"height:14px;border-radius:4px;background:{h}\"></div><div style=\"font-size:11.5px;color:{MUT};margin-top:6px\">{p}</div></div>" for _,h,p in over)}</div>') + '</div>')
    type_rows = [("display", "50 / 300 · −0,02em", f'<span class="num" style="font-size:50px;font-weight:300;letter-spacing:-.02em;line-height:1">{money(412380, .55)}</span>', "сума в банері; «€» 55 % кегля"),
                 ("amount-l", "32 / 300 · −0,01em", f'<span style="font-size:32px;font-weight:300;letter-spacing:-.01em">{eur(262000)}</span>', "головна сума картки"),
                 ("title-1", "26 / 600 · −0,01em", '<span style="font-size:26px;font-weight:600;letter-spacing:-.01em">Головна</span>', "заголовок сторінки"),
                 ("title-2", "20 / 600", '<span style="font-size:20px;font-weight:600">Колекція активів</span>', "заголовок секції"),
                 ("amount-m", "20 / 500", f'<span style="font-size:20px;font-weight:500">{eur(96400)}</span>', "суми в плитках і показниках"),
                 ("title-3", "18 / 600", '<span style="font-size:18px;font-weight:600">Квартира на Подолі</span>', "назва об’єкта"),
                 ("body-l", "15 / 400–600", '<span style="font-size:15px">Кафе і ресторани</span>', "меню, рядок списку"),
                 ("body", "14 / 400", '<span style="font-size:14px">можна витратити до 31 груд. 2026 р.</span>', "основний текст"),
                 ("caption", "13 / 400 · muted", f'<span style="font-size:13px;color:{MUT}">2 об’єкти · Київ · 74 м²</span>', "підписи"),
                 ("caption-s", "12 / 400 · muted", f'<span style="font-size:12px;color:{MUT}">1 груд. 2026 р.</span>', "осі, дрібні підписи"),
                 ("kicker", "11 / 500 · ВЕЛИКІ · +0,14em", '<span class="k">Чистий капітал</span>', "мітка над сумою чи карткою")]
    typo_tbl = "".join(f'<div style="display:grid;grid-template-columns:130px 190px 1fr 260px;align-items:center;gap:16px;padding:12px 0;border-top:{"0" if i==0 else "1px solid #F0F0F3"}"><b style="font-size:13px">{n}</b><span style="font-size:12.5px;color:{MUT}">{s}</span><div>{ex}</div><span style="font-size:12.5px;color:{MUT}">{u}</span></div>' for i, (n, s, ex, u) in enumerate(type_rows))
    space = "".join(f'<div style="display:flex;flex-direction:column;align-items:center;gap:6px"><div style="width:{v}px;height:{v}px;background:{ACC_BG};border:1px solid #C9DDD3;border-radius:3px"></div><span style="font-size:12px;color:{MUT}">{v}</span></div>' for v in [4, 8, 12, 16, 20, 24, 32, 40])
    radii = "".join(f'<div style="text-align:center"><div style="width:84px;height:64px;border:1.5px solid {INK};border-radius:{r}px;margin:0 auto"></div><div style="font-size:13px;font-weight:600;margin-top:8px">{n} · {r if r<99 else "∞"}</div><div style="font-size:12px;color:{MUT}">{u}</div></div>' for n, r, u in [("r-sm", 8, "тег, міні-плитка"), ("r-md", 12, "кнопка, поле, фото в мозаїці"), ("r-lg", 16, "іконка-плитка, вкладена панель"), ("r-xl", 20, "картка"), ("r-2xl", 24, "банер, картка об’єкта"), ("r-full", 999, "смуга, аватар")])
    shadows = "".join(f'<div style="text-align:center"><div style="width:150px;height:84px;background:#fff;border-radius:16px;margin:0 auto;box-shadow:{s};{b}"></div><div style="font-size:13px;font-weight:600;margin-top:12px">{n}</div><div style="font-size:12px;color:{MUT};max-width:180px;margin:2px auto 0">{u}</div></div>' for n, s, b, u in [
        ("elev-0", "none", f"border:1px solid {LINE}", "вкладені картки, плитка «додати»"), ("elev-1", SH, f"border:1px solid {LINE}", "картки, банер, кнопки керування"),
        ("elev-2", "0 4px 8px rgba(20,24,30,.06),0 16px 40px rgba(20,24,30,.10)", "", "меню, підказки, спливні"), ("plate", "0 1px 3px rgba(0,0,0,.12)", "", "біла плашка на фото")])
    photo = (f'<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px">'
             f'<div>{card(f"<div style=\"height:120px;border-radius:12px;overflow:hidden;position:relative\"><img src=\"{COVER}\" alt=\"\" style=\"position:absolute;right:0;top:0;height:100%;width:70%;object-fit:cover;{FADE}\"></div>",12)}<div style="font-size:13px;font-weight:600;margin-top:10px">Розчинення</div><div style="font-size:12px;color:{MUT}">фото праворуч, маска 90° від прозорого до 30 %; текст лише на білому</div></div>'
             f'<div>{card(f"<div style=\"height:120px;border-radius:12px;overflow:hidden;position:relative\"><img src=\"{G_MT}\" alt=\"\" style=\"position:absolute;inset:0;width:100%;height:100%;object-fit:cover;filter:grayscale(1) brightness(1.08) contrast(.9)\"><img src=\"{G_MT}\" alt=\"\" style=\"position:absolute;inset:0;width:100%;height:100%;object-fit:cover;clip-path:inset(0 38% 0 0)\"></div>",12)}<div style="font-size:13px;font-weight:600;margin-top:10px">Сіре — ще не зібране</div><div style="font-size:12px;color:{MUT}">кольорова частка = прогрес; сірий фільтр, межа 2 px білим</div></div>'
             f'<div>{card(f"<div style=\"height:120px;border-radius:12px;overflow:hidden;position:relative\"><img src=\"{COVER}\" alt=\"\" style=\"position:absolute;inset:0;width:100%;height:100%;object-fit:cover\"><span style=\"position:absolute;left:8px;bottom:8px\">{pill("Нерухомість · 62 %")}</span></div>",12)}<div style="font-size:13px;font-weight:600;margin-top:10px">Плашка на фото</div><div style="font-size:12px;color:{MUT}">білий, r-sm 9, тінь plate; ніколи текст прямо на фото, без затемнення</div></div>'
             f'<div>{card(f"<div style=\"height:120px;border-radius:12px;position:relative;background:rgba(21,24,28,.40);display:flex;align-items:center;justify-content:center\"><div style=\"background:#fff;border-radius:16px;padding:14px 18px;font-size:13px;box-shadow:0 16px 40px rgba(20,24,30,.18)\">Діалог</div></div>",12)}<div style="font-size:13px;font-weight:600;margin-top:10px">Затемнення</div><div style="font-size:12px;color:{MUT}">лише під діалогом: ink 40 % + розмиття 4 px; на фото затемнень немає</div></div></div>')
    icons = "".join(f'<div style="display:flex;flex-direction:column;align-items:center;gap:8px;font-size:12px;color:{MUT}"><span style="color:{INK}">{svg(n,s)}</span>{n} · {s}</div>' for n, s in [("home", 16), ("wallet", 18), ("chart", 20), ("lock", 22), ("goal", 20), ("search", 18), ("bell", 18), ("eye", 18), ("plus", 16), ("chev", 16), ("up", 14), ("down", 14)])
    body = (g + sect("Категорії активів", "DS-07 · пропозиція", f'<div style="display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:14px">{catrow}</div>', "Колір — для іконки, смуги складу й крапки; тон — для плитки без фото. Значення не збігаються з chart-cat-1…6 у DS-07: потрібне рішення, яку палітру лишити.")
            + sect("Шкала лімітів", "DS-07 · без змін", scale, "Правило кольорів смуг лишається як є.")
            + sect("Типографіка · Onest", "DS-08", card(typo_tbl), "Цифри завжди табличні. Сума: нерозривні пробіли в розрядах, «−» замість дефіса, «€» після числа (DS-04).")
            + f'<div style="display:grid;grid-template-columns:1fr 1fr;gap:24px">'
            + sect("Відступи", "DS-09", card(f'<div style="display:flex;align-items:flex-end;gap:22px">{space}</div><div style="font-size:13px;color:{MUT};margin-top:18px;line-height:1.6">крок 4 · сітка карток 16 · між секціями 32 · поля картки 24 · поля сторінки 40 · ширина вмісту до 1200 · шапка 68</div>'))
            + sect("Скруглення", "DS-09", card(f'<div style="display:grid;grid-template-columns:repeat(6,1fr);gap:8px">{radii}</div>')) + '</div>'
            + sect("Тіні й рівні", "DS-09", card(f'<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:16px;padding:8px 0">{shadows}</div>'))
            + sect("Фото, градієнти, затемнення", "DS-12", photo, "Градієнтів лише два: шкала лімітів і маска розчинення фото. Без кольорових заливок-градієнтів і затемнень поверх фото.")
            + sect("Іконки", "DS-12", card(f'<div style="display:grid;grid-template-columns:repeat(12,1fr);gap:8px">{icons}</div><div style="font-size:13px;color:{MUT};margin-top:16px">контур, сітка 24, лінія 1,75, кінці округлі · 16 у тексті, 18 у кнопках, 20 у плитках 44 × 44, 40 / 1,4 у великій плитці без фото</div>')))
    return board("Основи", "Кольори, шрифт, відступи, скруглення, тіні, фото й іконки. Назви токенів — як у DS-06…DS-12; змінено значення.", body)

# ---------------------------------------------------------------- DS02 · Компоненти
def ds02():
    def lab(t, s=""): return f'<div style="font-size:12px;color:{MUT};margin-top:8px">{t}{(" · " + s) if s else ""}</div>'
    def cell(inner, t, s=""): return f'<div>{inner}{lab(t, s)}</div>'
    btn = "".join([
        cell(f'<a href="#" class="btn" style="background:{ACC};color:#fff">{svg("plus",16,2.2)}Додати</a>', "основна", "brand · одна на екран, у шапці"),
        cell(f'<a href="#" class="btn" style="background:{INK};color:#fff">{svg("plus",15,2.2)}Витрата</a>', "дія сторінки", "ink · над списком"),
        cell(f'<a href="#" class="btn" style="background:#fff;border:1px solid {LINE}">Сортувати: вартість ▾</a>', "другорядна", "біла з рамкою"),
        cell(f'<a href="#" class="btn" style="background:{ACC_BG};color:{ACC}">Перенести ліміт</a>', "тонова", "brand-tint"),
        cell(f'<a href="#" class="btn" style="color:{ACC};padding:0 6px">Усі активи {chev("right",14,2)}</a>', "текстова", "посилання з галочкою"),
        cell(f'<button type="button" aria-label="Пошук" style="width:40px;height:40px;border-radius:12px;border:1px solid {LINE};background:#fff;display:flex;align-items:center;justify-content:center;color:{INK}">{svg("search",18)}</button>', "іконка", "40 × 40, r-md"),
    ])
    states = "".join(cell(f'<a href="#" class="btn" style="{st}">Додати</a>', n, d) for n, st, d in [
        ("спокій", f"background:{ACC};color:#fff", ""), ("наведення", "background:#275C4B;color:#fff", "brand-hover"), ("натиснуто", "background:#1F4B3D;color:#fff;transform:scale(.98)", "brand-pressed, 98 %"),
        ("фокус", f"background:{ACC};color:#fff;outline:3px solid {ACC};outline-offset:2px", "кільце 3 px, відступ 2"), ("вимкнено", f"background:#EEEFF2;color:#9AA1AB", "без тіні")])
    ctl = "".join([cell(f'<span class="ctl">Простір «Дім» ▾</span>', "керування", "38 px, біле, r-md"), cell(f'<span class="ctl">‹ Грудень 2026 р. ›</span>', "період"), cell(f'<span class="ctl">{svg("users",15)} Доступ</span>', "з іконкою")])
    nav = (f'<div style="display:flex;gap:30px;border-bottom:1px solid {LINE};background:#fff;padding:0 20px;border-radius:12px 12px 0 0">' + "".join(f'<a href="#" style="position:relative;padding:18px 2px;font-size:15px;{"font-weight:600" if i==0 else "color:"+MUT}">{n}{"<span style=position:absolute;left:0;right:0;bottom:-1px;height:2px;background:#15181C;border-radius:2px></span>" if i==0 else ""}</a>' for i, n in enumerate(NAV)) + '</div>')
    tabs = f'<div style="display:flex;gap:28px;border-bottom:1px solid {LINE}">' + "".join(f'<a href="#" style="padding:8px 0;font-size:15px;{"font-weight:600;border-bottom:2px solid "+INK if i==0 else "color:"+MUT}">{t}</a>' for i, t in enumerate(["Категорії", "План", "Порівняння", "Тренд"])) + '</div>'
    tags = "".join([cell(f'<span class="tag" style="background:#fff;border:1px solid {LINE};color:#137A4B"><span class="dot" style="background:#12B76A"></span>Застраховано</span>', "стан", "крапка + слово"),
                    cell(f'<span class="tag" style="background:#fff;border:1px solid {LINE};color:#A15C07"><span class="dot" style="background:#F79009"></span>Без поліса</span>', "попередження"),
                    cell(f'<span class="tag" style="background:{ACC_BG};color:{ACC}">2 спливають</span>', "лічильник", "тон brand"),
                    cell(pill("Нерухомість · 62 %"), "плашка на фото", "біла, plate")])
    deltas = "".join([cell(delta_html("+", "0,8 %", size=14), "краще ≤ 10 %", "gain-soft"), cell(delta_html("+", "41,6 %", size=14), "краще > 10 %", "gain"),
                      cell(delta_html("−", "2,0 %", size=14), "гірше ≤ 10 %", "loss-soft"), cell(delta_html("−", "14,0 %", size=14), "гірше > 10 %", "loss"),
                      cell(delta_html("0", "0,0 %", size=14), "без змін", "brand, тире"), cell(delta_html("−", "640 €", " за місяць", size=14, good_when_up=False), "борг зменшився", "колір за змістом")])
    amounts = "".join([cell(f'<div class="num" style="font-size:50px;font-weight:300;letter-spacing:-.02em;line-height:1">{money(412380,.55)}</div>', "display", "у банері"),
                       cell(f'<div class="num" style="font-size:32px;font-weight:300">{eur(262000)}</div>', "amount-l"), cell(f'<div class="num" style="font-size:20px;font-weight:500">{eur(-79300)}</div>', "amount-m зі знаком", "сума поза дельтою має «−»"),
                       cell(f'<div class="num" style="font-size:20px;font-weight:500;letter-spacing:.1em">•••{NB}€</div>', "приховані суми", "DS-18")])
    bars = (f'<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:20px">'
            + "".join(f'<div>{bar(s,l,8,"#EEEFF2")}<div class="num" style="font-size:12.5px;color:{MUT};margin-top:6px">{eur(s)} з {eur(l)} · {round(s/l*100)} %</div></div>' for s, l in [(96, 320), (612, 800), (1180, 1300), (284, 250)])
            + '</div>' + lab("Смуга ліміту · 8 px, r-full, доріжка track, колір зі шкали DS-07"))
    goal = (f'<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px">'
            + f'<div>{plainbar(62, ACC, 6, "#EEEFF2")}{lab("Ціль · 6 px, brand")}</div>'
            + f'<div>{plainbar(34, ACC, 6, "#E6E8EC")}{lab("Сплачено борг · 6 px, brand на surface-300")}</div>'
            + f'<div>{seg_bar([(n, v, PAL[n]) for n, v, _ in ALLOC])}{lab("Склад · 10 px, проміжок 3 px, кольори категорій")}</div></div>')
    caps = f'<div style="display:flex;gap:48px;align-items:flex-end">{capsules(HIST,"груд. 2025 р.","груд. 2026 р.")}{pace_caps().replace("width=\"100%\"","width=\"312\"")}</div>' + lab("Капсули замість ліній: минуле brand-tint-2, поточне brand, майбутнє за планом — track. Радіус = половина ширини.")
    av = "".join(f'<span style="width:28px;height:28px;border-radius:50%;background:{c};color:#fff;font-size:12px;font-weight:600;display:flex;align-items:center;justify-content:center;border:2px solid #fff;margin-left:{-8 if i else 0}px">{t}</span>' for i, (t, c) in enumerate([("В", ACC), ("О", "#9446AE"), ("М", "#3F6FD8")]))
    misc = "".join([cell(f'<div style="display:flex">{av}</div>', "власники", "28, обвідка 2 білим, −8"),
                    cell(f'<span style="width:44px;height:44px;border-radius:14px;background:#13A37F14;color:#13A37F;display:flex;align-items:center;justify-content:center">{svg("cart",20)}</span>', "іконка категорії", "44, тон 8 %"),
                    cell(f'<span style="width:48px;height:48px;border-radius:14px;background:{ACC_BG};color:{ACC};display:flex;align-items:center;justify-content:center">{svg("lock",22)}</span>', "іконка розділу", "48, brand-tint"),
                    cell(f'<div class="k" style="display:flex;justify-content:space-between;width:220px">Сейф <span style="color:{MUT}">{chev("right",16,2)}</span></div>', "шапка картки", "kicker + галочка")])
    row = (f'<div class="c" style="overflow:hidden;max-width:820px"><div style="display:grid;grid-template-columns:44px 1.2fr 2fr 130px;gap:16px;align-items:center;padding:16px 22px"><span style="width:44px;height:44px;border-radius:14px;background:#C2417A14;color:#C2417A;display:flex;align-items:center;justify-content:center">{svg("cup",20)}</span><div><div style="font-weight:500">Кафе і ресторани</div><div style="font-size:13px;color:{MUT}">необов’язкова</div></div><div>{bar(284,250,8,"#EEEFF2")}<div class="num" style="font-size:12.5px;color:{MUT};margin-top:6px">{eur(284)} з {eur(250)} · 114 %</div></div><div style="text-align:right"><div class="num" style="font-size:17px;font-weight:500;color:{LOSS}">{eur(-34)}</div><div style="font-size:12.5px;color:{MUT}">понад ліміт</div></div></div></div>'
           + lab("Рядок списку · висота 76, поля 16 × 22, роздільник line-soft"))
    G = lambda inner, n=6: f'<div style="display:grid;grid-template-columns:repeat({n},minmax(0,1fr));gap:20px;align-items:end">{inner}</div>'
    body = (sect("Кнопки", "CMP-01", card(G(btn))) + sect("Стани взаємодії", "DS-14", card(G(states, 5)))
            + f'<div style="display:grid;grid-template-columns:1fr 1fr;gap:24px">' + sect("Керування над банером", "CMP-03", card(G(ctl, 3))) + sect("Теги й стани", "CMP-18", card(G(tags, 4))) + '</div>'
            + f'<div style="display:grid;grid-template-columns:1fr 1fr;gap:24px">' + sect("Верхнє меню", "GRID-00", card(nav + lab("активний пункт — ink 600 і риска 2 px; решта ink-muted"))) + sect("Вкладки", "CMP-11", card(tabs + lab("риска 2 px під активною, проміжок 28"))) + '</div>'
            + sect("Зміна", "CMP-08 · пропозиція", card(G(deltas)), "Галочка замість стрілки ▲▼: напрям показує галочка, знака «+»/«−» немає; колір за змістом і за щаблем 10 %. Потребує зміни тексту CMP-08.")
            + sect("Суми", "CMP-07", card(G(amounts, 4)))
            + sect("Смуги", "DS-07 · CMP-09", card(bars + '<div style="height:24px"></div>' + goal))
            + sect("Динаміка", "CHT · пропозиція", card(caps), "Лінійні графіки на картках замінено капсулами — вони тієї ж форми, що й смуги. Повні графіки CHT-01…03 на своїх сторінках — окреме рішення.")
            + sect("Дрібні елементи", "", card(G(misc, 4))) + sect("Рядок категорії", "CMP-26", row))
    return board("Компоненти", "Як виглядає кожен елемент з екранів «8г». Склад екранів не змінюється — лише вигляд.", body)

# ---------------------------------------------------------------- DS03 · Патерни
def ds03():
    def blk(t, h, bg="#fff", extra=""): return f'<div style="height:{h}px;border:1px dashed #C9CDD3;border-radius:12px;background:{bg};display:flex;align-items:center;justify-content:center;font-size:12.5px;color:{MUT};{extra}">{t}</div>'
    anatomy = (f'<div class="c" style="padding:16px;background:#FAFAFA">{blk("Шапка 68 · логотип · меню · пошук · приховати суми · сповіщення · Додати · простір", 44)}'
               f'<div style="padding:12px 40px 0">{blk("Заголовок сторінки 26 + керування праворуч (простір, період, валюта, доступ)", 40, "#FAFAFA")}'
               f'<div style="height:10px"></div>{blk("Банер · до 240 px · ліворуч сума й показники, праворуч картинка", 110)}<div style="height:10px"></div>'
               f'{blk("Вкладки + дія сторінки", 34, "#FAFAFA")}<div style="height:10px"></div><div style="display:grid;grid-template-columns:2fr 1fr;gap:10px">{blk("Основний вміст", 120)}{blk("Бічні картки 360", 120)}</div></div></div>')
    rules_banner = [("Ліворуч", "згори вниз: kicker, сума display, дельта чи пояснення; поруч капсули або смуга; внизу рядок з 4 показників через роздільники"),
                    ("Праворуч, А", "мозаїка з фото: площа = частка. Головна — категорії, розділ — об’єкти розділу. Без фото — тонова плитка з іконкою, остання — «+»"),
                    ("Праворуч, Б", "фото цілі: кольорове на зібрану частку, решта сіра; плашки «назва · %» і «ще N € · до дати». Бюджет і Цілі"),
                    ("Читабельність", "уся інформація на білому; на фото лише білі плашки; керування над банером, а не на ньому"),
                    ("Розмір", "висота до 240 px; ліва частина 56 %, права 44 % з полем 12")]
    rb = "".join(f'<div style="display:grid;grid-template-columns:130px 1fr;gap:12px;padding:10px 0;border-top:{"0" if i==0 else "1px solid #F0F0F3"};font-size:14px"><b>{a}</b><span style="color:#3B4048">{b}</span></div>' for i, (a, b) in enumerate(rules_banner))
    shelf = shelf_card("Нерухомість", eur(230700), "2 об’єкти", "+4,1 %", COVER)
    shelf2 = shelf_card("Авто", eur(17280), "Škoda Octavia", "−2,0 %", None, "car", "#FBF0E4", "#C76E18")
    side = f'''<div class="c" style="padding:22px 24px"><div style="display:flex;justify-content:space-between"><span class="k">Бюджет · грудень 2026 р.</span><span style="color:{MUT}">{chev("right",16,2)}</span></div><div class="num" style="font-size:32px;font-weight:300;margin-top:12px">{eur(3802)}</div><div style="font-size:14px;color:{MUT}">можна витратити до 31 груд. 2026 р.</div><div style="margin-top:16px">{bar(*SPEND_USED, 8, "#EEEFF2")}</div></div>'''
    cards = (f'<div style="display:grid;grid-template-columns:190px 190px 1fr;gap:20px;align-items:start"><div>{shelf}<div style="font-size:12px;color:{MUT};margin-top:8px">Полиця · фото 118 · r-lg 18</div></div><div>{shelf2}<div style="font-size:12px;color:{MUT};margin-top:8px">Без фото — тон категорії, іконка 40</div></div>'
             f'<div>{side}<div style="font-size:12px;color:{MUT};margin-top:8px">Бічна картка · kicker і галочка зверху, сума amount-l, одна смуга</div></div></div>')
    dos = [("Так", "одна основна кнопка brand на екран; дія сторінки — чорна"), ("Так", "суми великі й тонкі (300), підписи дрібні ВЕЛИКИМИ"), ("Так", "фото — лише власні речі й цілі людини або тон категорії"),
           ("Так", "капсули й смуги замість ліній на картках"), ("Так", "галочки для напряму й переходу"),
           ("Ні", "текст і кнопки поверх фото без білої плашки"), ("Ні", "затемнення й кольорові градієнти на фото"), ("Ні", "стрілки ↗ → і знак «+» у зміні"),
           ("Ні", "блок «Потребує уваги» на Головній"), ("Ні", "другий акцентний колір поруч із brand")]
    dd = "".join(f'<div style="display:flex;gap:10px;align-items:flex-start;font-size:14px;padding:8px 0"><span class="tag" style="background:{ACC_BG if a=="Так" else "#FDECEC"};color:{ACC if a=="Так" else LOSS};min-width:40px;justify-content:center">{a}</span><span>{b}</span></div>' for a, b in dos)
    body = (sect("Будова сторінки", "GRID-00", f'<div style="display:grid;grid-template-columns:1.1fr 1fr;gap:24px">{anatomy}{card(rb)}</div>')
            + sect("Банер розділу", "CMP-19 · пропозиція", f'<div style="display:grid;grid-template-columns:1fr;gap:16px">{post(banner(COVER,"Вітальня","Чистий капітал",money(NW,.55),delta_html("+","3 140 €")+" · "+delta_html("+","0,8 %"," за грудень"),[("Активи",eur(ASSETS)),("Зобов’язання",eur(LIABS)),("Об’єктів","14"),("За рік","+11,1 %")],h=240,chart=nw_chart()),right_a)}{post(banner(G_SAV,"Заощадження","Можна витратити",money(3802,.55),"до 31 груд. 2026 р. · 190 € на день",[("Витрачено",eur(2638)),("Ліміти",eur(3170)),("Дохід",eur(6440)),("Залишилось днів","14")],h=240,chart=bud_meter()),right_b)}</div>')
            + sect("Картки", "", cards)
            + sect("Правила", "", card(f'<div style="display:grid;grid-template-columns:1fr 1fr;column-gap:40px">{dd}</div>')))
    return board("Патерни", "Будова сторінки, банер з картинкою А і Б, картки й правила, яких тримаються всі екрани.", body)

EMPTY_CTL = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;min-height:40px"><span style="margin-left:auto;display:flex;gap:8px"></span></div>'
_ds03 = ds03
def ds03():
    b = _ds03(); assert EMPTY_CTL in b; return b.replace(EMPTY_CTL, "")
for k, fn in {"DS01": ds01, "DS02": ds02, "DS03": ds03}.items():
    open(os.path.join(OUTDS, f"{k}.dc.html"), "w").write(typo(page(f"Дизайн-система · {k}", "Onest", fn(), css() + css8() + CTL)))
print("ok")
